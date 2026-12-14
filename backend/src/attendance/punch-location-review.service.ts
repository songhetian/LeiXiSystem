import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { AttendanceDailyService } from './attendance-daily.service';
import { AttendanceMonthlyService } from './attendance-monthly.service';
import { beijingBusinessDate, beijingDateRangeFilter } from '../common/date.util';
import { ERROR_CODES } from '../common/error-codes';
import { Prisma } from '@prisma/client';

/** 进入待审队列的三类位置结论（正常/内网兜底/居家免检都不需要人来看） */
const REVIEWABLE_STATUSES = ['suspicious', 'outside', 'unavailable'];

/** 审核动作：认可本次打卡（保留）/ 作废本次打卡（回滚日报） */
export type LocationReviewAction = 'approve' | 'void';

export interface LocationReviewListParams {
  userId: number;
  employeeNo?: string;
  locationStatus?: string;
  /** pending 待审（默认）/ approved 已认可 / voided 已作废 / all 全部 */
  reviewStatus?: string;
  startDate?: string;
  endDate?: string;
  page: number;
  pageSize: number;
}

/**
 * 定位异常审核（ADR-0027 批次四）。
 *
 * 口径约束：位置结论**不参与迟到/早退/扣款**，本服务只做两件事——
 * - 认可：留痕（审核人/时间/意见），考勤数据一律不动；
 * - 作废：把该次打卡标记为 ignored 并回滚当日日报的首/末卡，然后按剩余打卡
 *   重算当日（迟到/早退/出勤状态回到真实值）。
 *
 * 作废是「撤销一次打卡」的动作，因此必须落在同一次业务日重算里，
 * 否则会出现「打卡废了、日报还挂着这条打卡的迟到分钟」的错账。
 */
@Injectable()
export class PunchLocationReviewService {
  private readonly logger = new Logger(PunchLocationReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    private readonly dailyService: AttendanceDailyService,
    private readonly monthlyService: AttendanceMonthlyService,
  ) {}

  async list(params: LocationReviewListParams) {
    const { userId, employeeNo, locationStatus, reviewStatus = 'pending', page, pageSize } = params;

    const where: Prisma.PunchLogWhereInput = {};
    // 只允许查三类异常结论：normal / network / home 不属于定位异常，进不了审核
    where.locationStatus = {
      in: locationStatus && REVIEWABLE_STATUSES.includes(locationStatus)
        ? [locationStatus]
        : REVIEWABLE_STATUSES,
    };
    if (reviewStatus !== 'all') where.locationReviewStatus = reviewStatus;

    const scope = await this.dataScope.visibleScope(userId);
    const visibleNos = await this.visibleEmployeeNos(scope);
    // null = 全量可见；数组（可能为空）表示仅这些工号 —— 空集合即无任何可见数据，fail-closed
    if (visibleNos) {
      where.employeeNo = { in: employeeNo ? (visibleNos.has(employeeNo) ? [employeeNo] : []) : [...visibleNos] };
    } else if (employeeNo) {
      where.employeeNo = employeeNo;
    }

    const punchRange = beijingDateRangeFilter(params.startDate, params.endDate);
    if (punchRange) where.punchTime = punchRange;

    const [list, total] = await Promise.all([
      this.prisma.punchLog.findMany({
        where,
        orderBy: { punchTime: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.punchLog.count({ where }),
    ]);

    // 列表要展示「谁打的卡」，PunchLog 只存工号，这里补一次姓名/部门映射
    const employees = list.length
      ? await this.prisma.employee.findMany({
          where: { employeeNo: { in: [...new Set(list.map((row) => row.employeeNo))] } },
          select: {
            id: true,
            employeeNo: true,
            name: true,
            department: { select: { id: true, name: true } },
          },
        })
      : [];
    const employeeByNo = new Map(employees.map((e) => [e.employeeNo, e]));

    return {
      list: list.map((row) => {
        const employee = employeeByNo.get(row.employeeNo);
        return {
          ...row,
          employeeId: employee?.id ?? null,
          employeeName: employee?.name ?? null,
          departmentName: employee?.department?.name ?? null,
        };
      }),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 审核一条定位异常打卡。
   *
   * @param note 审核意见；作废必须填（否则事后无法解释为什么抹掉了别人的打卡）
   */
  async review(id: number, action: LocationReviewAction, userId: number, note?: string) {
    const punch = await this.prisma.punchLog.findUnique({ where: { id } });
    if (!punch) {
      throw new NotFoundException({
        code: ERROR_CODES.PUNCH_LOCATION_RECORD_NOT_FOUND,
        message: '打卡记录不存在',
      });
    }
    if (!punch.locationStatus || !REVIEWABLE_STATUSES.includes(punch.locationStatus)) {
      throw new BadRequestException({
        code: ERROR_CODES.PUNCH_LOCATION_REVIEW_INVALID,
        message: '该打卡没有定位异常，无需审核',
      });
    }
    if (punch.locationReviewStatus && punch.locationReviewStatus !== 'pending') {
      throw new BadRequestException({
        code: ERROR_CODES.PUNCH_LOCATION_REVIEW_INVALID,
        message: '该打卡已审核，不能重复处理',
      });
    }

    const reviewNote = (note ?? '').trim();
    if (action === 'void' && !reviewNote) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '作废打卡必须填写审核意见',
      });
    }

    const employee = await this.prisma.employee.findUnique({
      where: { employeeNo: punch.employeeNo },
      select: { id: true },
    });
    // 业务日与日报同口径（北京时间日历日，UTC 午夜表示）；打卡时刻与业务日可能跨天
    const workDate = beijingBusinessDate(punch.punchTime);
    const dateStr = workDate.toISOString().slice(0, 10);

    if (action === 'void' && employee) {
      // 月报已确认 = 当月锁账。先拦再改，否则会出现「打卡已作废但日报没重算」的半截状态
      await this.monthlyService.checkDateRangeHasConfirmedMonthly({
        employeeId: employee.id,
        startDate: dateStr,
        endDate: dateStr,
        userId,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.punchLog.update({
        where: { id },
        data: {
          // 认可只留痕，打卡本身（status / 出勤口径）一点都不动；
          // 作废则把打卡转为 ignored，后续日报重算会排除它
          ...(action === 'void' ? { status: 'ignored' as const } : {}),
          locationReviewStatus: action === 'void' ? 'voided' : 'approved',
          locationReviewedBy: userId,
          locationReviewedAt: new Date(),
          locationReviewNote: reviewNote || null,
        },
      });

      if (action === 'void' && employee) {
        await this.rollbackDaily(tx, employee.id, workDate, punch);
      }
    });

    if (action === 'void' && employee) {
      // 回滚首/末卡后按剩余打卡重算当日：迟到/早退/出勤状态由引擎统一推导，
      // 这里不手写状态机，避免与日报生成口径漂移
      await this.dailyService.recalculate({
        employeeId: employee.id,
        startDate: dateStr,
        endDate: dateStr,
        userId,
      });
    }

    this.logger.log(
      `定位异常审核：punchLogId=${id}, action=${action}, reviewer=${userId}, note=${reviewNote || '-'}`,
    );

    return this.prisma.punchLog.findUnique({ where: { id } });
  }

  /**
   * 作废时回滚当日日报里由该次打卡写入的首/末卡。
   *
   * 只回滚「时间完全对应」的那一侧：同一业务日可能还有其它真实打卡，
   * 无条件清空会把它们一起抹掉。回滚后 punchCount 归零且当天没有排班
   * （休息日到岗产生的日报行）时直接删除该行，避免留下空的出勤记录。
   */
  private async rollbackDaily(
    tx: Prisma.TransactionClient,
    employeeId: number,
    workDate: Date,
    punch: { punchTime: Date; punchType?: string | null },
  ) {
    const daily = await tx.attendanceDaily.findUnique({
      where: { employeeId_workDate: { employeeId, workDate } },
    });
    if (!daily) return;

    const sameMoment = (current?: Date | null) =>
      !!current && current.getTime() === punch.punchTime.getTime();

    const data: Prisma.AttendanceDailyUpdateInput = {};
    if (punch.punchType === 'in' && sameMoment(daily.firstPunch)) data.firstPunch = null;
    if (punch.punchType === 'out' && sameMoment(daily.lastPunch)) data.lastPunch = null;
    if (Object.keys(data).length === 0) return;

    const punchCount = Math.max(0, daily.punchCount - 1);
    if (punchCount === 0 && !daily.shiftId) {
      await tx.attendanceDaily.delete({ where: { id: daily.id } });
      return;
    }
    data.punchCount = punchCount;
    await tx.attendanceDaily.update({ where: { id: daily.id }, data });
  }

  /**
   * 把数据范围解析成「可见工号集合」。
   * 全量（admin/hr）返回 null 表示不加过滤；员工本人仅本人工号；
   * 部门范围为空集合时返回空 Set，保证 fail-closed 而不是放行全量。
   */
  private async visibleEmployeeNos(
    scope: { all: boolean; ids: number[]; selfEmployeeId?: number },
  ): Promise<Set<string> | null> {
    if (scope.all) return null;
    const where: Prisma.EmployeeWhereInput = scope.selfEmployeeId
      ? { id: scope.selfEmployeeId }
      : { departmentId: { in: scope.ids } };
    const employees = await this.prisma.employee.findMany({
      where,
      select: { employeeNo: true },
    });
    return new Set(employees.map((e) => e.employeeNo));
  }
}

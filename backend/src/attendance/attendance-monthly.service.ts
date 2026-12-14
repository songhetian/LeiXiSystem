import { Injectable, ConflictException, ForbiddenException, BadRequestException, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService, scopeIsEmpty } from '../common/data-scope.service';
import { Prisma, $Enums } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { buildMonthly, type DailyRecord } from './engine/monthly-engine';
import { calcDeductions, unpaidLeaveDaysOf, type DeductionRuleLike } from './engine/deduction-calc';
import {
  calcCompTimeBalance,
  splitOvertimeByCompensation,
  type OvertimeBucketRecord,
} from './engine/overtime-compensation';
import {
  bucketLeaveByType,
  prorateLeaveDays,
  type LeaveBucketInput,
} from './engine/leave-bucket';
import { resolveDayType, type HolidayDayType } from './engine/workday-calendar';
import { loadHolidayCalendar } from './holiday-calendar';
import { ERROR_CODES } from '../common/error-codes';
import { monthRangeUtc } from '../common/date.util';
import { DistributedLockService, LockAcquisitionError } from '../common/distributed-lock.service';

const LOCK_TTL_MS = 120_000;

// 日报以「天」记录请假（leaveDays Decimal），月报以「分钟」汇总（leaveMinutes Int）：
// 口径 8 小时 = 1 天（与 S06 调休换算一致）。
const MINUTES_PER_WORK_DAY = 480;

/**
 * 月报写操作的互斥键 —— generate / confirm / unconfirm 必须共用同一键。
 * 三者都写同一行（employeeId, month）；若各用各的键（gen 用月份、confirm 用行 id），
 * 并发下「生成」可插进「确认」中间，把已确认月报连同状态一起回写成 draft。
 */
function monthlyLockKey(employeeId: number, month: string): string {
  return `attendance:monthly:${employeeId}:${month}`;
}

@Injectable()
export class AttendanceMonthlyService {
  private readonly logger = new Logger(AttendanceMonthlyService.name);

  constructor(
    private prisma: PrismaService,
    private dataScope: DataScopeService,
    private eventEmitter: EventEmitter2,
    private lockService: DistributedLockService,
  ) {}

  async generate(params: {
    employeeId?: number;
    month: string;
    userId: number;
  }) {
    const { employeeId, month, userId } = params;
    // 单员工生成走与 confirm/unconfirm 相同的键；批量生成无法逐员工持锁，改用月份级键，
    // 其正确性由下方的 CAS 写（只更新 draft 行）兜底。
    const lockKey = employeeId
      ? monthlyLockKey(employeeId, month)
      : `attendance:monthly:bulk:${month}`;
    return this.lockService.withLock(lockKey, LOCK_TTL_MS, async () => {
      const scope = await this.dataScope.visibleScope(userId);

      // 业务日（workDate）以 UTC 午夜存储，月区间必须用 Date.UTC 构造
      const { start: startDate, end: endDate } = monthRangeUtc(month);

      const existingConfirmed = await this.prisma.attendanceMonthly.findFirst({
        where: {
          month,
          status: 'confirmed',
          ...(employeeId ? { employeeId } : {}),
          ...(scope.selfEmployeeId
            ? { employeeId: scope.selfEmployeeId }
            : !scope.all
              ? { employee: { departmentId: { in: scope.ids } } }
              : {}),
        },
      });
      if (existingConfirmed) {
        throw new ConflictException({
          code: ERROR_CODES.MONTHLY_ALREADY_CONFIRMED,
          message: '月报已确认，不可重新生成',
        });
      }

      const dailyWhere: Prisma.AttendanceDailyWhereInput = {
        workDate: { gte: startDate, lt: endDate },
      };
      if (employeeId) dailyWhere.employeeId = employeeId;
      if (scope.selfEmployeeId) {
        dailyWhere.employeeId = scope.selfEmployeeId;
      } else if (!scope.all) {
        dailyWhere.employee = { departmentId: { in: scope.ids } };
      }

      const dailies = await this.prisma.attendanceDaily.findMany({
        where: dailyWhere,
        orderBy: [{ employeeId: 'asc' }, { workDate: 'asc' }],
      });

      const grouped = new Map<number, DailyRecord[]>();
      for (const d of dailies) {
        if (!grouped.has(d.employeeId)) {
          grouped.set(d.employeeId, []);
        }
        grouped.get(d.employeeId)!.push({
          workDate: d.workDate.toISOString().slice(0, 10),
          status: d.status as $Enums.AttendanceDailyStatus,
          lateMinutes: d.lateMinutes,
          earlyMinutes: d.earlyMinutes,
          overtimeWeekdayMinutes: d.overtimeWeekdayMinutes,
          overtimeWeekendMinutes: d.overtimeWeekendMinutes,
          overtimeHolidayMinutes: d.overtimeHolidayMinutes,
          // 请假天数 → 分钟：此前硬编码 0，导致月报「请假时长」恒 0，
          // 算薪 noLeave 恒为 true，有请假的员工照样拿全勤奖
          leaveMinutes: Math.round(Number(d.leaveDays ?? 0) * MINUTES_PER_WORK_DAY),
          // 其中无薪假分钟数：算薪只让无薪假取消全勤奖
          unpaidLeaveMinutes: Math.round(Number(d.unpaidLeaveDays ?? 0) * MINUTES_PER_WORK_DAY),
          workMinutes: d.workMinutes,
          lateLevel: d.lateLevel,
          missingIn: d.missingIn,
          missingOut: d.missingOut,
        });
      }

      const employeeIds = [...grouped.keys()];
      // 加班补偿分桶（按已批申请口径）与请假分桶（按假期类型）都需要额外表数据，
      // 这里一次性拉齐，避免在事务里逐员工查询。
      const [approvedOvertimes, approvedLeaves, calendar] = employeeIds.length
        ? await Promise.all([
            this.prisma.overtimeRecord.findMany({
              where: {
                employeeId: { in: employeeIds },
                status: 'approved',
                overtimeDate: { gte: startDate, lt: endDate },
              },
              select: { employeeId: true, overtimeDate: true, hours: true, compensation: true },
            }),
            this.prisma.leaveRecord.findMany({
              where: {
                employeeId: { in: employeeIds },
                status: 'approved',
                startDate: { lt: endDate },
                endDate: { gte: startDate },
              },
              include: {
                vacationType: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    unit: true,
                    isPaid: true,
                  },
                },
              },
            }),
            loadHolidayCalendar(this.prisma, startDate, endDate),
          ])
        : [[], [], new Map<string, HolidayDayType>()];

      // 每个员工的加班分桶：日类型由节假日日历判定（休息日 2 倍 / 法定 3 倍）
      const overtimeByEmployee = new Map<number, OvertimeBucketRecord[]>();
      for (const o of approvedOvertimes) {
        const list = overtimeByEmployee.get(o.employeeId) ?? [];
        const dayType = resolveDayType(o.overtimeDate, calendar);
        list.push({
          compensation: o.compensation,
          hours: Number(o.hours),
          dayType: dayType === 'weekend' ? 'weekend' : dayType === 'holiday' ? 'holiday' : 'weekday',
        });
        overtimeByEmployee.set(o.employeeId, list);
      }

      // 每个员工的请假分桶：跨月请假按自然日占比裁剪到本月
      const leaveByEmployee = new Map<number, LeaveBucketInput[]>();
      for (const l of approvedLeaves) {
        const days = prorateLeaveDays({
          start: l.startDate.toISOString().slice(0, 10),
          end: l.endDate.toISOString().slice(0, 10),
          days: Number(l.days),
          month,
        });
        if (days <= 0) continue;
        const list = leaveByEmployee.get(l.employeeId) ?? [];
        list.push({
          vacationTypeId: l.vacationType?.id ?? null,
          vacationTypeCode: l.vacationType?.code ?? 'unknown',
          vacationTypeName: l.vacationType?.name ?? '未知假期',
          unit: l.vacationType?.unit ?? 'day',
          isPaid: !!l.vacationType?.isPaid,
          days,
        });
        leaveByEmployee.set(l.employeeId, list);
      }

      // 累计迟到折算旷工（钉钉「累计迟到」）：N 次迟到折 1 天，0/缺省 = 关闭。
      // 直接读 KV 而不注入 AttendanceSettingsService，是为了让月报聚合只依赖一张配置表，
      // 避免设置服务与本服务形成构造期依赖环（settings ← daily ← monthly）。
      const lateToAbsentSetting = await this.prisma.systemSetting.findUnique({
        where: { key: 'attendance.late_to_absent_count' },
      });
      const lateToAbsentCount = Math.max(0, Number(lateToAbsentSetting?.value ?? 0) || 0);

      const result = await this.prisma.$transaction(async (tx) => {
        let count = 0;
        for (const [empId, empDailies] of grouped) {
          const monthlyResult = buildMonthly(empDailies, { lateToAbsentCount });
          const overtimeSplit = splitOvertimeByCompensation(overtimeByEmployee.get(empId) ?? []);
          const metrics = {
            workDays: monthlyResult.workDays,
            shouldWorkDays: monthlyResult.shouldWorkDays,
            attendanceRate: monthlyResult.attendanceRate,
            lateToAbsentDays: monthlyResult.lateToAbsentDays,
            restDays: monthlyResult.restDays,
            workMinutes: monthlyResult.workMinutes,
            lateCount: monthlyResult.lateCount,
            seriousLateCount: monthlyResult.seriousLateCount,
            seriousLateMinutes: monthlyResult.seriousLateMinutes,
            absentLateCount: monthlyResult.absentLateCount,
            earlyCount: monthlyResult.earlyCount,
            totalLateMinutes: monthlyResult.totalLateMinutes,
            totalEarlyMinutes: monthlyResult.totalEarlyMinutes,
            absentDays: monthlyResult.absentDays,
            missingInCount: monthlyResult.missingInCount,
            missingOutCount: monthlyResult.missingOutCount,
            leaveMinutes: monthlyResult.leaveMinutes,
            unpaidLeaveMinutes: monthlyResult.unpaidLeaveMinutes,
            overtimeHours: monthlyResult.overtimeHours,
            overtimeWeekdayHours: monthlyResult.overtimeWeekdayHours,
            overtimeWeekendHours: monthlyResult.overtimeWeekendHours,
            overtimeHolidayHours: monthlyResult.overtimeHolidayHours,
            compTimeWeekdayHours: overtimeSplit.compTimeWeekdayHours,
            compTimeWeekendHours: overtimeSplit.compTimeWeekendHours,
            compTimeHolidayHours: overtimeSplit.compTimeHolidayHours,
            overtimePayWeekdayHours: overtimeSplit.overtimePayWeekdayHours,
            overtimePayWeekendHours: overtimeSplit.overtimePayWeekendHours,
            overtimePayHolidayHours: overtimeSplit.overtimePayHolidayHours,
          };

          // CAS：只更新仍为 draft 的行。已确认（confirmed）月报不可被重新生成回写，
          // 也不能被「重置」回 draft —— 否则确认过的人数与总额会被无声改动。
          const updated = await tx.attendanceMonthly.updateMany({
            where: { employeeId: empId, month, status: 'draft' },
            data: metrics,
          });

          let monthlyId: number | null = null;
          if (updated.count > 0) {
            const row = await tx.attendanceMonthly.findUnique({
              where: { employeeId_month: { employeeId: empId, month } },
              select: { id: true },
            });
            monthlyId = row?.id ?? null;
          } else {
            try {
              const created = await tx.attendanceMonthly.create({
                data: { employeeId: empId, month, ...metrics, status: 'draft' },
                select: { id: true },
              });
              monthlyId = created.id;
            } catch (err) {
              // 唯一键冲突 = 该行已存在且非 draft（即已确认）→ 按「已确认不可回写」跳过
              if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
                continue;
              }
              throw err;
            }
          }
          if (monthlyId === null) continue;
          count++;

          // 请假明细分桶整表重写：同一月在多次生成之间保持一致，
          // 避免上一轮已撤销的请假类型残留成一行 0 分钟的空记录。
          const buckets = bucketLeaveByType(leaveByEmployee.get(empId) ?? []);
          await tx.attendanceMonthlyLeaveDetail.deleteMany({
            where: { employeeId: empId, month },
          });
          if (buckets.length) {
            await tx.attendanceMonthlyLeaveDetail.createMany({
              data: buckets.map((b) => ({
                employeeId: empId,
                monthlyId: monthlyId!,
                month,
                vacationTypeId: b.vacationTypeId,
                vacationTypeCode: b.vacationTypeCode,
                vacationTypeName: b.vacationTypeName,
                minutes: b.minutes,
                days: b.days,
                unit: b.unit,
                unpaidMinutes: b.unpaidMinutes,
              })),
            });
          }
        }
        return { count };
      });

      return result;
    }).catch((err) => {
      if (err instanceof LockAcquisitionError) {
        throw new HttpException({ code: err.code, message: err.message }, HttpStatus.CONFLICT);
      }
      throw err;
    });
  }

  async list(params: {
    employeeId?: number;
    departmentId?: number;
    month?: string;
    status?: string;
    userId: number;
    page: number;
    pageSize: number;
  }) {
    const { employeeId, departmentId, month, status, userId, page, pageSize } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const where: Prisma.AttendanceMonthlyWhereInput = {};
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }
    if (employeeId) {
      if (scope.selfEmployeeId && scope.selfEmployeeId !== employeeId) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权查看其他员工的记录',
        });
      }
      if (!scope.selfEmployeeId) {
        where.employeeId = employeeId;
      }
    }
    // 部门维度过滤（报表按部门查看/导出）：叠加在数据权限之上，交集即不越权
    if (departmentId && !scope.selfEmployeeId) {
      if (!scope.all) {
        where.AND = [{ employee: { departmentId } }];
      } else {
        where.employee = { departmentId };
      }
    }
    if (month) where.month = month;
    if (status) where.status = status as $Enums.AttendanceMonthlyStatus;

    const [list, total] = await Promise.all([
      this.prisma.attendanceMonthly.findMany({
        where,
        include: {
          employee: { select: { id: true, employeeNo: true, name: true, department: { select: { id: true, name: true } } } },
          // 请假按类型分桶的明细：页面直接展示「事假 1 天 / 年假 2 天」
          leaveDetails: { orderBy: { days: 'desc' } },
        },
        orderBy: [{ month: 'desc' }, { employeeId: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.attendanceMonthly.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  /** 日报状态 → 逐日格展示文案（与钉钉考勤报表的「考勤结果」列对齐） */
  private static readonly DAILY_STATUS_TEXT: Record<string, string> = {
    normal: '正常',
    late: '迟到',
    early: '早退',
    late_early: '迟到/早退',
    absent: '旷工',
    half_absent: '旷工半天',
    abnormal: '异常',
    makeup: '补卡',
    holiday: '节假日',
    leave: '请假',
    weekend: '休息',
  };

  /**
   * 逐日格视图（钉钉「考勤结果」列）：每人每天一格，附当天事件。
   *
   * 为什么要单开接口而不是让前端拼日报列表：
   * 日报是「一人一天一行」的长表，直接给前端还得在浏览器里透视成矩阵；
   * 而一个部门一个月就是 30 × 人数格，带事件的矩阵无法分页，
   * 所以按「月份 + 部门」一次取全（数据量 = 人数 × 30，可控），一次返回。
   */
  async dailyGrid(params: {
    month: string;
    departmentId?: number;
    employeeId?: number;
    userId: number;
  }) {
    const { month, departmentId, employeeId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);
    // 指定员工必须在可见范围内（自助用户只能看自己）。
    // 这一步必须在前：原实现里 `where.employeeId = employeeId` 会覆盖 selfEmployeeId，
    // 员工传别人的 id 就能看到别人的整月考勤格。
    if (employeeId) await this.assertEmployeeVisible(scope, employeeId);

    const { start, end } = monthRangeUtc(month);
    const where: Prisma.AttendanceDailyWhereInput = { workDate: { gte: start, lt: end } };
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else {
      if (employeeId) where.employeeId = employeeId;
      if (!scope.all) {
        where.employee = { departmentId: { in: scope.ids } };
      }
    }
    if (departmentId && !scope.selfEmployeeId) {
      where.AND = [{ employee: { departmentId } }];
    }

    const dailies = await this.prisma.attendanceDaily.findMany({
      where,
      include: {
        employee: {
          select: { id: true, employeeNo: true, name: true, department: { select: { name: true } } },
        },
      },
      orderBy: [{ employeeId: 'asc' }, { workDate: 'asc' }],
    });

    const employeeIds = [...new Set(dailies.map((d) => d.employeeId))];
    const [leaves, overtimes, makeups] = employeeIds.length
      ? await Promise.all([
          this.prisma.leaveRecord.findMany({
            where: {
              employeeId: { in: employeeIds },
              status: 'approved',
              startDate: { lt: end },
              endDate: { gte: start },
            },
            include: { vacationType: { select: { name: true } } },
          }),
          this.prisma.overtimeRecord.findMany({
            where: {
              employeeId: { in: employeeIds },
              status: 'approved',
              overtimeDate: { gte: start, lt: end },
            },
            select: { employeeId: true, overtimeDate: true, hours: true, startTime: true, endTime: true },
          }),
          this.prisma.punchMakeup.findMany({
            where: {
              employeeId: { in: employeeIds },
              status: 'approved',
              punchDate: { gte: start, lt: end },
            },
            select: { employeeId: true, punchDate: true, punchType: true, makeupTime: true },
          }),
        ])
      : [[], [], []];

    // 事件按 (员工, 日期) 归集，逐日格直接取用
    const eventKey = (empId: number, date: string) => `${empId}:${date}`;
    const events = new Map<string, string[]>();
    const pushEvent = (empId: number, date: string, text: string) => {
      const key = eventKey(empId, date);
      const list = events.get(key) ?? [];
      list.push(text);
      events.set(key, list);
    };

    // Intl.DateTimeFormat 构造开销大，逐格逐事件调用会重复构造几百次 —— 提到外面构造一次
    const hhmmFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const hhmm = (value: Date) =>
      hhmmFormatter
        .formatToParts(value)
        .reduce<Record<string, string>>((acc, p) => {
          acc[p.type] = p.value;
          return acc;
        }, {});

    // 请假：逐日铺开（跨天请假每天格都显示类型），分钟折算成小时或天
    for (const leave of leaves) {
      const from = leave.startDate < start ? start : leave.startDate;
      const to = leave.endDate >= end ? new Date(end.getTime() - 86_400_000) : leave.endDate;
      for (let cursor = new Date(from); cursor <= to; cursor = new Date(cursor.getTime() + 86_400_000)) {
        const date = cursor.toISOString().slice(0, 10);
        pushEvent(leave.employeeId, date, `${leave.vacationType?.name ?? '请假'} ${Number(leave.days)}天`);
      }
    }

    for (const overtime of overtimes) {
      const parts = hhmm(overtime.startTime);
      pushEvent(
        overtime.employeeId,
        overtime.overtimeDate.toISOString().slice(0, 10),
        `加班 ${parts.hour}:${parts.minute} 起 ${Number(overtime.hours)}小时`,
      );
    }

    for (const makeup of makeups) {
      pushEvent(
        makeup.employeeId,
        makeup.punchDate.toISOString().slice(0, 10),
        `补卡 ${makeup.punchType === 'in' ? '上班' : '下班'}`,
      );
    }

    // 日期列：整月每一天（含无记录的周末，格子留空而不是让表头错位）
    // monthRangeUtc().end 是「下月 1 日 0 点」的开区间右端，循环用 < 即可覆盖全月
    const { end: endExclusive } = monthRangeUtc(month);
    const dates: string[] = [];
    for (
      let cursor = new Date(start);
      cursor < endExclusive;
      cursor = new Date(cursor.getTime() + 86_400_000)
    ) {
      dates.push(cursor.toISOString().slice(0, 10));
    }

    const rowMap = new Map<
      number,
      {
        employeeId: number;
        employeeNo: string;
        name: string;
        departmentName: string | null;
        summary: ReturnType<typeof buildMonthly>;
        days: Array<Record<string, unknown>>;
      }
    >();

    for (const d of dailies) {
      if (!rowMap.has(d.employeeId)) {
        rowMap.set(d.employeeId, {
          employeeId: d.employeeId,
          employeeNo: d.employee.employeeNo,
          name: d.employee.name,
          departmentName: d.employee.department?.name ?? null,
          summary: buildMonthly([]),
          days: [],
        });
      }
    }

    // 汇总复用同一份月报引擎，避免「逐日格算出来的数」与「月报表格里的数」两套口径
    for (const [empId, row] of rowMap) {
      const empDailies = dailies.filter((d) => d.employeeId === empId);
      row.summary = buildMonthly(
        empDailies.map((d) => ({
          workDate: d.workDate.toISOString().slice(0, 10),
          status: d.status as $Enums.AttendanceDailyStatus,
          lateMinutes: d.lateMinutes,
          earlyMinutes: d.earlyMinutes,
          overtimeWeekdayMinutes: d.overtimeWeekdayMinutes,
          overtimeWeekendMinutes: d.overtimeWeekendMinutes,
          overtimeHolidayMinutes: d.overtimeHolidayMinutes,
          leaveMinutes: Math.round(Number(d.leaveDays ?? 0) * MINUTES_PER_WORK_DAY),
          unpaidLeaveMinutes: Math.round(Number(d.unpaidLeaveDays ?? 0) * MINUTES_PER_WORK_DAY),
          workMinutes: d.workMinutes,
          lateLevel: d.lateLevel,
          missingIn: d.missingIn,
          missingOut: d.missingOut,
        })),
      );
      const byDate = new Map(empDailies.map((d) => [d.workDate.toISOString().slice(0, 10), d]));
      row.days = dates.map((date) => {
        const d = byDate.get(date);
        if (!d) {
          return { date, status: null, text: '', events: events.get(eventKey(empId, date)) ?? [] };
        }
        const texts: string[] = [AttendanceMonthlyService.DAILY_STATUS_TEXT[d.status] ?? d.status];
        if (d.missingIn) texts.push('上班缺卡');
        if (d.missingOut) texts.push('下班缺卡');
        if (d.lateLevel === 'serious') texts.push('严重迟到');
        if (d.lateLevel === 'absent_late') texts.push('旷工迟到');
        return {
          date,
          status: d.status,
          text: texts.join(' · '),
          lateMinutes: d.lateMinutes,
          earlyMinutes: d.earlyMinutes,
          workMinutes: d.workMinutes,
          events: events.get(eventKey(empId, date)) ?? [],
        };
      });
    }

    return { month, dates, rows: [...rowMap.values()] };
  }

  /**
   * 调休余额（纯推导，不建余额表）。
   *
   * 余额 = Σ已批「转调休」加班小时 − Σ已批「抵扣调休额度」的请假小时。
   * 两边都是审批留痕的唯一真相，因此余额永远不会与明细对不上；
   * 代价只是每次查询多两条聚合。负余额照实返回（用了尚未产生的调休），
   * 由人事核对，而不是静默截断成 0。
   */
  async compTimeBalance(params: { employeeId: number; userId: number }) {
    const { employeeId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);
    await this.assertEmployeeVisible(scope, employeeId);

    const [overtimes, leaves] = await Promise.all([
      this.prisma.overtimeRecord.findMany({
        where: { employeeId, status: 'approved', compensation: 'comp_time' },
        select: { hours: true, overtimeDate: true },
        orderBy: { overtimeDate: 'desc' },
      }),
      this.prisma.leaveRecord.findMany({
        where: {
          employeeId,
          status: 'approved',
          vacationType: { countsAsCompTime: true },
        },
        select: { days: true, startDate: true, vacationType: { select: { name: true } } },
        orderBy: { startDate: 'desc' },
      }),
    ]);

    const accruedHours = overtimes.reduce((sum, o) => sum + Number(o.hours), 0);
    const usedHours = leaves.reduce((sum, l) => sum + Number(l.days) * 8, 0);
    return {
      ...calcCompTimeBalance(accruedHours, usedHours),
      overtimeRecords: overtimes.map((o) => ({
        date: o.overtimeDate.toISOString().slice(0, 10),
        hours: Number(o.hours),
      })),
      leaveRecords: leaves.map((l) => ({
        date: l.startDate.toISOString().slice(0, 10),
        typeName: l.vacationType?.name ?? '调休',
        hours: Number(l.days) * 8,
      })),
    };
  }

  /** 数据权限校验：员工必须落在当前用户可见范围内，否则抛 403 */
  private async assertEmployeeVisible(
    scope: { all: boolean; ids: number[]; selfEmployeeId?: number | null },
    employeeId: number,
  ) {
    if (scope.selfEmployeeId) {
      if (scope.selfEmployeeId !== employeeId) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权查看其他员工的记录',
        });
      }
      return;
    }
    if (scope.all) return;
    // 部门范围用户：只判「ids 非空」等于形同虚设 —— 部门经理传任意员工 id 都能通过。
    // 必须查库核对员工真实归属部门（ADR-0010/0037：范围判定 fail-closed）。
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { departmentId: true },
    });
    if (!employee || employee.departmentId == null || !scope.ids.includes(employee.departmentId)) {
      throw new ForbiddenException({
        code: ERROR_CODES.DATA_NO_PERMISSION,
        message: '无权查看其他员工的记录',
      });
    }
  }

  async confirm(id: number, userId: number) {
    // 先读一次行只为取 (employeeId, month) 构造互斥键；真正的并发安全由锁内的
    // CAS updateMany({ status: 'draft' }) 保证，故这次读不需要在锁内。
    const target = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
    if (!target) {
      throw new ConflictException({
        code: ERROR_CODES.MONTHLY_NOT_FOUND,
        message: '月报不存在',
      });
    }
    return this.lockService.withLock(monthlyLockKey(target.employeeId, target.month), LOCK_TTL_MS, async () => {
      const scope = await this.dataScope.visibleScope(userId);
      const existing = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
      if (!existing) {
        throw new ConflictException({
          code: ERROR_CODES.MONTHLY_NOT_FOUND,
          message: '月报不存在',
        });
      }

      if (scope.selfEmployeeId && scope.selfEmployeeId !== existing.employeeId) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权操作其他员工的记录',
        });
      }
      if (!scope.all && scope.ids.length > 0) {
        const emp = await this.prisma.employee.findUnique({ where: { id: existing.employeeId } });
        if (!emp || !scope.ids.includes(emp.departmentId)) {
          throw new ForbiddenException({
            code: ERROR_CODES.DATA_NO_PERMISSION,
            message: '无权操作其他员工的记录',
          });
        }
      }
      // 既无全量权限、又无部门范围、又未关联员工 → 无任何数据可见范围，
      // 不得静默放行为任意员工确认月报（否则构成横向越权）。
      if (scopeIsEmpty(scope)) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权操作其他员工的记录',
        });
      }

      const updated = await this.prisma.attendanceMonthly.updateMany({
        where: { id, status: 'draft' },
        data: {
          status: 'confirmed',
          confirmedBy: userId,
          confirmedAt: new Date(),
        },
      });
      if (updated.count === 0) {
        const current = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
        if (!current) {
          throw new ConflictException({
            code: ERROR_CODES.MONTHLY_NOT_FOUND,
            message: '月报不存在',
          });
        }
        if (current.status === 'confirmed') {
          throw new ConflictException({
            code: ERROR_CODES.MONTHLY_ALREADY_CONFIRMED,
            message: '月报已确认',
          });
        }
        throw new ConflictException({
          code: ERROR_CODES.MONTHLY_NOT_FOUND,
          message: '当前状态不可确认',
        });
      }

      const result = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
      if (!result) {
        throw new ConflictException({
          code: ERROR_CODES.MONTHLY_NOT_FOUND,
          message: '月报不存在',
        });
      }

      const allMonthly = await this.prisma.attendanceMonthly.findMany({
        where: { month: result.month, status: 'confirmed' },
        select: { id: true, employeeId: true, workDays: true, lateCount: true, earlyCount: true, absentDays: true, overtimeHours: true },
      });

      try {
        this.eventEmitter.emit('attendance.monthly.confirmed', {
          monthlyId: result.id,
          month: result.month,
          confirmedBy: userId,
          confirmedAt: result.confirmedAt,
          employeeCount: allMonthly.length,
          totalWorkDays: allMonthly.reduce((sum, m) => sum + Number(m.workDays), 0),
          records: allMonthly,
        });
      } catch (err) {
        this.logger.error(
          `发送月报确认事件失败 [id=${id}]: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      return result;
    }).catch((err) => {
      if (err instanceof LockAcquisitionError) {
        throw new HttpException({ code: err.code, message: err.message }, HttpStatus.CONFLICT);
      }
      throw err;
    });
  }

  async unconfirm(id: number, userId: number) {
    const target = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
    if (!target) {
      throw new ConflictException({
        code: ERROR_CODES.MONTHLY_NOT_FOUND,
        message: '月报不存在',
      });
    }
    return this.lockService.withLock(monthlyLockKey(target.employeeId, target.month), LOCK_TTL_MS, async () => {
      const scope = await this.dataScope.visibleScope(userId);
      const existing = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
      if (!existing) {
        throw new ConflictException({
          code: ERROR_CODES.MONTHLY_NOT_FOUND,
          message: '月报不存在',
        });
      }

      if (scope.selfEmployeeId && scope.selfEmployeeId !== existing.employeeId) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权操作其他员工的记录',
        });
      }
      if (!scope.all && scope.ids.length > 0) {
        const emp = await this.prisma.employee.findUnique({ where: { id: existing.employeeId } });
        if (!emp || !scope.ids.includes(emp.departmentId)) {
          throw new ForbiddenException({
            code: ERROR_CODES.DATA_NO_PERMISSION,
            message: '无权操作其他员工的记录',
          });
        }
      }
      // 同 confirm：无任何数据可见范围时不得放行（横向越权）。
      if (scopeIsEmpty(scope)) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权操作其他员工的记录',
        });
      }

      const updated = await this.prisma.attendanceMonthly.updateMany({
        where: { id, status: 'confirmed' },
        data: {
          status: 'draft',
          confirmedBy: null,
          confirmedAt: null,
        },
      });
      if (updated.count === 0) {
        const current = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
        if (!current) {
          throw new ConflictException({
            code: ERROR_CODES.MONTHLY_NOT_FOUND,
            message: '月报不存在',
          });
        }
        throw new BadRequestException({
          code: ERROR_CODES.MONTHLY_NOT_CONFIRMED,
          message: '月报未确认，不可取消确认',
        });
      }

      const result = await this.prisma.attendanceMonthly.findUnique({ where: { id } });
      if (!result) {
        throw new ConflictException({
          code: ERROR_CODES.MONTHLY_NOT_FOUND,
          message: '月报不存在',
        });
      }

      try {
        this.eventEmitter.emit('attendance.monthly.unconfirmed', {
          monthlyId: result.id,
          month: result.month,
          unconfirmedBy: userId,
          employeeId: result.employeeId,
        });
      } catch (err) {
        this.logger.error(
          `发送月报取消确认事件失败 [id=${id}]: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      return result;
    }).catch((err) => {
      if (err instanceof LockAcquisitionError) {
        throw new HttpException({ code: err.code, message: err.message }, HttpStatus.CONFLICT);
      }
      throw err;
    });
  }

  /**
   * 按扣款规则计算月报应扣金额 —— **只读、不落库**。
   *
   * 为什么不在生成月报时把金额写进表：扣款规则是可随时调整的管理配置，
   * 落库会让「规则改了但月报金额还是旧值」，还要为已确认月报补一次重算。
   * 算式在读取时按最新规则跑，规则一改立刻生效。
   *
   * 口径（见 docs/adr/0029）：
   *  - 固定金额：每次（迟到/早退按次，缺勤/无薪假按天）× amount
   *  - 百分比 / 倍数：日工资 = 月薪 / 21.75，再乘百分比或倍数
   *  - 只有无薪假参与请假扣款（有薪假不扣，与全勤奖口径一致）
   */
  async deductions(params: { month: string; departmentId?: number; userId: number }) {
    const { month, departmentId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const where: Prisma.AttendanceMonthlyWhereInput = { month };
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }
    if (departmentId && !scope.selfEmployeeId) {
      if (!scope.all) {
        where.AND = [{ employee: { departmentId } }];
      } else {
        where.employee = { departmentId };
      }
    }

    const [rows, rules] = await Promise.all([
      this.prisma.attendanceMonthly.findMany({
        where,
        include: {
          employee: {
            select: {
              id: true,
              employeeNo: true,
              name: true,
              salary: true,
              department: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { employeeId: 'asc' },
      }),
      this.prisma.deductionRule.findMany({ where: { enabled: true }, orderBy: { id: 'asc' } }),
    ]);

    const list = rows.map((row) => {
      const result = calcDeductions(
        {
          lateCount: row.lateCount,
          earlyCount: row.earlyCount,
          absentDays: Number(row.absentDays ?? 0),
          unpaidLeaveDays: unpaidLeaveDaysOf(row.unpaidLeaveMinutes),
          monthlySalary: Number(row.employee?.salary ?? 0),
        },
        rules as unknown as DeductionRuleLike[],
      );
      return {
        employeeId: row.employeeId,
        employeeNo: row.employee?.employeeNo ?? null,
        employeeName: row.employee?.name ?? null,
        departmentName: row.employee?.department?.name ?? null,
        month: row.month,
        deductionAmount: result.total,
        hits: result.hits,
      };
    });

    return {
      month,
      totalAmount: Math.round(list.reduce((sum, item) => sum + item.deductionAmount, 0) * 100) / 100,
      list,
    };
  }

  async checkMonthlyConfirmed(employeeId: number, workDate: Date): Promise<boolean> {    // 业务日以 UTC 午夜存储，取年月必须用 getUTC*：本地 getter 在负时区会退回前一天/上一月
    const year = workDate.getUTCFullYear();
    const month = String(workDate.getUTCMonth() + 1).padStart(2, '0');
    const monthStr = `${year}-${month}`;

    const monthly = await this.prisma.attendanceMonthly.findUnique({
      where: {
        employeeId_month: {
          employeeId,
          month: monthStr,
        },
      },
      select: { status: true },
    });

    return monthly?.status === 'confirmed';
  }

  async checkDateRangeHasConfirmedMonthly(params: {
    employeeId?: number;
    startDate: string;
    endDate: string;
    userId: number;
  }): Promise<void> {
    const { employeeId, startDate, endDate, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const start = new Date(startDate);
    const end = new Date(endDate);

    // startDate/endDate 为 'YYYY-MM-DD'（UTC 午夜），月份区间必须用 getUTC*
    const startYear = start.getUTCFullYear();
    const startMonth = start.getUTCMonth();
    const endYear = end.getUTCFullYear();
    const endMonth = end.getUTCMonth();

    const months: string[] = [];
    let curYear = startYear;
    let curMonth = startMonth;
    while (curYear < endYear || (curYear === endYear && curMonth <= endMonth)) {
      months.push(`${curYear}-${String(curMonth + 1).padStart(2, '0')}`);
      curMonth++;
      if (curMonth > 11) {
        curMonth = 0;
        curYear++;
      }
    }

    const where: Prisma.AttendanceMonthlyWhereInput = {
      month: { in: months },
      status: 'confirmed',
    };

    if (employeeId) {
      where.employeeId = employeeId;
    }
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }

    const confirmedCount = await this.prisma.attendanceMonthly.count({ where });
    if (confirmedCount > 0) {
      throw new BadRequestException({
        code: ERROR_CODES.DAILY_LOCKED_BY_MONTHLY,
        message: '所选日期范围内存在已确认的月报，不可编辑考勤日报',
      });
    }
  }
}

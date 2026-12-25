import { Injectable, ForbiddenException, Optional, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { ERROR_CODES } from '../common/error-codes';
import { Prisma, $Enums } from '@prisma/client';
import { buildDaily, buildRestDayDaily, type Shift as EngineShift } from './engine/attendance-engine';
import { mergeLeaveMakeupIntoDaily, type MakeupRecordInput } from './engine/daily-status-merger';
import { AttendanceMonthlyService } from './attendance-monthly.service';
import { beijingDateTime, beijingBusinessDate } from '../common/date.util';
import {
  dayTypeFlags,
  resolveDayType,
  type HolidayDayType,
} from './engine/workday-calendar';
import { loadHolidayCalendar } from './holiday-calendar';
import { resolveShiftThresholds, type GlobalThresholds } from './engine/shift-thresholds';
import {
  resolveLateLevel,
  resolveMissingPunch,
  type LateLevel,
  type LateLevelThresholds,
} from './engine/late-level';
import { AttendanceSettingsService } from './settings.service';
import { DistributedLockService, LockAcquisitionError } from '../common/distributed-lock.service';
import {
  AUTO_EXCEPTION_PREFIX,
  exceptionKey,
  matchExceptions,
  type ExceptionRuleLike,
  type MatchedException,
} from './engine/exception-match';

// 考勤业务日以 @db.Date（UTC 午夜）存储；补卡匹配键必须与 workDate 同用 UTC 口径，
// 否则东八区凌晨的日期会错位一天。此处单一来源，避免建 map 与查 map 各写一份。
function makeupMatchKey(employeeId: number, date: Date): string {
  return `${employeeId}:${date.toISOString().slice(0, 10)}`;
}

type DailyUpsertArgs = {
  where: { employeeId_workDate: { employeeId: number; workDate: Date } };
  create: Prisma.AttendanceDailyUncheckedCreateInput;
  update: Prisma.AttendanceDailyUncheckedUpdateInput;
};

/** 批量写入并发度：避免逐条串行等待，也避免一次性打满数据库连接池 */
const WRITE_CHUNK_SIZE = 50;

@Injectable()
export class AttendanceDailyService {
  constructor(
    private prisma: PrismaService,
    private dataScope: DataScopeService,
    private monthlyService: AttendanceMonthlyService,
    private settings: AttendanceSettingsService,
    @Optional() private readonly lockService?: DistributedLockService,
  ) {}

  /**
   * 日报重算可能被管理员改卡、排班变更、审批监听器、打卡同步、定时任务等多个入口同时触发。
   * 一次重算可能横跨多员工/多日期，用一把全局重算锁把「读源数据 → 计算 → 写日报/异常」整体串行化，
   * 避免两个入口都基于旧快照计算后互相覆盖；抢锁采用等待重试，避免正常并发直接失败。
   */
  private async withRecalcLock<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.lockService) return fn();
    let lastErr: LockAcquisitionError | null = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        return await this.lockService.withLock('attendance:daily:recalc', 120_000, fn);
      } catch (err) {
        if (!(err instanceof LockAcquisitionError)) throw err;
        lastErr = err;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new HttpException(
      { code: lastErr!.code, message: lastErr!.message },
      HttpStatus.CONFLICT,
    );
  }

  /**
   * 并发重算（定时全量 vs 人工/排班触发）可能同时命中「无日报」并一起走 upsert 的 create 分支，
   * 后提交者会撞 employeeId_workDate 唯一键。这里捕获 P2002 后改为 update 重试，
   * 保证重算幂等且不会因一条并发记录拖垮整批。
   */
  private async upsertDailyWithRetry(args: DailyUpsertArgs) {
    try {
      await this.prisma.attendanceDaily.upsert(args as any);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        await this.prisma.attendanceDaily.update({
          where: args.where,
          data: args.update as any,
        });
        return;
      }
      throw err;
    }
  }

  /** 分块并发执行，替代逐条 await；既提升吞吐，又限制同时在途的查询数 */
  private async runInChunks<T>(items: T[], fn: (item: T) => Promise<unknown>): Promise<void> {
    for (let i = 0; i < items.length; i += WRITE_CHUNK_SIZE) {
      await Promise.all(items.slice(i, i + WRITE_CHUNK_SIZE).map(fn));
    }
  }

  /** 批量落库日报：先收集再分块并发 upsert，避免循环里逐条 await */
  private async flushDailyWrites(writes: DailyUpsertArgs[]): Promise<void> {
    if (!writes.length) return;
    await this.runInChunks(writes, (args) => this.upsertDailyWithRetry(args));
  }

  async recalculate(params: {
    employeeId?: number;
    employeeIds?: number[];
    startDate: string;
    endDate: string;
    userId: number;
  }) {
    const { employeeId, employeeIds, startDate, endDate, userId } = params;

    await this.monthlyService.checkDateRangeHasConfirmedMonthly({
      employeeId,
      ...(employeeIds?.length ? { employeeIds } : {}),
      startDate,
      endDate,
      userId,
    });

    const scope = await this.dataScope.visibleScope(userId);
    return this.recalculateWithScope({ employeeId, employeeIds, startDate, endDate, scope });
  }

  /**
   * 按员工 + 日期区间重算日报（审批监听器调用：无登录用户上下文，不做数据范围过滤）。
   * 外出/出差审批状态变化后必须触发，否则日报的 outing/trip 时长不会更新。
   */
  async recalculateForEmployee(employeeId: number, startDate: string, endDate: string) {
    return this.recalculateWithScope({
      employeeId,
      startDate,
      endDate,
      scope: { all: true, ids: [] },
    });
  }

  private async recalculateWithScope(params: {
    employeeId?: number;
    employeeIds?: number[];
    startDate: string;
    endDate: string;
    scope: { all: boolean; ids: number[]; selfEmployeeId?: number | null };
  }) {
    return this.withRecalcLock(() => this.recalculateWithScopeUnlocked(params));
  }

  private async recalculateWithScopeUnlocked(params: {
    employeeId?: number;
    employeeIds?: number[];
    startDate: string;
    endDate: string;
    scope: { all: boolean; ids: number[]; selfEmployeeId?: number | null };
  }) {
    const {
      employeeId,
      employeeIds: requestedEmployeeIds,
      startDate,
      endDate,
      scope,
    } = params;
    const targetIds = requestedEmployeeIds?.length
      ? [...new Set(requestedEmployeeIds)]
      : undefined;

    const rangeStart = new Date(startDate);
    const rangeEnd = new Date(endDate);

    const scheduleWhere: Prisma.ScheduleWhereInput = {
      workDate: {
        gte: rangeStart,
        lte: rangeEnd,
      },
    };
    if (employeeId) scheduleWhere.employeeId = employeeId;
    else if (targetIds) scheduleWhere.employeeId = { in: targetIds };
    if (scope.selfEmployeeId) {
      scheduleWhere.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      scheduleWhere.employee = { departmentId: { in: scope.ids } };
    }

    const schedules = await this.prisma.schedule.findMany({
      where: scheduleWhere,
      include: {
        employee: { select: { id: true, employeeNo: true, departmentId: true } },
        shift: true,
      },
      orderBy: [{ workDate: 'asc' }, { employeeId: 'asc' }],
    });

    // 无排班日到岗（休息日/法定节假日加班）没有 schedule 行可循环，故必须另行按「员工」定位。
    // 一次查出可见范围内的员工，兼作 employeeNo → employeeId 的映射与越权过滤。
    const scopedEmployeeWhere: Prisma.EmployeeWhereInput = {};
    if (employeeId) scopedEmployeeWhere.id = employeeId;
    else if (targetIds) scopedEmployeeWhere.id = { in: targetIds };
    if (scope.selfEmployeeId) {
      scopedEmployeeWhere.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      scopedEmployeeWhere.departmentId = { in: scope.ids };
    }
    const scopedEmployees = await this.prisma.employee.findMany({
      where: scopedEmployeeWhere,
      select: { id: true, employeeNo: true, departmentId: true },
    });

    const employeeIdByNo = new Map<string, number>();
    for (const e of scopedEmployees) employeeIdByNo.set(e.employeeNo, e.id);
    for (const s of schedules) employeeIdByNo.set(s.employee.employeeNo, s.employeeId);

    const employeeIds = [...new Set(employeeIdByNo.values())];
    const employeeNos = [...employeeIdByNo.keys()];

    const leaveRecords = employeeIds.length
      ? await this.prisma.leaveRecord.findMany({
          where: {
            employeeId: { in: employeeIds },
            status: 'approved',
            startDate: { lte: rangeEnd },
            endDate: { gte: rangeStart },
          },
          // 是否有薪假决定「全勤奖是否被取消」，日报需要把该标记落到 unpaidLeaveDays
          include: { vacationType: { select: { isPaid: true } } },
        })
      : [];

    const leaveMap = new Map<string, typeof leaveRecords>();
    for (const leave of leaveRecords) {
      const key = `${leave.employeeId}`;
      if (!leaveMap.has(key)) leaveMap.set(key, []);
      leaveMap.get(key)!.push(leave);
    }

    // 补卡审批只回写考勤日报、不写 punchLog，重算若不把这些已通过的补卡读回来一并归并，
    // 次日 02:00 的全量重算就会把补卡效果覆盖掉（状态退回迟到/缺勤）。
    const approvedMakeups = employeeIds.length
      ? await this.prisma.punchMakeup.findMany({
          where: {
            employeeId: { in: employeeIds },
            status: 'approved',
            punchDate: { gte: rangeStart, lte: rangeEnd },
          },
        })
      : [];

    // punchDate 以 @db.Date（UTC 午夜）存储，键必须与 workDate 同用 UTC 口径对齐
    const makeupMap = new Map<string, typeof approvedMakeups>();
    for (const makeup of approvedMakeups) {
      const key = makeupMatchKey(makeup.employeeId, makeup.punchDate);
      if (!makeupMap.has(key)) makeupMap.set(key, []);
      makeupMap.get(key)!.push(makeup);
    }

    // 已通过的外出/出差申请：按北京业务日与申请时间区间重叠判断当天是否被覆盖，
    // 覆盖则记 outing/trip 时长（无打卡的排班工作日按虚拟出勤处理）
    const approvedFieldWorks = employeeIds.length
      ? await this.prisma.attendanceFieldWork.findMany({
          where: {
            employeeId: { in: employeeIds },
            status: 'approved',
            type: { in: ['outing', 'trip'] },
            startTime: { lt: beijingDateTime(rangeEnd, '00:00', 1) },
            endTime: { gt: beijingDateTime(rangeStart, '00:00') },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
      : [];
    const fieldWorkMap = new Map<number, typeof approvedFieldWorks>();
    for (const fw of approvedFieldWorks) {
      const list = fieldWorkMap.get(fw.employeeId) ?? [];
      list.push(fw);
      fieldWorkMap.set(fw.employeeId, list);
    }

    // 节假日/调休日历：决定「当天算工作日/休息日/法定」——日报状态依赖它
    // （加班时长不再由打卡推算，统一由已批加班申请确定，见 ADR-0041）
    const calendar = await loadHolidayCalendar(this.prisma, rangeStart, rangeEnd);

    // 全局考勤口径（迟到/早退宽限、提前到岗窗口）：与打卡链路共用同一份配置，
    // 否则打卡时按宽限判 normal、次日重算又改成 late，同一行出现两种结论
    const attendanceSettings = await this.settings.getSettings();
    const globalThresholds: GlobalThresholds = {
      lateThreshold: Number(attendanceSettings.lateThreshold ?? 0),
      earlyThreshold: Number(attendanceSettings.earlyThreshold ?? 0),
      earlyClockInMinutes: Number(attendanceSettings.earlyClockInMinutes ?? 60),
    };
    // 迟到分级阈值：只用于给日报打「严重迟到 / 旷工迟到」标签，不改变迟到次数本身
    const lateLevelThresholds: LateLevelThresholds = {
      seriousLateMinutes: Number(attendanceSettings.seriousLateMinutes ?? 30),
      absentLateMinutes: Number(attendanceSettings.absentLateMinutes ?? 60),
    };

    // 异常规则：一次取出启用中的规则，重算后统一生成/清理异常记录。
    // 此前规则表只被 CRUD 接口读写、没有任何业务消费方，配了等于没配。
    const exceptionRules = (await this.prisma.attendanceExceptionRule.findMany({
      where: { status: 'enabled' },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    })) as unknown as ExceptionRuleLike[];

    // 业务日是北京时间的日历日，而 punchTime 是真实时刻，窗口必须按 Asia/Shanghai 换算。
    // 右侧用「结束日 +2 天的 0 点」并配 lt：既覆盖 isNextDay 跨天班次，又避免漏掉 23:59 的打卡。
    const batchStart = beijingDateTime(rangeStart, '00:00');
    const batchEnd = beijingDateTime(rangeEnd, '00:00', 2);

    const allPunches = employeeNos.length
      ? await this.prisma.punchLog.findMany({
          where: {
            employeeNo: { in: employeeNos },
            punchTime: { gte: batchStart, lt: batchEnd },
            // 作废的打卡（定位异常审核判为作废 / 重复记录人工忽略）不参与出勤推导，
            // 否则当天的迟到早退会被一条已作废的打卡一直算着
            status: { not: 'ignored' },
          },
          orderBy: { punchTime: 'asc' },
        })
      : [];

    const punchMap = new Map<string, typeof allPunches>();
    for (const p of allPunches) {
      if (!punchMap.has(p.employeeNo)) punchMap.set(p.employeeNo, []);
      punchMap.get(p.employeeNo)!.push(p);
    }

    let count = 0;
    const matchedExceptions: MatchedException[] = [];
    const scheduledKeys = new Set<string>();
    const dailyWrites: DailyUpsertArgs[] = [];
    for (const sched of schedules) {
      const workDate = sched.workDate;
      scheduledKeys.add(makeupMatchKey(sched.employeeId, workDate));
      const shiftEngine: EngineShift = {
        start: sched.shift.startTime,
        end: sched.shift.endTime,
        isNextDay: sched.shift.isNextDay,
        restDuration: sched.shift.restDuration,
      };

      // 与该业务日的北京时间窗口对齐；跨天班次顺延一整天，右侧用 lt 排他
      const punchStart = beijingDateTime(workDate, '00:00');
      const punchEnd = beijingDateTime(workDate, '00:00', sched.shift.isNextDay ? 2 : 1);

      const punches = (punchMap.get(sched.employee.employeeNo) || []).filter(
        (p) => p.punchTime >= punchStart && p.punchTime < punchEnd,
      );

      const punchTimes = punches.map((p) => ({
        time: this.formatTime(p.punchTime),
      }));

      // 休息班次（Shift.isRest）：公司排的休息日，到岗不算迟到早退、不上班不算缺勤。
      // 此前日报不认 isRest，排了休息班次的员工当天会被记成 absent（缺勤），
      // 月报缺勤天数虚高进而多扣工资。打卡侧（punch.service）早就按「今日为休息日」放行，
      // 两条链路口径必须一致。
      const isRestShift = sched.shift.isRest === true;
      const thresholds = resolveShiftThresholds(sched.shift, globalThresholds);
      const result = isRestShift
        ? // 休息日到岗：只记录首末卡与出勤事实，不做迟到早退判定
          buildRestDayDaily(punchTimes)
        : buildDaily(punchTimes, shiftEngine, {
            lateGrace: thresholds.lateGrace,
            earlyGrace: thresholds.earlyGrace,
            earlyClockIn: thresholds.earlyClockIn,
          });

      const empLeaves = leaveMap.get(`${sched.employeeId}`) || [];
      const dayLeaves = empLeaves
        .filter((l) => {
          const lStart = new Date(l.startDate);
          const lEnd = new Date(l.endDate);
          const wd = new Date(workDate);
          return wd >= lStart && wd <= lEnd;
        })
        .map((l) => ({
          status: l.status as 'approved',
          days: this.calcDailyLeaveDays(l, workDate),
          isFullDay: this.isFullDayLeave(l, workDate),
          isPaid: !!l.vacationType?.isPaid,
        }));

      // 业务日以 UTC 午夜存储，日类型必须走日历 + UTC 星期几：本地 getDay() 在负时区会读成前一天
      const flags = dayTypeFlags(workDate, calendar);
      // 休息班次把平日视同休息日（状态记 weekend），法定节假日优先级更高
      const isHoliday = flags.isHoliday;
      const isWeekend = isRestShift ? !isHoliday : flags.isWeekend;

      const dayMakeups: MakeupRecordInput[] = (
        makeupMap.get(makeupMatchKey(sched.employeeId, workDate)) || []
      ).map((m) => ({
        status: 'approved',
        punchTime: m.makeupTime ? this.formatTime(m.makeupTime) : '',
      }));

      const merged = mergeLeaveMakeupIntoDaily(
        result,
        dayLeaves.map((l) => ({ status: l.status, days: l.days, isFullDay: l.isFullDay })),
        dayMakeups,
        { isWeekend, isHoliday },
      );

      // 迟到分级（ADR-0030）：只打标签，不改迟到次数 —— 旷工/严重迟到是迟到规则的子集，
      // 分档扣款由异常规则按类型区分（见 exception-match.ts 的互斥分组）。
      const lateLevel: LateLevel =
        resolveLateLevel(merged.lateMinutes, lateLevelThresholds) ?? 'normal';

      // 缺卡方向：只有「恰好一次打卡」才能判断缺的是哪一头；休息班次不要求打卡，直接不判
      const shiftStartMinute = this.toMinuteOfDay(sched.shift.startTime);
      const rawShiftEndMinute = this.toMinuteOfDay(sched.shift.endTime);
      const shiftEndMinute =
        sched.shift.isNextDay && rawShiftEndMinute < shiftStartMinute
          ? rawShiftEndMinute + 1440
          : rawShiftEndMinute;
      const alignToShift = (time: string | null | undefined): number | null => {
        if (!time) return null;
        const minute = this.toMinuteOfDay(time);
        // 跨天班次里「凌晨的那张卡」要落到次日时间轴上才能和班次端点比较
        return sched.shift.isNextDay && minute < shiftStartMinute ? minute + 1440 : minute;
      };
      const missing = isRestShift
        ? { missingIn: false, missingOut: false }
        : resolveMissingPunch({
            punchCount: merged.punchCount,
            firstMinute: alignToShift(merged.firstPunch),
            lastMinute: alignToShift(merged.lastPunch),
            shiftStartMinute,
            shiftEndMinute,
          });
      // 外出/出差覆盖：标准工时取非休息班次跨度（不额外扣休息时长，对齐 Excel 8h/9h）；
      // 无班次或休息班次按 480 分钟计
      const fieldWorkType = this.resolveFieldWorkType(
        fieldWorkMap.get(sched.employeeId) || [],
        workDate,
      );
      const standardMinutes = this.shiftSpanMinutes(sched.shift);
      const outingMinutes = fieldWorkType === 'outing' ? standardMinutes : 0;
      const tripMinutes = fieldWorkType === 'trip' ? standardMinutes : 0;

      // 休息班次到岗不算上班，工作时长记 0
      let workMinutes = isRestShift ? 0 : merged.workMinutes;
      let dailyStatus: $Enums.AttendanceDailyStatus = merged.status as $Enums.AttendanceDailyStatus;
      if (fieldWorkType && merged.punchCount === 0) {
        // 无打卡但被已通过外出/出差覆盖：排班工作日按虚拟出勤记标准工时；
        // 休息日/节假日保持休息状态、不虚增工作日
        if (isHoliday) {
          dailyStatus = 'holiday';
          workMinutes = 0;
        } else if (isWeekend || isRestShift) {
          dailyStatus = 'weekend';
          workMinutes = 0;
        } else {
          dailyStatus = 'normal';
          workMinutes = standardMinutes;
        }
      }

      // 无薪假天数单独累计：全勤奖只被无薪假取消
      const unpaidLeaveDays = dayLeaves
        .filter((l) => !l.isPaid)
        .reduce((sum, l) => sum + l.days, 0);

      const firstPunch = merged.firstPunch
        ? this.combineDateTime(workDate, merged.firstPunch, sched.shift.isNextDay, false)
        : null;
      const lastPunch = merged.lastPunch
        ? this.combineDateTime(workDate, merged.lastPunch, sched.shift.isNextDay, true)
        : null;

      dailyWrites.push({
        where: {
          employeeId_workDate: { employeeId: sched.employeeId, workDate },
        },
        create: {
          employeeId: sched.employeeId,
          workDate,
          shiftId: sched.shiftId,
          scheduleId: sched.id,
          firstPunch,
          lastPunch,
          punchCount: merged.punchCount,
          lateMinutes: merged.lateMinutes,
          earlyMinutes: merged.earlyMinutes,
          // 加班不再从打卡推算（ADR-0041）：日报加班字段统一写 0，加班时长由已批申请确定
          overtimeMinutes: 0,
          overtimeWeekdayMinutes: 0,
          overtimeWeekendMinutes: 0,
          overtimeHolidayMinutes: 0,
          leaveDays: merged.leaveDays,
          unpaidLeaveDays,
          lateLevel,
          missingIn: missing.missingIn,
          missingOut: missing.missingOut,
          workMinutes,
          outingMinutes,
          tripMinutes,
          status: dailyStatus,
        },
        update: {
          shiftId: sched.shiftId,
          scheduleId: sched.id,
          firstPunch,
          lastPunch,
          punchCount: merged.punchCount,
          lateMinutes: merged.lateMinutes,
          earlyMinutes: merged.earlyMinutes,
          overtimeMinutes: 0,
          overtimeWeekdayMinutes: 0,
          overtimeWeekendMinutes: 0,
          overtimeHolidayMinutes: 0,
          leaveDays: merged.leaveDays,
          unpaidLeaveDays,
          lateLevel,
          missingIn: missing.missingIn,
          missingOut: missing.missingOut,
          workMinutes,
          outingMinutes,
          tripMinutes,
          status: dailyStatus,
        },
      });
      // 异常规则命中（迟到/早退/缺勤/缺卡）。休息班次、请假、节假日、周末不追异常：
      // 这些状态下「只有一次卡」是正常的（根本没要求打卡），追出来只会污染异常队列。
      if (
        !isRestShift &&
        !(fieldWorkType && merged.punchCount === 0) &&
        !['leave', 'holiday', 'weekend'].includes(dailyStatus)
      ) {
        matchedExceptions.push(
          ...matchExceptions(
            {
              employeeId: sched.employeeId,
              departmentId: sched.employee.departmentId ?? null,
              workDate: workDate.toISOString().slice(0, 10),
              status: dailyStatus,
              lateMinutes: merged.lateMinutes,
              earlyMinutes: merged.earlyMinutes,
              punchCount: merged.punchCount,
              lateLevel,
              missingIn: missing.missingIn,
              missingOut: missing.missingOut,
            },
            exceptionRules,
          ),
        );
      }
      count++;
    }

    count += await this.generateUnscheduledRestDayDailies({
      allPunches,
      employeeIdByNo,
      scheduledKeys,
      calendar,
      dailyWrites,
    });

    // 无排班日被已通过外出/出差覆盖：也要生成/更新日报记录外出/出差时长
    count += await this.generateUnscheduledFieldWorkDailies({
      fieldWorkMap,
      scheduledKeys,
      rangeStart,
      rangeEnd,
      calendar,
      dailyWrites,
    });

    // 所有日报行统一分块并发落库，避免数百条逐条 await
    await this.flushDailyWrites(dailyWrites);

    await this.syncAutoExceptions({
      matched: matchedExceptions,
      rangeStart,
      rangeEnd,
      employeeIds,
    });

    return { count };
  }

  /**
   * 把规则命中的异常写入 / 清理 attendance_exceptions（幂等）。
   *
   * 幂等键 = 员工 + 业务日 + 类型（表上没有唯一约束，故在内存里按同样的键去重）：
   * 每日 02:00 的全量重算会反复跑，若每次都 create，异常队列一天就能翻几十倍。
   * 清理只针对「自动生成且仍 pending」的行：人事已处理的记录不删、人工补录的记录不碰
   * （人工记录不以 AUTO_EXCEPTION_PREFIX 开头）。
   */
  private async syncAutoExceptions(params: {
    matched: MatchedException[];
    rangeStart: Date;
    rangeEnd: Date;
    employeeIds: number[];
  }): Promise<void> {
    const { matched, rangeStart, rangeEnd, employeeIds } = params;
    if (!employeeIds.length) return;

    const existing = await this.prisma.attendanceException.findMany({
      where: {
        employeeId: { in: employeeIds },
        workDate: { gte: rangeStart, lte: rangeEnd },
      },
    });
    const existingByKey = new Map(
      existing.map((row) => [
        exceptionKey(row.employeeId, row.workDate.toISOString().slice(0, 10), row.type),
        row,
      ]),
    );

    const keep = new Set<string>();
    const toCreate: Array<{ item: MatchedException; workDate: Date }> = [];
    const toUpdate: Array<{ id: number; data: Record<string, unknown> }> = [];
    for (const item of matched) {
      const key = exceptionKey(item.employeeId, item.workDate, item.type);
      keep.add(key);
      const current = existingByKey.get(key);
      const workDate = new Date(`${item.workDate}T00:00:00.000Z`);

      if (!current) {
        toCreate.push({ item, workDate });
        continue;
      }

      // 人事已处理（非 pending）的记录保留其结论，重算只更新「还没人管」的那部分
      if (current.status !== 'pending') continue;
      if (
        current.description === item.description &&
        current.deductMinutes === item.deductMinutes
      ) {
        continue;
      }
      toUpdate.push({
        id: current.id,
        data: {
          description: item.description,
          deductMinutes: item.deductMinutes,
          status: item.status,
          resolveType: item.resolveType,
        },
      });
    }

    await this.runInChunks(toCreate, async ({ item, workDate }) => {
      try {
        await this.prisma.attendanceException.create({
          data: {
            employeeId: item.employeeId,
            workDate,
            type: item.type,
            description: item.description,
            status: item.status,
            resolveType: item.resolveType,
            deductMinutes: item.deductMinutes,
          },
        });
      } catch (err) {
        // 内存快照与落库之间有时间差：另一进程（02:00 全量重算 vs 排班写入触发的重算）
        // 可能刚刚 create 过同键异常，撞 (employeeId, workDate, type) 唯一键。
        // 按「对方刚写入、口径相同」处理：跳过即可，绝不能让一条重复异常拖垮整批重算。
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return;
        }
        throw err;
      }
    });
    await this.runInChunks(toUpdate, (u) =>
      this.prisma.attendanceException.update({ where: { id: u.id }, data: u.data as any }),
    );

    // 曾经命中、现在已不成立的自动异常（例如补卡通过后不再迟到）→ 清掉，避免长期挂着
    const stale = existing.filter(
      (row) =>
        row.status === 'pending' &&
        (row.description ?? '').startsWith(AUTO_EXCEPTION_PREFIX) &&
        !keep.has(exceptionKey(row.employeeId, row.workDate.toISOString().slice(0, 10), row.type)),
    );
    await this.runInChunks(stale, (row) =>
      this.prisma.attendanceException.delete({ where: { id: row.id } }),
    );
  }

  /**
   * 无排班日的到岗记录。
   *
   * 日报原本只按排班循环生成，于是「周末/法定节假日到岗但当天没排班」根本不会产生日报，
   * 出勤事实丢失。这里按 (员工, 业务日) 补出这些日报：
   *  - 只处理日历判定为休息日 / 法定节假日的日子；平日无排班不视作「出勤」；
   *  - 迟到/早退无从判定（没有班次可比对），故恒为 0；
   *  - 加班不再从打卡推算（ADR-0041）：日报加班字段统一写 0，加班走加班申请。
   */
  private async generateUnscheduledRestDayDailies(params: {
    allPunches: Array<{ employeeNo: string; punchTime: Date }>;
    employeeIdByNo: Map<string, number>;
    scheduledKeys: Set<string>;
    calendar: Map<string, HolidayDayType>;
    dailyWrites: DailyUpsertArgs[];
  }): Promise<number> {
    const { allPunches, employeeIdByNo, scheduledKeys, calendar, dailyWrites } = params;

    // 打卡按 (员工 → 业务日 → 打卡) 归集。业务日取北京时间的日历日。
    const byEmployee = new Map<string, Map<string, typeof allPunches>>();
    for (const p of allPunches) {
      const employeeId = employeeIdByNo.get(p.employeeNo);
      if (!employeeId) continue;
      const dateKey = beijingBusinessDate(p.punchTime).toISOString().slice(0, 10);
      if (!byEmployee.has(p.employeeNo)) byEmployee.set(p.employeeNo, new Map());
      const byDate = byEmployee.get(p.employeeNo)!;
      if (!byDate.has(dateKey)) byDate.set(dateKey, []);
      byDate.get(dateKey)!.push(p);
    }

    let count = 0;
    for (const [employeeNo, byDate] of byEmployee) {
      const employeeId = employeeIdByNo.get(employeeNo)!;
      for (const [dateKey, punches] of byDate) {
        const workDate = new Date(`${dateKey}T00:00:00.000Z`);
        // 已有排班的当天由上面的排班循环负责，避免重复
        if (scheduledKeys.has(makeupMatchKey(employeeId, workDate))) continue;

        const dayType = resolveDayType(workDate, calendar);
        if (dayType === 'weekday') continue;

        const { isWeekend, isHoliday } = dayTypeFlags(workDate, calendar);
        const base = buildRestDayDaily(
          punches.map((p) => ({ time: this.formatTime(p.punchTime) })),
        );
        const merged = mergeLeaveMakeupIntoDaily(base, [], [], { isWeekend, isHoliday });

        const firstPunch = base.firstPunch ? beijingDateTime(workDate, base.firstPunch) : null;
        const lastPunch = base.lastPunch ? beijingDateTime(workDate, base.lastPunch) : null;

        dailyWrites.push({
          where: { employeeId_workDate: { employeeId, workDate } },
          create: {
            employeeId,
            workDate,
            shiftId: null,
            scheduleId: null,
            firstPunch,
            lastPunch,
            punchCount: base.punchCount,
            lateMinutes: 0,
            earlyMinutes: 0,
            overtimeMinutes: 0,
            overtimeWeekdayMinutes: 0,
            overtimeWeekendMinutes: 0,
            overtimeHolidayMinutes: 0,
            leaveDays: 0,
            unpaidLeaveDays: 0,
            outingMinutes: 0,
            tripMinutes: 0,
            status: merged.status as $Enums.AttendanceDailyStatus,
          },
          update: {
            firstPunch,
            lastPunch,
            punchCount: base.punchCount,
            lateMinutes: 0,
            earlyMinutes: 0,
            overtimeMinutes: 0,
            overtimeWeekdayMinutes: 0,
            overtimeWeekendMinutes: 0,
            overtimeHolidayMinutes: 0,
            leaveDays: 0,
            unpaidLeaveDays: 0,
            outingMinutes: 0,
            tripMinutes: 0,
            status: merged.status as $Enums.AttendanceDailyStatus,
          },
        });
        count++;
      }
    }

    return count;
  }

  /** 判断某业务日是否被已通过外出/出差覆盖；同日同时有出差与外出时优先出差 */
  private resolveFieldWorkType(
    records: Array<{ type: string; startTime: Date; endTime: Date }>,
    workDate: Date,
  ): 'outing' | 'trip' | null {
    const dayStart = beijingDateTime(workDate, '00:00');
    const dayEnd = beijingDateTime(workDate, '00:00', 1);
    const hit = records.find(
      (r) => r.startTime < dayEnd && r.endTime > dayStart && r.type === 'trip',
    );
    if (hit) return 'trip';
    const outing = records.find(
      (r) => r.startTime < dayEnd && r.endTime > dayStart && r.type === 'outing',
    );
    return outing ? 'outing' : null;
  }

  /** 班次跨度分钟（end-start，跨天自动 +1440；不扣休息时长，对齐 Excel 8h/9h） */
  private shiftSpanMinutes(shift: {
    startTime?: string;
    endTime?: string;
    isNextDay?: boolean;
    isRest?: boolean;
  } | null): number {
    if (!shift || shift.isRest || !shift.startTime || !shift.endTime) return 480;
    const start = this.toMinuteOfDay(shift.startTime);
    let end = this.toMinuteOfDay(shift.endTime);
    if (end <= start) end += 1440;
    const span = end - start;
    return span > 0 ? span : 480;
  }

  /**
   * 无排班日的外出/出差日报：确保被审批覆盖的日期也有日报行，记录 outing/trip 时长。
   * 休息日/节假日保持休息状态且工作时长记 0；平日（无排班）按正常出勤记 480 分钟。
   */
  private async generateUnscheduledFieldWorkDailies(params: {
    fieldWorkMap: Map<number, Array<{ type: string; startTime: Date; endTime: Date }>>;
    scheduledKeys: Set<string>;
    rangeStart: Date;
    rangeEnd: Date;
    calendar: Map<string, HolidayDayType>;
    dailyWrites: DailyUpsertArgs[];
  }): Promise<number> {
    const { fieldWorkMap, scheduledKeys, rangeStart, rangeEnd, calendar, dailyWrites } = params;
    let count = 0;
    for (const [employeeId, records] of fieldWorkMap) {
      for (
        let cursor = new Date(rangeStart);
        cursor <= rangeEnd;
        cursor = new Date(cursor.getTime() + 86_400_000)
      ) {
        const workDate = new Date(cursor);
        if (scheduledKeys.has(makeupMatchKey(employeeId, workDate))) continue;
        const type = this.resolveFieldWorkType(records, workDate);
        if (!type) continue;

        const { isWeekend, isHoliday } = dayTypeFlags(workDate, calendar);
        const standardMinutes = 480;
        const outingMinutes = type === 'outing' ? standardMinutes : 0;
        const tripMinutes = type === 'trip' ? standardMinutes : 0;
        const restDay = isWeekend || isHoliday;
        const status: $Enums.AttendanceDailyStatus = isHoliday
          ? 'holiday'
          : isWeekend
            ? 'weekend'
            : 'normal';

        dailyWrites.push({
          where: { employeeId_workDate: { employeeId, workDate } },
          create: {
            employeeId,
            workDate,
            shiftId: null,
            scheduleId: null,
            firstPunch: null,
            lastPunch: null,
            punchCount: 0,
            lateMinutes: 0,
            earlyMinutes: 0,
            overtimeMinutes: 0,
            overtimeWeekdayMinutes: 0,
            overtimeWeekendMinutes: 0,
            overtimeHolidayMinutes: 0,
            leaveDays: 0,
            unpaidLeaveDays: 0,
            workMinutes: restDay ? 0 : standardMinutes,
            outingMinutes,
            tripMinutes,
            status,
          },
          update: {
            outingMinutes,
            tripMinutes,
            workMinutes: restDay ? 0 : standardMinutes,
            status,
          },
        });
        count++;
      }
    }
    return count;
  }

  async list(params: {
    employeeId?: number;
    departmentId?: number;
    startDate?: string;
    endDate?: string;
    status?: string;
    userId: number;
    page: number;
    pageSize: number;
  }) {
    const { employeeId, departmentId, startDate, endDate, status, userId, page, pageSize } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const where: Prisma.AttendanceDailyWhereInput = {};
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }
    if (employeeId) {
      if (scope.selfEmployeeId && scope.selfEmployeeId !== employeeId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权查看其他员工的记录' });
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
    if (startDate && endDate) {
      where.workDate = { gte: new Date(startDate), lte: new Date(endDate) };
    }
    if (status) where.status = status as $Enums.AttendanceDailyStatus;

    const [list, total] = await Promise.all([
      this.prisma.attendanceDaily.findMany({
        where,
        include: {
          // 部门名用于日报列表/导出的「部门」列
          employee: {
            select: {
              id: true,
              employeeNo: true,
              name: true,
              department: { select: { id: true, name: true } },
            },
          },
          shift: { select: { id: true, name: true, startTime: true, endTime: true } },
        },
        orderBy: [{ workDate: 'desc' }, { employeeId: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.attendanceDaily.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  /** 格式化真实时刻为北京时间的 "HH:mm"（班次时刻同样按北京时间定义） */
  private formatTime(date: Date): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
    return `${pick('hour')}:${pick('minute')}`;
  }

  private combineDateTime(workDate: Date, timeStr: string, isNextDay: boolean, isLast: boolean): Date {
    const [h] = timeStr.split(':').map(Number);
    const addDays = isNextDay && isLast && h < 12 ? 1 : 0;
    return beijingDateTime(workDate, timeStr, addDays);
  }

  /** 'HH:MM' → 当天分钟数（0–1439），用于缺卡方向的中点比较 */
  private toMinuteOfDay(timeStr: string): number {
    const [h, m] = timeStr.split(':').map(Number);
    return (Number(h) || 0) * 60 + (Number(m) || 0);
  }

  private calcDailyLeaveDays(leave: any, workDate: Date): number {
    const start = new Date(leave.startDate);
    const end = new Date(leave.endDate);
    const wd = new Date(workDate);
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    wd.setHours(0, 0, 0, 0);
    const totalDays = Math.ceil((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    if (totalDays <= 1) return Number(leave.days) || 1;
    return Math.min(1, Number(leave.days) / totalDays || 1);
  }

  private isFullDayLeave(leave: any, workDate: Date): boolean {
    const start = new Date(leave.startDate);
    const end = new Date(leave.endDate);
    const wd = new Date(workDate);
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    wd.setHours(0, 0, 0, 0);
    const totalDays = Math.ceil((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    if (totalDays <= 1) return true;
    const daily = Number(leave.days) / totalDays;
    return daily >= 1;
  }
}

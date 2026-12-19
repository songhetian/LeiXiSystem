// S25 · 考勤 / 排班 / 绩效 / 报销 演示数据（幂等，可重复执行）
//
// 用法：
//   pnpm --filter @lei/backend seed:demo
//   或  cd backend && npx dotenv -e ../.env -- tsx prisma/seed-demo-attendance.ts
//
// 与 prisma/seed.ts 的分工：
//   seed.ts        —— 基础主数据（权限/角色/账号/部门/员工/薪资），必跑；
//   seed-demo-*.ts —— 业务演示数据，按需跑，**不并入主 seed**，
//                     原因是它依赖员工与部门已存在，且会写入大量按日期生成的行。
//
// 幂等策略：班次按 name upsert、排班/打卡/日报按业务唯一键跳过重复、
// 请假/加班/补卡/报销/绩效按「业务指纹」先查后建，重复执行不会翻倍。
import { PrismaClient } from '@prisma/client';
import { buildDaily, buildRestDayDaily } from '../src/attendance/engine/attendance-engine';
import { resolveShiftThresholds } from '../src/attendance/engine/shift-thresholds';
import { resolveLateLevel, resolveMissingPunch } from '../src/attendance/engine/late-level';
import { buildMonthly } from '../src/attendance/engine/monthly-engine';
import { resolveDayType } from '../src/attendance/engine/workday-calendar';
import { beijingBusinessDate, beijingDateTime } from '../src/common/date.util';
import { computeFinalScore, mapRating } from '../src/performance/engine/score';

const prisma = new PrismaClient();

const DEMO_DEVICE = 'DEMO-WEB';
const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** 业务日 → 'YYYY-MM-DD' */
function key(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 业务日 → 'YYYY-MM' */
function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** 业务日是否工作日（周一~周五；节假日日历不在此演示脚本范围内） */
function isWeekday(date: Date): boolean {
  const dow = date.getUTCDay();
  return dow >= 1 && dow <= 5;
}

/** 最近 n 个工作日的业务日列表（含今天之前，从早到晚） */
function recentWeekdays(anchor: Date, days: number): Date[] {
  const result: Date[] = [];
  let cursor = addDays(anchor, -1);
  while (result.length < days) {
    if (isWeekday(cursor)) result.unshift(cursor);
    cursor = addDays(cursor, -1);
  }
  return result;
}

/** 最近 n 个周六 */
function recentSaturdays(anchor: Date, days: number): Date[] {
  const result: Date[] = [];
  let cursor = addDays(anchor, -1);
  while (result.length < days) {
    if (cursor.getUTCDay() === 6) result.unshift(cursor);
    cursor = addDays(cursor, -1);
  }
  return result;
}

async function upsertShift(data: {
  name: string;
  startTime: string;
  endTime: string;
  isNextDay?: boolean;
  isRest?: boolean;
  restDuration?: number;
  lateThreshold?: number;
  earlyThreshold?: number;
  color: string;
  description: string;
}) {
  return prisma.shift.upsert({
    where: { name: data.name },
    update: {},
    create: {
      name: data.name,
      startTime: data.startTime,
      endTime: data.endTime,
      isNextDay: data.isNextDay ?? false,
      isRest: data.isRest ?? false,
      restDuration: data.restDuration ?? 60,
      lateThreshold: data.lateThreshold ?? 5,
      earlyThreshold: data.earlyThreshold ?? 5,
      useGlobalThreshold: false,
      color: data.color,
      description: data.description,
      isActive: true,
    },
  });
}

/** 'HH:mm' → 当天分钟数 */
function toMinuteOfDay(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return (Number(h) || 0) * 60 + (Number(m) || 0);
}

/** 打卡计划：每个员工按索引套一种典型场景，覆盖迟到/早退/缺卡/加班/正常 */
type PunchPlan = { inTime: string | null; outTime: string | null };

function punchPlanOf(index: number, dayIndex: number): PunchPlan {
  switch ((index + dayIndex) % 6) {
    case 0:
      return { inTime: '08:52', outTime: '18:06' };
    case 1:
      return { inTime: '09:18', outTime: '18:04' }; // 普通迟到 18 分钟（分级 normal）
    case 2:
      // 严重迟到 45 分钟：命中「演示-严重迟到」分档规则（30~59 分钟）
      return { inTime: '09:45', outTime: '18:30' };
    case 3:
      return { inTime: '08:50', outTime: '17:36' }; // 早退（标准班 18:00 下班）
    case 4:
      return { inTime: '08:55', outTime: null }; // 缺下班卡
    default:
      return { inTime: '08:48', outTime: '21:12' }; // 加班到 21:12
  }
}

/**
 * 考勤组（ADR-0030）：组名取自公司真实钉钉报表的「考勤组」列。
 * 与部门是两条正交维度——真实报表里「客服部」下面同时存在 6 个考勤组，
 * 排班与统计都按组走。这里给演示员工按序号挂到不同组，方便页面看到分组效果。
 */
async function seedAttendanceGroups(
  employees: { id: number; name: string }[],
  shifts: Awaited<ReturnType<typeof seedShifts>>,
  departmentId: number,
) {
  const groupDefs = [
    { code: 'demo-linnei', name: '演示-林内销售部组', shiftId: shifts.standard.id },
    { code: 'demo-nestle', name: '演示-雀巢组', shiftId: shifts.standard.id },
    { code: 'demo-pop', name: '演示-POP 组', shiftId: shifts.standard.id },
    { code: 'demo-night', name: '演示-夜班组', shiftId: shifts.night.id, rotationShiftIds: [shifts.standard.id, shifts.night.id], rotationCycleDays: 2 },
  ];

  const groups: { id: number; code: string }[] = [];
  for (const def of groupDefs) {
    const group = await prisma.attendanceGroup.upsert({
      where: { code: def.code },
      update: {},
      create: {
        code: def.code,
        name: def.name,
        departmentId,
        shiftId: def.shiftId,
        ...(def.rotationShiftIds
          ? { rotationShiftIds: def.rotationShiftIds, rotationCycleDays: def.rotationCycleDays }
          : {}),
        description: '演示数据：考勤组（共享默认班次，可整组批量排班）',
      },
    });
    groups.push({ id: group.id, code: group.code });
  }

  // 按序号轮转挂组；已挂别的组则覆盖（整组归属是唯一事实，不做多组）
  for (const [index, emp] of employees.entries()) {
    const target = groups[index % groups.length];
    await prisma.employee.update({
      where: { id: emp.id },
      data: { attendanceGroupId: target.id },
    });
  }
  return groups.length;
}

async function seedShifts() {
  const standard = await upsertShift({
    name: '演示-标准班',
    startTime: '09:00',
    endTime: '18:00',
    restDuration: 60,
    color: '#2E6F8E',
    description: '演示数据：标准白班 09:00-18:00，午休 60 分钟',
  });
  const night = await upsertShift({
    name: '演示-夜班',
    startTime: '22:00',
    endTime: '06:00',
    isNextDay: true,
    restDuration: 60,
    color: '#4C1D95',
    description: '演示数据：跨天夜班 22:00-次日 06:00',
  });
  const rest = await upsertShift({
    name: '演示-休息',
    startTime: '00:00',
    endTime: '00:00',
    isRest: true,
    restDuration: 0,
    color: '#9CA3AF',
    description: '演示数据：休息班次，用于周末值班/加班归集',
  });
  return { standard, night, rest };
}

async function seedSchedules(
  employees: { id: number; employeeNo: string; name: string }[],
  shifts: Awaited<ReturnType<typeof seedShifts>>,
  weekdays: Date[],
  saturdays: Date[],
) {
  const rows: { employeeId: number; shiftId: number; workDate: Date }[] = [];
  employees.forEach((emp, index) => {
    weekdays.forEach((day) => {
      // 第一个员工周一上夜班，演示「跨天班次归属日」：
      // 夜班 22:00-次日 06:00 与次日 09:00 的标准班首尾不重叠（06:00 < 09:00），是合法排班
      const isNight = index === 0 && day.getUTCDay() === 1;
      rows.push({
        employeeId: emp.id,
        shiftId: isNight ? shifts.night.id : shifts.standard.id,
        workDate: day,
      });
    });
    // 每个人最近两个周六排休息班（周末值班），供「休息日加班 2 倍」演示
    saturdays.slice(-2).forEach((day) => {
      rows.push({ employeeId: emp.id, shiftId: shifts.rest.id, workDate: day });
    });
  });
  if (rows.length > 0) {
    await prisma.schedule.createMany({ data: rows, skipDuplicates: true });
  }
  return rows.length;
}

async function seedPunches(
  employees: { id: number; employeeNo: string; name: string }[],
  weekdays: Date[],
  saturdays: Date[],
) {
  const rows: {
    employeeNo: string;
    deviceNo: string;
    punchTime: Date;
    punchType: string;
    source: 'manual';
    status: 'matched';
    locationStatus: string;
    distanceMeters: number;
  }[] = [];

  employees.forEach((emp, index) => {
    weekdays.forEach((day, dayIndex) => {
      // 员工 0 周一上夜班（22:00-次日 06:00）：打卡必须与排班口径一致，
      // 否则演示页上「夜班排班 + 早班打卡」会立刻自相矛盾
      const isNightShift = index === 0 && day.getUTCDay() === 1;
      if (isNightShift) {
        rows.push({
          employeeNo: emp.employeeNo,
          deviceNo: DEMO_DEVICE,
          punchTime: beijingDateTime(day, '21:50'),
          punchType: 'in',
          source: 'manual',
          status: 'matched',
          locationStatus: 'normal',
          distanceMeters: 20,
        });
        rows.push({
          employeeNo: emp.employeeNo,
          deviceNo: DEMO_DEVICE,
          punchTime: beijingDateTime(day, '06:10', 1),
          punchType: 'out',
          source: 'manual',
          status: 'matched',
          locationStatus: 'normal',
          distanceMeters: 20,
        });
        return;
      }
      const plan = punchPlanOf(index, dayIndex);
      if (plan.inTime) {
        rows.push({
          employeeNo: emp.employeeNo,
          deviceNo: DEMO_DEVICE,
          punchTime: beijingDateTime(day, plan.inTime),
          punchType: 'in',
          source: 'manual',
          status: 'matched',
          locationStatus: 'normal',
          distanceMeters: 12 + index * 3,
        });
      }
      if (plan.outTime) {
        rows.push({
          employeeNo: emp.employeeNo,
          deviceNo: DEMO_DEVICE,
          punchTime: beijingDateTime(day, plan.outTime),
          punchType: 'out',
          source: 'manual',
          status: 'matched',
          locationStatus: 'normal',
          distanceMeters: 15 + index * 2,
        });
      }
    });

    // 周末值班（休息日加班）：10:00-15:00，两个周六
    saturdays.slice(-2).forEach((day) => {
      rows.push({
        employeeNo: emp.employeeNo,
        deviceNo: DEMO_DEVICE,
        punchTime: beijingDateTime(day, '10:00'),
        punchType: 'in',
        source: 'manual',
        status: 'matched',
        locationStatus: 'home',
        distanceMeters: 0,
      });
      rows.push({
        employeeNo: emp.employeeNo,
        deviceNo: DEMO_DEVICE,
        punchTime: beijingDateTime(day, '15:00'),
        punchType: 'out',
        source: 'manual',
        status: 'matched',
        locationStatus: 'home',
        distanceMeters: 0,
      });
    });
  });

  await prisma.punchLog.createMany({ data: rows, skipDuplicates: true });
  return rows;
}

/**
 * 定位异常待审：一条超出围栏、已填原因、等待 HR 审核的打卡。
 * 这条数据是「定位异常审核」页的演示入口（认可 / 作废）。
 */
async function seedLocationReviewPending(employee: { employeeNo: string }, weekday: Date) {
  const punchTime = beijingDateTime(weekday, '09:05');
  const existing = await prisma.punchLog.findUnique({
    where: {
      employeeNo_punchTime_deviceNo: {
        employeeNo: employee.employeeNo,
        punchTime,
        deviceNo: DEMO_DEVICE,
      },
    },
  });
  if (existing) {
    if (existing.locationReviewStatus === null && existing.locationStatus === 'outside') {
      await prisma.punchLog.update({
        where: { id: existing.id },
        data: { locationReviewStatus: 'pending' },
      });
    }
    return;
  }
  await prisma.punchLog.create({
    data: {
      employeeNo: employee.employeeNo,
      deviceNo: DEMO_DEVICE,
      punchTime,
      punchType: 'in',
      source: 'manual',
      status: 'matched',
      locationStatus: 'outside',
      distanceMeters: 1820,
      accuracy: 45,
      clientIp: '203.0.113.24',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Demo',
      locationNote: '外出拜访客户，就近用手机打卡',
      locationReviewStatus: 'pending',
    },
  });
}

/**
 * 考勤日报 / 月报：直接用同一套引擎算，保证「演示数据」与线上重算口径一致
 * （否则演示页上的迟到分钟数与重算结果对不上，反而误导验收）。
 */
async function seedDailies(
  employees: { id: number; employeeNo: string; name: string }[],
  shifts: Awaited<ReturnType<typeof seedShifts>>,
  weekdays: Date[],
  saturdays: Date[],
) {
  const thresholds = resolveShiftThresholds({ useGlobalThreshold: true }, {});
  const dailyRows: any[] = [];

  for (const [index, emp] of employees.entries()) {
    const punchesByDay = new Map<string, { time: string; punchType: string }[]>();

    weekdays.forEach((day, dayIndex) => {
      const plan = punchPlanOf(index, dayIndex);
      const list: { time: string; punchType: string }[] = [];
      if (plan.inTime) list.push({ time: plan.inTime, punchType: 'in' });
      if (plan.outTime) list.push({ time: plan.outTime, punchType: 'out' });
      if (list.length > 0) punchesByDay.set(key(day), list);
    });

    saturdays.slice(-2).forEach((day) => {
      punchesByDay.set(key(day), [
        { time: '10:00', punchType: 'in' },
        { time: '15:00', punchType: 'out' },
      ]);
    });

    for (const [dayKey, punches] of punchesByDay) {
      const day = new Date(`${dayKey}T00:00:00.000Z`);
      const isRestDay = saturdays.some((s) => key(s) === dayKey);
      const result = isRestDay
        ? buildRestDayDaily(punches.map((p) => ({ time: p.time })))
        : buildDaily(punches.map((p) => ({ time: p.time })), {
            start: shifts.standard.startTime,
            end: shifts.standard.endTime,
            isNextDay: false,
          }, thresholds);
      // 夜班员工的周一日报按夜班口径算（22:00-次日 06:00）
      const isNightShift = index === 0 && day.getUTCDay() === 1;
      const finalResult = isNightShift
        ? buildDaily(
            [
              { time: '21:50' },
              { time: '06:10' },
            ],
            { start: shifts.night.startTime, end: shifts.night.endTime, isNextDay: true },
            thresholds,
          )
        : result;

      const shift = isRestDay ? shifts.rest : isNightShift ? shifts.night : shifts.standard;

      // 迟到分级 / 缺卡方向 / 工作时长：与线上重算走同一批纯函数，
      // 避免演示数据「看起来正常、一重算就变样」。
      const lateLevel = isRestDay
        ? 'normal'
        : resolveLateLevel(finalResult.lateMinutes) ?? 'normal';
      const shiftStartMinute = toMinuteOfDay(shift.startTime);
      const rawEndMinute = toMinuteOfDay(shift.endTime);
      const shiftEndMinute =
        isNightShift && rawEndMinute < shiftStartMinute ? rawEndMinute + 1440 : rawEndMinute;
      const missing = isRestDay
        ? { missingIn: false, missingOut: false }
        : resolveMissingPunch({
            punchCount: finalResult.punchCount,
            firstMinute: finalResult.firstMinute,
            lastMinute: finalResult.lastMinute,
            shiftStartMinute,
            shiftEndMinute,
          });
      dailyRows.push({
        employeeId: emp.id,
        workDate: day,
        shiftId: shift.id,
        firstPunch: finalResult.firstPunch ? beijingDateTime(day, finalResult.firstPunch) : null,
        lastPunch: finalResult.lastPunch
          ? beijingDateTime(day, finalResult.lastPunch, isNightShift ? 1 : 0)
          : null,
        punchCount: finalResult.punchCount,
        lateMinutes: finalResult.lateMinutes,
        earlyMinutes: finalResult.earlyMinutes,
        absentMinutes: 0,
        // 加班不再从打卡推算（ADR-0041）：日报加班字段统一 0，加班走加班申请
        overtimeMinutes: 0,
        overtimeWeekdayMinutes: 0,
        overtimeWeekendMinutes: 0,
        overtimeHolidayMinutes: 0,
        leaveDays: 0,
        unpaidLeaveDays: 0,
        lateLevel,
        missingIn: missing.missingIn,
        missingOut: missing.missingOut,
        workMinutes: isRestDay ? 0 : finalResult.workMinutes,
        status: finalResult.status,
      });
    }
  }

  for (const row of dailyRows) {
    const { employeeId, workDate, ...rest } = row;
    // update 同步重算结果：否则重跑种子时旧日报不会刷新新口径（迟到分级/缺卡方向/工作时长）
    await prisma.attendanceDaily.upsert({
      where: { employeeId_workDate: { employeeId, workDate } },
      update: rest,
      create: row,
    });
  }
  return dailyRows;
}

/**
 * 月度汇总：直接用 buildMonthly 聚合本次生成的日报。
 * 手写一份 sum 逻辑很容易和线上口径分叉（比如休息天数怎么算、严重迟到是否叠加），
 * 演示数据一旦与真实重算结果不一致，验收时反而误导人。
 */
async function seedMonthly(
  employees: { id: number; name: string }[],
  dailies: any[],
  anchor: Date,
) {
  const month = monthKey(anchor);
  const monthDailies = dailies.filter((row) => monthKey(row.workDate) === month);

  // 加班小时以已批加班申请为准（ADR-0041），按申请日期日类型分桶
  const [y, m] = month.split('-').map(Number);
  const overtimes = await prisma.overtimeRecord.findMany({
    where: {
      employeeId: { in: employees.map((e) => e.id) },
      status: 'approved',
      overtimeDate: { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) },
    },
    select: { employeeId: true, overtimeDate: true, hours: true },
  });

  let count = 0;
  for (const emp of employees) {
    const rows = monthDailies.filter((row) => row.employeeId === emp.id);
    const overtimeHours = { weekday: 0, weekend: 0, holiday: 0 };
    for (const o of overtimes) {
      if (o.employeeId !== emp.id) continue;
      const dayType = resolveDayType(o.overtimeDate, new Map());
      overtimeHours[dayType] = Math.round((overtimeHours[dayType] + Number(o.hours)) * 100) / 100;
    }
    const result = buildMonthly(
      rows.map((row) => ({
        workDate: key(row.workDate),
        status: row.status,
        lateMinutes: row.lateMinutes,
        earlyMinutes: row.earlyMinutes,
        leaveMinutes: Math.round(Number(row.leaveDays ?? 0) * 480),
        unpaidLeaveMinutes: Math.round(Number(row.unpaidLeaveDays ?? 0) * 480),
        workMinutes: row.workMinutes,
        lateLevel: row.lateLevel,
        missingIn: row.missingIn,
        missingOut: row.missingOut,
      })),
      { overtimeHours },
    );

    const metrics = {
      workDays: result.workDays,
      shouldWorkDays: result.shouldWorkDays,
      attendanceRate: result.attendanceRate,
      lateToAbsentDays: result.lateToAbsentDays,
      restDays: result.restDays,
      workMinutes: result.workMinutes,
      lateCount: result.lateCount,
      seriousLateCount: result.seriousLateCount,
      seriousLateMinutes: result.seriousLateMinutes,
      absentLateCount: result.absentLateCount,
      earlyCount: result.earlyCount,
      totalLateMinutes: result.totalLateMinutes,
      totalEarlyMinutes: result.totalEarlyMinutes,
      absentDays: result.absentDays,
      missingInCount: result.missingInCount,
      missingOutCount: result.missingOutCount,
      leaveMinutes: result.leaveMinutes,
      unpaidLeaveMinutes: result.unpaidLeaveMinutes,
      overtimeHours: result.overtimeHours,
      overtimeWeekdayHours: result.overtimeWeekdayHours,
      overtimeWeekendHours: result.overtimeWeekendHours,
      overtimeHolidayHours: result.overtimeHolidayHours,
    };

    await prisma.attendanceMonthly.upsert({
      where: { employeeId_month: { employeeId: emp.id, month } },
      // 已存在的草稿行同样刷新：否则重跑种子拿不到新口径字段（旧库升级后尤其明显）
      update: { ...metrics, status: 'draft' },
      create: {
        employeeId: emp.id,
        month,
        ...metrics,
        status: 'draft',
      },
    });
    count++;
  }
  return count;
}

/** 请假（年假有薪 / 事假无薪）+ 补卡 + 加班申请 */
async function seedLeaveAndOvertime(
  employees: { id: number; name: string }[],
  weekdays: Date[],
) {
  const annual = await prisma.vacationType.upsert({
    where: { code: 'annual' },
    update: {},
    create: { code: 'annual', name: '年假', baseDays: 5, isPaid: true, enabled: true, sortOrder: 1 },
  });
  const personal = await prisma.vacationType.upsert({
    where: { code: 'personal' },
    update: {},
    create: {
      code: 'personal',
      name: '事假',
      baseDays: 0,
      isPaid: false,
      enabled: true,
      sortOrder: 2,
    },
  });
  // 调休（ADR-0030）：countsAsCompTime=true 表示这条请假会抵扣「转调休」加班攒下的额度，
  // 调休余额完全由 加班记录 − 调休记录 推导，不另建余额表。
  const compTime = await prisma.vacationType.upsert({
    where: { code: 'comp_time' },
    update: { countsAsCompTime: true, unit: 'day' },
    create: {
      code: 'comp_time',
      name: '调休',
      baseDays: 0,
      isPaid: true,
      enabled: true,
      sortOrder: 3,
      unit: 'day',
      countsAsCompTime: true,
    },
  });
  // 小时制假期：演示「哺乳假 1 小时」在月报请假明细里按小时展示
  await prisma.vacationType.upsert({
    where: { code: 'nursing' },
    update: { unit: 'hour' },
    create: {
      code: 'nursing',
      name: '哺乳假',
      baseDays: 0,
      isPaid: true,
      enabled: true,
      sortOrder: 4,
      unit: 'hour',
    },
  });

  // 事假一天（已通过）+ 年假两天（待审批），落在最近的业务日上
  const leaveDefs = [
    { employee: employees[1 % employees.length], type: personal, day: weekdays[weekdays.length - 3], days: 1, status: 'approved' as const, reason: '家中有事，申请事假一天' },
    { employee: employees[2 % employees.length], type: annual, day: weekdays[weekdays.length - 2], days: 2, status: 'pending' as const, reason: '提前安排年假出行' },
  ];
  let leaveCount = 0;
  for (const def of leaveDefs) {
    const startDate = def.day;
    const endDate = addDays(def.day, def.days - 1);
    const existing = await prisma.leaveRecord.findFirst({
      where: {
        employeeId: def.employee.id,
        vacationTypeId: def.type.id,
        startDate,
        endDate,
      },
    });
    if (existing) continue;
    await prisma.leaveRecord.create({
      data: {
        employeeId: def.employee.id,
        vacationTypeId: def.type.id,
        startDate,
        endDate,
        days: def.days,
        reason: def.reason,
        status: def.status,
        approvedAt: def.status === 'approved' ? beijingDateTime(def.day, '09:00') : null,
      },
    });
    // 已通过的请假要体现在日报里（否则「请假」页与考勤日报对不上）
    if (def.status === 'approved') {
      await prisma.attendanceDaily.upsert({
        where: { employeeId_workDate: { employeeId: def.employee.id, workDate: startDate } },
        update: { status: 'leave', leaveDays: def.days, unpaidLeaveDays: def.type.isPaid ? 0 : def.days },
        create: {
          employeeId: def.employee.id,
          workDate: startDate,
          punchCount: 0,
          status: 'leave',
          leaveDays: def.days,
          unpaidLeaveDays: def.type.isPaid ? 0 : def.days,
        },
      });
    }
    leaveCount++;
  }

  // 补卡申请（漏打卡员工的缺卡补录，待审批）
  const makeupEmployee = employees[3 % employees.length];
  const makeupDay = weekdays[weekdays.length - 1];
  const makeupExists = await prisma.punchMakeup.findFirst({
    where: { employeeId: makeupEmployee.id, punchDate: makeupDay, punchType: 'out' },
  });
  if (!makeupExists) {
    await prisma.punchMakeup.create({
      data: {
        employeeId: makeupEmployee.id,
        punchDate: makeupDay,
        punchType: 'out',
        makeupTime: beijingDateTime(makeupDay, '18:05'),
        reason: '下班忘记打卡，申请补卡',
        status: 'pending',
      },
    });
  }

  // 加班申请（与上面的加班打卡对应，已通过；算薪与日报加班封顶会用到）
  // 两条记录覆盖两种补偿方式：一条转调休（攒调休额度），一条转加班费（算薪）
  const overtimeDefs = [
    {
      employee: employees[0],
      day: weekdays[weekdays.length - 1],
      start: '18:30',
      end: '21:00',
      hours: 2.5,
      compensation: 'comp_time',
      reason: '客户系统上线值守（转调休）',
    },
    {
      employee: employees[1 % employees.length],
      day: weekdays[weekdays.length - 2],
      start: '18:30',
      end: '20:00',
      hours: 1.5,
      compensation: 'overtime_pay',
      reason: '月末对账加班（转加班费）',
    },
  ];
  for (const def of overtimeDefs) {
    const exists = await prisma.overtimeRecord.findFirst({
      where: { employeeId: def.employee.id, overtimeDate: def.day },
    });
    if (exists) continue;
    await prisma.overtimeRecord.create({
      data: {
        employeeId: def.employee.id,
        overtimeDate: def.day,
        startTime: beijingDateTime(def.day, def.start),
        endTime: beijingDateTime(def.day, def.end),
        hours: def.hours,
        compensation: def.compensation,
        reason: def.reason,
        status: 'approved',
        approvedAt: beijingDateTime(def.day, '18:00'),
      },
    });
  }

  // 调休请假（抵扣上面那条转调休加班）：让「调休余额」页有正数可看、也有扣减可核
  const compDay = weekdays[weekdays.length - 3];
  const compLeaveExists = await prisma.leaveRecord.findFirst({
    where: { employeeId: employees[0].id, vacationTypeId: compTime.id, startDate: compDay },
  });
  if (!compLeaveExists) {
    await prisma.leaveRecord.create({
      data: {
        employeeId: employees[0].id,
        vacationTypeId: compTime.id,
        startDate: compDay,
        endDate: compDay,
        days: 0.5,
        reason: '用加班转的调休抵半天',
        status: 'approved',
        approvedAt: beijingDateTime(compDay, '09:30'),
      },
    });
  }

  return leaveCount;
}

/** 考勤异常规则 + 扣款规则（配置页有数据，日报重算/月报扣款才有口径可跑） */
async function seedAttendanceRules() {
  const exceptionRules = [
    { name: '演示-迟到扣款', type: 'late', threshold: 1, thresholdMax: 29, deductMinutes: 10, sortOrder: 1, description: '迟到 1~29 分钟，扣 10 分钟' },
    // 严重/旷工迟到是「迟到」的分档规则：同一件事只按最高档扣一次（见 exception-match 互斥分组）
    { name: '演示-严重迟到', type: 'serious_late', threshold: 30, thresholdMax: 59, deductMinutes: 60, sortOrder: 2, description: '迟到 30~59 分钟，扣 60 分钟' },
    { name: '演示-旷工迟到', type: 'absent_late', threshold: 60, thresholdMax: null, deductMinutes: 240, sortOrder: 3, description: '迟到 60 分钟以上，按旷工半天扣 240 分钟' },
    { name: '演示-早退', type: 'early', threshold: 1, thresholdMax: null, deductMinutes: 10, sortOrder: 4, description: '早退 1 分钟以上，扣 10 分钟' },
    // 缺卡按方向分规则：补卡审批与责任认定都要区分是上班卡还是下班卡
    { name: '演示-上班缺卡', type: 'missing_in', threshold: 1, thresholdMax: null, deductMinutes: 0, sortOrder: 5, description: '缺上班卡，生成待办并提醒补卡' },
    { name: '演示-下班缺卡', type: 'missing_out', threshold: 1, thresholdMax: null, deductMinutes: 0, sortOrder: 6, description: '缺下班卡，生成待办并提醒补卡' },
    { name: '演示-缺勤', type: 'absent', threshold: 1, thresholdMax: null, deductMinutes: 480, sortOrder: 7, description: '全天未打卡，扣 1 天' },
  ];
  for (const rule of exceptionRules) {
    const existing = await prisma.attendanceExceptionRule.findFirst({ where: { name: rule.name } });
    if (existing) continue;
    await prisma.attendanceExceptionRule.create({
      data: { ...rule, departmentId: null, autoResolve: false, status: 'enabled' },
    });
  }

  const deductionRules: any[] = [
    { name: '演示-迟到固定扣款', type: 'late', method: 'amount', amount: 20, description: '每次迟到扣 20 元' },
    { name: '演示-缺勤按日工资 1 倍', type: 'absent', method: 'multiplier', multiplier: 1, description: '每缺勤一天扣一天工资' },
    { name: '演示-事假按日工资 1 倍', type: 'leave', method: 'multiplier', multiplier: 1, leaveType: 'personal', description: '无薪事假按天扣款' },
  ];
  for (const rule of deductionRules) {
    const existing = await prisma.deductionRule.findFirst({ where: { name: rule.name } });
    if (existing) continue;
    await prisma.deductionRule.create({ data: { ...rule, enabled: true } });
  }
}

/** 报销：类型 + 各状态单据（草稿 / 待提交 / 审批中 / 已通过并付款） */
async function seedReimbursements(applicants: { userId: number | null; name: string; departmentId: number }[]) {
  const typeDefs = [
    { code: 'travel', name: '差旅费', description: '出差交通、住宿、餐补' },
    { code: 'office', name: '办公费', description: '办公用品、耗材' },
    { code: 'entertain', name: '业务招待费', description: '客户招待' },
  ];
  const typeIds: Record<string, number> = {};
  for (const t of typeDefs) {
    const row = await prisma.reimbursementType.upsert({
      where: { code: t.code },
      update: { name: t.name, description: t.description },
      create: { ...t, status: 'active' },
    });
    typeIds[t.code] = row.id;
  }

  const usable = applicants.filter((a) => a.userId !== null) as {
    userId: number;
    name: string;
    departmentId: number;
  }[];
  if (usable.length === 0) return 0;

  const billDefs = [
    { no: 'BXD0001', typeCode: 'travel', title: '上海客户现场支持差旅', total: 1280, status: 'approved' as const, items: [{ itemType: '交通费', amount: 680 }, { itemType: '住宿费', amount: 600 }], withAttachment: true },
    { no: 'BXD0002', typeCode: 'office', title: '客服中心耳机采购', total: 480, status: 'pending' as const, items: [{ itemType: '办公用品', amount: 480 }], withAttachment: false },
    { no: 'BXD0003', typeCode: 'entertain', title: '重点客户商务餐叙', total: 860, status: 'approving' as const, items: [{ itemType: '招待餐费', amount: 860 }], withAttachment: true },
    { no: 'BXD0004', typeCode: 'travel', title: '杭州驻场差旅（草稿）', total: 320, status: 'draft' as const, items: [{ itemType: '交通费', amount: 320 }], withAttachment: false },
    { no: 'BXD0005', typeCode: 'office', title: '打印耗材补充', total: 260, status: 'rejected' as const, items: [{ itemType: '办公用品', amount: 260 }], withAttachment: false },
  ];

  let count = 0;
  for (const [index, bill] of billDefs.entries()) {
    const existing = await prisma.reimbursement.findUnique({ where: { reimbursementNo: bill.no } });
    if (existing) continue;
    const applicant = usable[index % usable.length];
    const created = await prisma.reimbursement.create({
      data: {
        reimbursementNo: bill.no,
        typeId: typeIds[bill.typeCode],
        typeCode: bill.typeCode,
        title: bill.title,
        description: '演示数据：S25 报销演示单据',
        totalAmount: bill.total,
        applicantId: applicant.userId,
        applicantName: applicant.name,
        departmentId: applicant.departmentId,
        status: bill.status,
        items: {
          create: bill.items.map((item) => ({
            name: item.itemType,
            itemType: item.itemType,
            amount: item.amount,
            expenseDate: addDays(beijingBusinessDate(), -5),
            description: '演示明细',
            attachmentUrl: bill.withAttachment ? 'https://example.com/demo-invoice.pdf' : null,
          })),
        },
        attachments: bill.withAttachment
          ? { create: [{ fileName: 'invoice-demo.pdf', fileUrl: 'https://example.com/demo-invoice.pdf' }] }
          : undefined,
      },
    });
    // 已通过的差旅单补一张付款单，演示「已付款」链路
    if (bill.status === 'approved') {
      await prisma.reimbursementPayment.create({
        data: {
          reimbursementId: created.id,
          amount: bill.total,
          paymentDate: beijingBusinessDate(),
          status: 'paid',
          payMethod: 'bank',
          remark: '演示数据：银行转账已支付',
          paidAt: beijingDateTime(beijingBusinessDate(), '15:00'),
        },
      });
    }
    count++;
  }
  return count;
}

/** 绩效：一个进行中的周期 + 目标（权重合计 100）+ 两条评估（自动算总分与等级） */
/** 参保演示：方案 + 部分员工参保（其余员工不参保，验证算薪「有五险的扣、没五险的不扣」） */
async function seedSocialInsurance(employees: { id: number; employeeNo: string; name: string }[]) {
  const rates = {
    pension: { company: 16, personal: 8 },
    medical: { company: 8, personal: 2 },
    unemployment: { company: 0.5, personal: 0.5 },
    injury: { company: 0.4, personal: 0 },
    maternity: { company: 0.8, personal: 0 },
    housing_fund: { company: 12, personal: 12 },
  };
  const planCode = 'DEMO-BJ-2026';
  let plan = await prisma.socialInsurancePlan.findUnique({ where: { code: planCode } });
  if (!plan) {
    plan = await prisma.socialInsurancePlan.create({
      data: {
        code: planCode,
        name: '演示-北京社保公积金',
        city: '北京',
        rates,
        baseMin: 4000,
        baseMax: 20000,
        status: 'active',
        description: '演示方案：养老16/8、医疗8/2、失业0.5/0.5、工伤0.4/0、生育0.8/0、公积金12/12',
      },
    });
  }

  const month = monthKey(beijingBusinessDate());
  // 前 4 名员工参保（基数 = 5000，夹在方案上下限内），其余员工不参保
  let count = 0;
  for (const e of employees.slice(0, 4)) {
    const existing = await prisma.socialInsuranceEnrollment.findUnique({
      where: { employeeId_month: { employeeId: e.id, month } },
    });
    if (existing) continue;
    const amounts: Record<string, { company: number; personal: number }> = {};
    let personalTotal = 0;
    for (const [code, r] of Object.entries(rates)) {
      amounts[code] = {
        company: Math.round(5000 * r.company) / 100,
        personal: Math.round(5000 * r.personal) / 100,
      };
      personalTotal += amounts[code].personal;
    }
    await prisma.socialInsuranceEnrollment.create({
      data: {
        employeeId: e.id,
        planId: plan.id,
        baseAmount: 5000,
        startMonth: month,
        month,
        paymentMethod: 'self',
        status: 'insured',
        amounts,
        remark: `演示参保（个人合计 ${personalTotal} 元/月）`,
      },
    });
    count++;
  }
  return { planId: plan.id, enrolled: count, month };
}

async function seedPerformance(employees: { id: number; name: string }[]) {
  const cycleName = '演示-2026 Q4 绩效考核';
  let cycle = await prisma.performanceCycle.findFirst({ where: { name: cycleName } });
  if (!cycle) {
    cycle = await prisma.performanceCycle.create({
      data: {
        name: cycleName,
        type: 'quarterly',
        startDate: new Date('2026-10-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        selfReviewDeadline: new Date('2026-12-20T00:00:00.000Z'),
        managerReviewDeadline: new Date('2026-12-25T00:00:00.000Z'),
        calibrationDeadline: new Date('2026-12-28T00:00:00.000Z'),
        status: 'active',
      },
    });
  }

  const goalDefs = [
    { title: '客户满意度 ≥ 95%', weight: 40, progress: 92, targetValue: '95%', actualValue: '92%' },
    { title: '工单首响时长 ≤ 30 分钟', weight: 30, progress: 100, targetValue: '30min', actualValue: '26min' },
    { title: '知识库新增文档 12 篇', weight: 20, progress: 75, targetValue: '12 篇', actualValue: '9 篇' },
    { title: '团队培训完成率 100%', weight: 10, progress: 100, targetValue: '100%', actualValue: '100%' },
  ];
  for (const [index, emp] of employees.slice(0, 3).entries()) {
    const existing = await prisma.performanceGoal.count({
      where: { cycleId: cycle.id, employeeId: emp.id },
    });
    if (existing > 0) continue;
    for (const goal of goalDefs) {
      await prisma.performanceGoal.create({
        data: {
          cycleId: cycle.id,
          employeeId: emp.id,
          title: goal.title,
          weight: goal.weight,
          progress: index === 0 ? goal.progress : Math.max(0, goal.progress - index * 8),
          targetValue: goal.targetValue,
          actualValue: goal.actualValue,
          status: 'in_progress',
          dueDate: new Date('2026-12-31T00:00:00.000Z'),
        },
      });
    }
  }

  // 评估：第一条已由主管评分（状态 manager_reviewed），第二条已定级
  const reviewDefs = [
    { employee: employees[0], selfScore: 88, managerScore: 95, status: 'manager_reviewed' as const },
    { employee: employees[1], selfScore: 82, managerScore: 78, status: 'finalized' as const },
  ];
  let count = 0;
  for (const def of reviewDefs) {
    const existing = await prisma.performanceReview.findFirst({
      where: { cycleId: cycle.id, employeeId: def.employee.id },
    });
    if (existing) continue;
    const finalScore = computeFinalScore({
      selfScore: def.selfScore,
      managerScore: def.managerScore,
    });
    await prisma.performanceReview.create({
      data: {
        cycleId: cycle.id,
        employeeId: def.employee.id,
        selfScore: def.selfScore,
        managerScore: def.managerScore,
        finalScore: finalScore ?? undefined,
        rating: mapRating(finalScore) ?? undefined,
        status: def.status,
        selfComment: '本周期聚焦客户满意度与工单时效，目标基本达成。',
        managerComment: '响应及时、协作主动，建议加强知识库沉淀。',
        developmentPlan: '下季度主导一次服务流程优化专项。',
        promotionRecommendation: def.status === 'finalized',
      },
    });
    count++;
  }
  return { cycleId: cycle.id, reviewCount: count };
}

async function main() {
  console.log('[seed-demo] 开始写入考勤/排班/绩效/报销演示数据…');

  const employees = await prisma.employee.findMany({
    where: { status: { in: ['active', 'probation'] } },
    select: { id: true, employeeNo: true, name: true, userId: true, departmentId: true },
    orderBy: { employeeNo: 'asc' },
    take: 6,
  });
  if (employees.length === 0) {
    console.warn('[seed-demo] 未找到在职员工，请先执行主 seed（pnpm --filter @lei/backend db:seed）');
    return;
  }

  const anchor = beijingBusinessDate();
  const weekdays = recentWeekdays(anchor, 12);
  const saturdays = recentSaturdays(anchor, 2);

  const shifts = await seedShifts();
  const groupCount = await seedAttendanceGroups(employees, shifts, employees[0].departmentId);
  const scheduleCount = await seedSchedules(employees, shifts, weekdays, saturdays);
  const punchCount = await seedPunches(employees, weekdays, saturdays).then((rows) => rows.length);
  await seedLocationReviewPending(employees[0], weekdays[weekdays.length - 1]);
  const dailies = await seedDailies(employees, shifts, weekdays, saturdays);
  // 先写请假/加班申请，月报再按已批加班申请汇总加班小时（ADR-0041）
  const leaveCount = await seedLeaveAndOvertime(employees, weekdays);
  const monthlyCount = await seedMonthly(employees, dailies, anchor);
  await seedAttendanceRules();
  const billCount = await seedReimbursements(employees);
  const performance = await seedPerformance(employees);
  const social = await seedSocialInsurance(employees);

  console.log(
    `[seed-demo] 完成：班次 3 / 考勤组 ${groupCount} / 排班 ${scheduleCount} 条 / 打卡 ${punchCount} 条 / 日报 ${dailies.length} 条 / 月报 ${monthlyCount} 条`,
  );
  console.log(
    `[seed-demo] 请假 ${leaveCount} 条 / 报销 ${billCount} 条 / 绩效周期 ${performance.cycleId}（评估 ${performance.reviewCount} 条）`,
  );
  console.log(
    `[seed-demo] 参保方案 ${social.planId}：${social.enrolled} 人参保（${social.month}），其余员工不参保`,
  );
  console.log('[seed-demo] 页面入口：考勤 → 排班/打卡/日报/月报/异常/扣款，绩效 → 目标与评估，财务 → 报销，薪酬 → 参保管理');
}

main()
  .catch((e) => {
    console.error('[seed-demo] 失败:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

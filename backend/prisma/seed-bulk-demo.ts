/**
 * 批量演示数据（考勤 + 工资 + 报销）—— 55 人规模
 *
 * 为什么单独一个脚本，而不是塞进 seed-demo-attendance.ts：
 *   - seed-demo-attendance.ts 复用现有员工（只改考勤），适合「小数据验收」；
 *   - 本脚本会**创建 55 名演示员工**并铺满 考勤/排班/打卡/日报/月报/工资/报销，
 *     数据量级完全不同（55 人 × 12 工作日 ≈ 660 条日报），需要独立的清理语义。
 *
 * 幂等策略（可反复执行）：
 *   - 员工/用户/考勤组/班次：upsert（按 employeeNo / username / code）
 *   - 打卡：先删除 employeeNo 以 DEMO 开头的记录再插入（PunchLog 无业务唯一键）
 *   - 排班/日报/月报：按业务唯一键 upsert
 *   - 工资：按月份 upsert 批次，明细与工资条只清理**本脚本员工**的行
 *   - 报销：按 reimbursementNo upsert
 *
 * 人员画像（每人固定一种，便于逐人核对）：
 *   0 全勤 / 1 普通迟到 / 2 严重迟到 / 3 旷工迟到 / 4 早退
 *   5 缺上班卡 / 6 缺下班卡 / 7 常态加班（含周末加班）/ 8 整月旷工
 *
 * 执行：npx dotenv -e ../.env -- tsx prisma/seed-bulk-demo.ts
 * 可选：第一个参数为人数（默认 55）
 */
import { PrismaClient } from '@prisma/client';
import { buildDaily, buildRestDayDaily } from '../src/attendance/engine/attendance-engine';
import { resolveShiftThresholds } from '../src/attendance/engine/shift-thresholds';
import { resolveLateLevel, resolveMissingPunch } from '../src/attendance/engine/late-level';
import { buildMonthly } from '../src/attendance/engine/monthly-engine';
import { computeFinalScore, mapRating, checkRatingDistribution, RATINGS } from '../src/performance/engine/score';
import { beijingDateTime } from '../src/common/date.util';

const prisma = new PrismaClient();

/** 演示员工工号/账号统一前缀，清理时据此识别 */
const DEMO_PREFIX = 'DEMO';
const EMPLOYEE_COUNT = Number(process.argv[2] ?? 55) || 55;

const DEPARTMENTS = ['客服部', '客服部', '客服部', '市场部', '技术部', '人事财务部'];
const POSITIONS = ['客服专员', '客服主管', '市场专员', '开发工程师', '人事专员'];
const ATTENDANCE_GROUPS = ['林内销售部', '雀巢', '童年时光', 'POP', '林内自营', '剑灵科技'];

type Persona = 'perfect' | 'late' | 'serious' | 'absent_late' | 'early' | 'missing_in' | 'missing_out' | 'overtime' | 'absent_all';

const PERSONAS: Persona[] = [
  'perfect',
  'late',
  'serious',
  'absent_late',
  'early',
  'missing_in',
  'missing_out',
  'overtime',
  'absent_all',
];

const PERSONA_LABEL: Record<Persona, string> = {
  perfect: '全勤',
  late: '普通迟到',
  serious: '严重迟到',
  absent_late: '旷工迟到',
  early: '早退',
  missing_in: '缺上班卡',
  missing_out: '缺下班卡',
  overtime: '常态加班',
  absent_all: '整月旷工',
};

// ===== 日期与格式化工具 =====

/** UTC 业务日 → YYYY-MM-DD（考勤业务日统一以 UTC 午夜存储） */
function key(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

/** 分钟数 → HH:MM */
function hm(totalMinutes: number): string {
  const m = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** 最近 n 个工作日（不含今天，避免「未来打卡」） */
function recentWeekdays(anchor: Date, count: number): Date[] {
  const out: Date[] = [];
  let cursor = addDays(anchor, -1);
  while (out.length < count) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) out.unshift(new Date(cursor));
    cursor = addDays(cursor, -1);
  }
  return out;
}

/** 最近 n 个周六 */
function recentSaturdays(anchor: Date, count: number): Date[] {
  const out: Date[] = [];
  let cursor = addDays(anchor, -1);
  while (out.length < count) {
    if (cursor.getUTCDay() === 6) out.unshift(new Date(cursor));
    cursor = addDays(cursor, -1);
  }
  return out;
}

function monthKey(anchor: Date): string {
  return key(anchor).slice(0, 7);
}

/** 确定性的伪随机：同一个 (a,b) 永远得到同一个值，保证重跑数据一致 */
function rand(a: number, b: number): number {
  return (a * 37 + b * 13 + 7) % 97;
}

/**
 * 基础工资档位：用数组重复次数体现权重 —— 3800 最多（客服基座），
 * 5000/6000 次之，10000 少量（主管/技术）。确定性取样保证幂等。
 */
const SALARY_BANDS: number[] = [
  ...Array.from({ length: 9 }, () => 3800),
  ...Array.from({ length: 5 }, () => 5000),
  ...Array.from({ length: 4 }, () => 6000),
  ...Array.from({ length: 2 }, () => 10000),
];
function salaryBandOf(empIndex: number): number {
  // 步长与池长互质，确保 55 人较均匀地散落到各档位
  return SALARY_BANDS[(empIndex * 11 + 3) % SALARY_BANDS.length];
}

// ===== 1) 班次 / 考勤组 =====

type ShiftDef = {
  id: number;
  name: string;
  startTime: string;
  endTime: string;
  isNextDay: boolean;
  isRest: boolean;
  /** 是否夜班/跨天班 —— 决定夜班补助与夜班打卡剧本 */
  isNight: boolean;
  color: string;
};

/** 完整班次表：三班倒 + 弹性 + 夜班双时段 + 休息班，覆盖钉钉式常见排班 */
const SHIFT_DEFS = [
  { name: '演示-标准班', startTime: '09:00', endTime: '18:00', isNextDay: false, isRest: false, isNight: false, color: '#3B82F6' },
  { name: '演示-早班',   startTime: '08:00', endTime: '17:00', isNextDay: false, isRest: false, isNight: false, color: '#10B981' },
  { name: '演示-中班',   startTime: '14:00', endTime: '22:00', isNextDay: false, isRest: false, isNight: false, color: '#F59E0B' },
  { name: '演示-晚班',   startTime: '18:00', endTime: '02:00', isNextDay: true,  isRest: false, isNight: true,  color: '#8B5CF6' },
  { name: '演示-夜班',   startTime: '22:00', endTime: '06:00', isNextDay: true,  isRest: false, isNight: true,  color: '#6366F1' },
  { name: '演示-夜班B',  startTime: '23:00', endTime: '07:00', isNextDay: true,  isRest: false, isNight: true,  color: '#EC4899' },
  { name: '演示-弹性班', startTime: '10:00', endTime: '19:00', isNextDay: false, isRest: false, isNight: false, color: '#14B8A6' },
  { name: '演示-休息',   startTime: '00:00', endTime: '00:00', isNextDay: false, isRest: true,  isNight: false, color: '#9CA3AF' },
];

async function ensureShifts() {
  const result: Record<string, ShiftDef> = {};
  for (const def of SHIFT_DEFS) {
    const existing = await prisma.shift.findFirst({ where: { name: def.name } });
    const row = existing ?? (await prisma.shift.create({
      data: {
        name: def.name,
        startTime: def.startTime,
        endTime: def.endTime,
        isNextDay: def.isNextDay,
        isRest: def.isRest,
        color: def.color,
        restDuration: 60,
        description: '批量演示数据：三班倒/弹性/夜班/休息班次',
      } as any,
    }));
    result[def.name] = {
      id: row.id,
      name: row.name,
      startTime: row.startTime,
      endTime: row.endTime,
      isNextDay: row.isNextDay,
      isRest: row.isRest,
      isNight: def.isNight,
      color: def.color,
    };
  }
  // 轮换池：所有非休息班次（让演示员工覆盖全部班次），休息班仅作配置存在
  const rotation = SHIFT_DEFS.filter((d) => !d.isRest).map((d) => result[d.name]);
  return {
    rotation,
    standard: result['演示-标准班'],
    early: result['演示-早班'],
    night: result['演示-夜班'],
    rest: result['演示-休息'],
    all: SHIFT_DEFS.map((d) => result[d.name]),
  };
}

async function ensureGroups(shiftId: number, departmentId: number) {
  const ids: number[] = [];
  for (const [index, name] of ATTENDANCE_GROUPS.entries()) {
    const code = `demo-bulk-${index + 1}`;
    const row = await prisma.attendanceGroup.upsert({
      where: { code },
      update: { name, shiftId, departmentId },
      create: {
        code,
        name,
        departmentId,
        shiftId,
        description: '批量演示数据：考勤组（与公司真实钉钉报表的考勤组同名）',
      },
    });
    ids.push(row.id);
  }
  return ids;
}

// ===== 2) 员工 + 账号 =====

async function ensureEmployees(count: number) {
  // 复用现有账号口令哈希：演示账号不需要独立口令，避免在脚本里引入 bcrypt 依赖
  const sample = await prisma.user.findFirst({ select: { passwordHash: true } });
  if (!sample) throw new Error('库中没有用户，请先执行基础种子（prisma/seed.ts）');
  const passwordHash = sample.passwordHash;

  const staffRole = await prisma.role.findFirst({ where: { code: 'staff' } });
  if (!staffRole) throw new Error('缺少 staff 角色，请先执行基础种子');

  const departments = await prisma.department.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
  const deptIdByName = new Map(departments.map((d) => [d.name, d.id]));
  const positions = await prisma.position.findMany({ select: { id: true, name: true } });
  const posIdByName = new Map(positions.map((p) => [p.name, p.id]));

  const rows: { id: number; employeeNo: string; name: string; departmentId: number; salary: number }[] = [];
  const anchor = new Date();

  for (let i = 0; i < count; i++) {
    const seq = String(i + 1).padStart(3, '0');
    const employeeNo = `${DEMO_PREFIX}${seq}`;
    const username = `demo${seq}`;
    const deptName = DEPARTMENTS[i % DEPARTMENTS.length];
    const departmentId = deptIdByName.get(deptName) ?? departments[0].id;
    const posName = POSITIONS[i % POSITIONS.length];
    // 基础月薪按档位加权随机（确定性取样，保证重跑一致）。
    // 3800 占比最高（薪酬基座），5000/6000 次之，10000 少量（主管/技术岗）。
    const salary = salaryBandOf(i);
    const name = DEMO_NAMES[i % DEMO_NAMES.length] + seq;

    const user = await prisma.user.upsert({
      where: { username },
      update: { realName: name, departmentId, status: 'active' },
      create: {
        username,
        passwordHash,
        realName: name,
        departmentId,
        status: 'active',
      },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: staffRole.id } },
      update: {},
      create: { userId: user.id, roleId: staffRole.id },
    });

    const employee = await prisma.employee.upsert({
      where: { employeeNo },
      update: {
        userId: user.id,
        name,
        departmentId,
        positionId: posIdByName.get(posName) ?? null,
        salary,
        status: 'active',
      },
      create: {
        employeeNo,
        userId: user.id,
        name,
        departmentId,
        positionId: posIdByName.get(posName) ?? null,
        // 部分人设为试用期：验证「试用期同样参与考勤」的展示
        status: i % 17 === 16 ? 'probation' : 'active',
        hireDate: new Date(Date.UTC(anchor.getUTCFullYear() - 1, i % 12, ((i * 7) % 27) + 1)),
        salary,
        phone: `139${String(10000000 + i * 37).slice(0, 8)}`,
        education: i % 3 === 0 ? '本科' : '大专',
        remark: `批量演示员工（画像：${PERSONA_LABEL[PERSONAS[i % PERSONAS.length]]}）`,
      },
    });

    rows.push({ id: employee.id, employeeNo, name, departmentId, salary });
  }
  return rows;
}

/** 演示姓名池：姓 + 名，序号后缀保证唯一可读 */
const DEMO_NAMES = [
  '王', '李', '张', '刘', '陈', '杨', '赵', '黄', '周', '吴',
  '徐', '孙', '马', '朱', '胡', '郭', '何', '高', '林', '罗',
];

// ===== 3) 打卡剧本 =====

interface PunchPlan {
  inMinute: number | null;
  outMinute: number | null;
}

/**
 * 按画像生成某天的打卡计划（相对班次起止分钟）。
 * 迟到分钟数刻意落在分级阈值两侧（普通 <30 / 严重 30~59 / 旷工 ≥60），
 * 这样月报的 lateCount / seriousLateCount / absentLateCount 三列都有非零值。
 * start/end 为班次当日分钟数（跨天班 end 是次日时刻，如夜班 06:00=360）。
 */
function planOf(persona: Persona, dayIndex: number, empIndex: number, start: number, end: number): PunchPlan {
  const r = rand(empIndex, dayIndex);
  switch (persona) {
    case 'perfect':
      return { inMinute: start - 5 - (r % 10), outMinute: end + (r % 8) };
    case 'late':
      return { inMinute: start + 3 + (r % 24), outMinute: end + (r % 6) };
    case 'serious':
      return { inMinute: start + 31 + (r % 27), outMinute: end + (r % 10) };
    case 'absent_late':
      return { inMinute: start + 62 + (r % 50), outMinute: end + (r % 10) };
    case 'early':
      return { inMinute: start - (r % 8), outMinute: end - (20 + (r % 40)) };
    case 'missing_in':
      // 只打下班卡：唯一一张卡在中点之后 → 缺上班卡
      return { inMinute: null, outMinute: end + (r % 12) };
    case 'missing_out':
      return { inMinute: start - (r % 10), outMinute: null };
    case 'overtime':
      return { inMinute: start - 6 - (r % 8), outMinute: end + 130 + (r % 110) };
    case 'absent_all':
      return { inMinute: null, outMinute: null };
  }
}

function toMinuteOfDay(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return (Number(h) || 0) * 60 + (Number(m) || 0);
}

// ===== 主流程 =====

async function main() {
  // 锚点归一到 UTC 午夜：workDate/startDate 等是 @db.Date（库里存 00:00:00），
  // 若锚点带当前时分秒毫秒，第二次运行时 upsert 的 where 匹配不到已有行，
  // 会误走 create 撞 (employeeId, workDate) 唯一键。归一后脚本才真正幂等。
  const now = new Date();
  const anchor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (Number.isNaN(anchor.getTime())) throw new Error('锚点日期异常');
  const weekdays = recentWeekdays(anchor, 12);
  const saturdays = recentSaturdays(anchor, 2);
  const month = monthKey(anchor);

  const shifts = await ensureShifts();
  const departments = await prisma.department.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
  const deptId = departments.find((d) => d.name === '客服部')?.id ?? departments[0].id;
  const groupIds = await ensureGroups(shifts.standard.id, deptId);

  const employees = await ensureEmployees(EMPLOYEE_COUNT);
  const employeeIds = employees.map((e) => e.id);

  // 打卡为纯 create 且 (employeeNo, punchTime, deviceNo) 唯一，重跑前先清掉本脚本
  // 上次写入的 DEMO 打卡（对应文件头「打卡先删后插」的幂等承诺）。
  const demoNos = employees.map((e) => e.employeeNo);
  const clearedPunches = await prisma.punchLog.deleteMany({
    where: { employeeNo: { in: demoNos } },
  });
  if (clearedPunches.count) console.log(`[seed-bulk] 清理旧打卡 ${clearedPunches.count} 条`);

  // 挂考勤组 + 设置打卡策略（个别居家/外勤，验证免围栏校验分支）
  for (const [i, emp] of employees.entries()) {
    await prisma.employee.update({
      where: { id: emp.id },
      data: {
        attendanceGroupId: groupIds[i % groupIds.length],
        punchPolicy: i % 23 === 22 ? 'any' : i % 19 === 18 ? 'home' : 'office',
      },
    });
  }

  const thresholds = resolveShiftThresholds({ useGlobalThreshold: true }, {});
  const lateToAbsentSetting = await prisma.systemSetting.findUnique({
    where: { key: 'attendance.late_to_absent_count' },
  });
  const lateToAbsentCount = Math.max(0, Number(lateToAbsentSetting?.value ?? 0) || 0);

  let scheduleCount = 0;
  let punchCount = 0;
  let dailyCount = 0;
  let monthlyCount = 0;
  let leaveCount = 0;
  let overtimeCount = 0;
  /** 员工当月夜班（跨天班）排班天数，用于夜班补助 = 班次数 × 200 */
  const nightDaysByEmp = new Map<number, number>();
  /** 员工当月实际班次类型名，用于工资条展示 */
  const shiftNameByEmp = new Map<number, string>();

  for (const [i, emp] of employees.entries()) {
    const persona = PERSONAS[i % PERSONAS.length];
    // 轮转全部班次：55 人覆盖标准/早/中/晚/夜/夜B/弹性 7 个班次，每班约 8 人。
    // 其中晚班/夜班/夜B 为跨天夜班（isNight），验证跨天归位、缺卡方向与夜班补助。
    const shift = shifts.rotation[i % shifts.rotation.length];
    const isNight = shift.isNight;
    const shiftStartMin = toMinuteOfDay(shift.startTime);
    const shiftEndMin = toMinuteOfDay(shift.endTime);
    shiftNameByEmp.set(emp.id, shift.name);
    nightDaysByEmp.set(emp.id, 0);

    // 请假覆盖：第 0 类事假（无薪）、第 3 类年假（有薪）、第 2 类调休（抵扣加班额度）
    const leaveDayIndex = i % 7 === 0 ? 5 : i % 7 === 3 ? 6 : i % 11 === 2 ? 7 : -1;

    const dailyInputs: any[] = [];
    /** 已批加班申请按日类型汇总（ADR-0041：月报加班以申请为准） */
    const overtimeHoursByDayType = { weekday: 0, weekend: 0, holiday: 0 };

    for (const [dayIndex, day] of weekdays.entries()) {
      // 排班：整月工作日排班（含「整月旷工」画像的人，排了班但一场空 → 记旷工）
      const schedule = await prisma.schedule.upsert({
        where: { employeeId_workDate: { employeeId: emp.id, workDate: day } },
        update: { shiftId: shift.id },
        create: { employeeId: emp.id, shiftId: shift.id, workDate: day },
      });
      scheduleCount++;
      if (isNight) nightDaysByEmp.set(emp.id, (nightDaysByEmp.get(emp.id) ?? 0) + 1);

      // 请假当天不打卡，日报置 leave（与线上「请假审批通过后重算」一致）
      if (dayIndex === leaveDayIndex) {
        const vac = await prisma.vacationType.findFirst({
          where: { code: i % 7 === 0 ? 'personal' : i % 7 === 3 ? 'annual' : 'comp_time' },
        });
        if (vac) {
          const exists = await prisma.leaveRecord.findFirst({
            where: { employeeId: emp.id, vacationTypeId: vac.id, startDate: day },
          });
          if (!exists) {
            await prisma.leaveRecord.create({
              data: {
                employeeId: emp.id,
                vacationTypeId: vac.id,
                startDate: day,
                endDate: day,
                days: vac.code === 'comp_time' ? 0.5 : 1,
                reason: `批量演示：${vac.name}`,
                status: 'approved',
                approvedAt: beijingDateTime(day, '08:30'),
              },
            });
          }
          leaveCount++;
          dailyInputs.push({
            employeeId: emp.id,
            workDate: day,
            shiftId: shift.id,
            scheduleId: schedule.id,
            punchCount: 0,
            firstPunch: null,
            lastPunch: null,
            lateMinutes: 0,
            earlyMinutes: 0,
            absentMinutes: 0,
            overtimeMinutes: 0,
            overtimeWeekdayMinutes: 0,
            overtimeWeekendMinutes: 0,
            overtimeHolidayMinutes: 0,
            leaveDays: vac.code === 'comp_time' ? 0.5 : 1,
            unpaidLeaveDays: vac.isPaid ? 0 : vac.code === 'comp_time' ? 0.5 : 1,
            lateLevel: 'normal',
            missingIn: false,
            missingOut: false,
            workMinutes: 0,
            status: 'leave',
          });
          continue;
        }
      }

      // 所有班次（含夜班）都套用画像剧本，打卡时间相对班次起止计算。
      const plan = planOf(persona, dayIndex, i, shiftStartMin, shiftEndMin);

      const punchTimes: { time: string; punchType: string; addDays: number }[] = [];
      if (plan.inMinute !== null) {
        punchTimes.push({ time: hm(plan.inMinute), punchType: 'in', addDays: 0 });
      }
      if (plan.outMinute !== null) {
        // 夜班下班卡落在次日
        punchTimes.push({
          time: hm(plan.outMinute),
          punchType: 'out',
          addDays: isNight && plan.outMinute < 12 * 60 ? 1 : 0,
        });
      }
      for (const p of punchTimes) {
        await prisma.punchLog.create({
          data: {
            employeeNo: emp.employeeNo,
            deviceNo: `${DEMO_PREFIX}-WEB`,
            punchTime: beijingDateTime(day, p.time, p.addDays),
            punchType: p.punchType,
            source: 'api',
            status: 'matched',
            locationStatus: 'normal',
            locationReviewStatus: null,
          },
        });
        punchCount++;
      }

      const result = buildDaily(
        punchTimes.map((p) => ({ time: p.time })),
        {
          start: shift.startTime,
          end: shift.endTime,
          isNextDay: shift.isNextDay,
          restDuration: 60,
        },
        thresholds,
      );

      const lateLevel = result.lateMinutes > 0 ? resolveLateLevel(result.lateMinutes) ?? 'normal' : 'normal';
      const shiftStartMinute = toMinuteOfDay(shift.startTime);
      const rawEndMinute = toMinuteOfDay(shift.endTime);
      const shiftEndMinute =
        shift.isNextDay && rawEndMinute < shiftStartMinute ? rawEndMinute + 1440 : rawEndMinute;
      const align = (time: string | null) => {
        if (!time) return null;
        const minute = toMinuteOfDay(time);
        return shift.isNextDay && minute < shiftStartMinute ? minute + 1440 : minute;
      };
      const missing = resolveMissingPunch({
        punchCount: result.punchCount,
        firstMinute: align(result.firstPunch),
        lastMinute: align(result.lastPunch),
        shiftStartMinute,
        shiftEndMinute,
      });

      // 加班时长以已批加班申请为准（ADR-0041）：演示数据仍按画像生成申请单，
      // 日报上的加班字段统一写 0。
      const actualOvertimeMinutes =
        plan.outMinute !== null && plan.outMinute > shiftEndMin ? plan.outMinute - shiftEndMin : 0;
      const overtimeApproved = persona === 'overtime' && actualOvertimeMinutes > 0;
      if (overtimeApproved) {
        const exists = await prisma.overtimeRecord.findFirst({
          where: { employeeId: emp.id, overtimeDate: day },
        });
        if (!exists) {
          await prisma.overtimeRecord.create({
            data: {
              employeeId: emp.id,
              overtimeDate: day,
              startTime: beijingDateTime(day, shift.endTime),
              endTime: beijingDateTime(day, shift.endTime, shift.isNextDay ? 1 : 0),
              hours: Math.round((actualOvertimeMinutes / 60) * 100) / 100,
              // 交替两种补偿方式，让月报两个分桶都有数据
              compensation: i % 2 === 0 ? 'comp_time' : 'overtime_pay',
              reason: '批量演示：项目上线值守',
              status: 'approved',
              approvedAt: beijingDateTime(day, '18:00'),
            },
          });
        }
        overtimeHoursByDayType.weekday = Math.round(
          (overtimeHoursByDayType.weekday + actualOvertimeMinutes / 60) * 100,
        ) / 100;
        overtimeCount++;
      }

      dailyInputs.push({
        employeeId: emp.id,
        workDate: day,
        shiftId: shift.id,
        scheduleId: schedule.id,
        punchCount: result.punchCount,
        firstPunch: result.firstPunch ? beijingDateTime(day, result.firstPunch) : null,
        lastPunch: result.lastPunch
          ? beijingDateTime(day, result.lastPunch, shift.isNextDay ? 1 : 0)
          : null,
        lateMinutes: result.lateMinutes,
        earlyMinutes: result.earlyMinutes,
        absentMinutes: 0,
        overtimeMinutes: 0,
        overtimeWeekdayMinutes: 0,
        overtimeWeekendMinutes: 0,
        overtimeHolidayMinutes: 0,
        leaveDays: 0,
        unpaidLeaveDays: 0,
        lateLevel,
        missingIn: missing.missingIn,
        missingOut: missing.missingOut,
        workMinutes: result.status === 'absent' ? 0 : result.workMinutes,
        status: result.status,
      });
    }

    // 周六加班：只有「常态加班」画像的人周末来
    if (persona === 'overtime') {
      for (const [sIndex, sat] of saturdays.entries()) {
        const schedule = await prisma.schedule.upsert({
          where: { employeeId_workDate: { employeeId: emp.id, workDate: sat } },
          update: { shiftId: shifts.standard.id },
          create: { employeeId: emp.id, shiftId: shifts.standard.id, workDate: sat },
        });
        scheduleCount++;
        const times = ['10:00', '15:30'];
        for (const [tIndex, t] of times.entries()) {
          await prisma.punchLog.create({
            data: {
              employeeNo: emp.employeeNo,
              deviceNo: `${DEMO_PREFIX}-WEB`,
              punchTime: beijingDateTime(sat, t),
              punchType: tIndex === 0 ? 'in' : 'out',
              source: 'api',
              status: 'matched',
              locationStatus: 'normal',
            },
          });
          punchCount++;
        }
        const rest = buildRestDayDaily(times.map((t) => ({ time: t })));
        const hours = 5.5; // 10:00 ~ 15:30
        const exists = await prisma.overtimeRecord.findFirst({
          where: { employeeId: emp.id, overtimeDate: sat },
        });
        if (!exists) {
          await prisma.overtimeRecord.create({
            data: {
              employeeId: emp.id,
              overtimeDate: sat,
              startTime: beijingDateTime(sat, '10:00'),
              endTime: beijingDateTime(sat, '15:30'),
              hours,
              compensation: 'overtime_pay',
              reason: '批量演示：周末值班',
              status: 'approved',
              approvedAt: beijingDateTime(sat, '09:00'),
            },
          });
        }
        overtimeHoursByDayType.weekend = Math.round(
          (overtimeHoursByDayType.weekend + hours) * 100,
        ) / 100;
        overtimeCount++;
        dailyInputs.push({
          employeeId: emp.id,
          workDate: sat,
          shiftId: shifts.standard.id,
          scheduleId: schedule.id,
          punchCount: rest.punchCount,
          firstPunch: beijingDateTime(sat, '10:00'),
          lastPunch: beijingDateTime(sat, '15:30'),
          lateMinutes: 0,
          earlyMinutes: 0,
          absentMinutes: 0,
          overtimeMinutes: 0,
          overtimeWeekdayMinutes: 0,
          overtimeWeekendMinutes: 0,
          overtimeHolidayMinutes: 0,
          leaveDays: 0,
          unpaidLeaveDays: 0,
          lateLevel: 'normal',
          missingIn: false,
          missingOut: false,
          workMinutes: 0,
          status: 'normal',
        });
        void sIndex;
      }
    }

    // 日报落库
    for (const row of dailyInputs) {
      const { employeeId, workDate, ...rest } = row;
      await prisma.attendanceDaily.upsert({
        where: { employeeId_workDate: { employeeId, workDate } },
        update: rest,
        create: row,
      });
      dailyCount++;
    }

    // 月报：用同一份引擎聚合，避免演示数据与重算口径分叉
    const result = buildMonthly(
      dailyInputs.map((row) => ({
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
      { lateToAbsentCount, overtimeHours: overtimeHoursByDayType },
    );

    await prisma.attendanceMonthly.upsert({
      where: { employeeId_month: { employeeId: emp.id, month } },
      update: { ...monthlyMetrics(result), status: 'draft' },
      create: { employeeId: emp.id, month, ...monthlyMetrics(result), status: 'draft' },
    });
    monthlyCount++;
    void persona;
  }

  // ===== 工资 =====
  const payroll = await seedPayroll(employees, month, anchor, nightDaysByEmp, shiftNameByEmp);
  // 五险参保方案 + 参保员工（个人扣款已并入工资条，这里落申报明细与分险种金额）
  const social = await seedSocialInsurance(employees, month, anchor);
  // ===== 报销 =====
  const reimburse = await seedReimbursements(employees, anchor);
  // ===== 绩效（G7：周期内已定级样本 + 等级强制分布） =====
  const perf = await seedPerformance(employees, anchor);

  console.log(
    `[seed-bulk] 完成：员工 ${employees.length} 人 / 排班 ${scheduleCount} 条 / 打卡 ${punchCount} 条 / ` +
      `日报 ${dailyCount} 条 / 月报 ${monthlyCount} 条 / 请假 ${leaveCount} 条 / 加班 ${overtimeCount} 条`,
  );
  console.log(
    `[seed-bulk] 工资：批次 ${payroll.runs} 个 / 明细 ${payroll.details} 条 / 工资条 ${payroll.payslips} 张` +
      `（全勤奖200 / 夜班补助200每班 / 五险个人扣款）`,
  );
  console.log(`[seed-bulk] 社保：方案 ${social.plans} 个 / 参保记录 ${social.enrollments} 条（含在保/待投保/待停保）`);
  // 「新增」而不是「总数」：脚本按 reimbursementNo 幂等，重跑时已有的单会被跳过并跳过计数，
  // 写「总数」会让人误以为数据没生成（已踩过一次）
  console.log(`[seed-bulk] 报销：本次新增 ${reimburse.count} 单（已存在的按单号跳过；含草稿/待审/已批/驳回/已付）`);
  console.log(
    `[seed-bulk] 绩效：周期 ${perf.cycleId} / 目标 ${perf.goals} 条 / 评估 ${perf.reviews} 条` +
      `（分布 ${perf.distribution}，校验 ${perf.distributionOk ? '通过' : '未通过'}）`,
  );
  console.log(`[seed-bulk] 月份 ${month}；演示员工工号前缀 ${DEMO_PREFIX}，账号 demo001 起`);
  void employeeIds;
}

function monthlyMetrics(result: ReturnType<typeof buildMonthly>) {
  return {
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
}

// ===== 4) 工资 =====

/** 绩效等级 → 奖金系数（演示口径；代码层暂无此规则，见 seedPerformance 注释） */
const PERF_BONUS_COEFF: Record<string, number> = { S: 1.5, A: 1.2, B: 1.0, C: 0.7, D: 0.4 };

async function seedPayroll(
  employees: { id: number; employeeNo: string; name: string; salary: number }[],
  month: string,
  anchor: Date,
  nightDaysByEmp: Map<number, number>,
  shiftNameByEmp: Map<number, string>,
) {
  const run = await prisma.payrollRun.upsert({
    where: { month },
    update: { remark: '批量演示数据（55 人，含全勤奖200/夜班补助200/五险）' },
    create: { month, status: 'published', remark: '批量演示数据（55 人，含全勤奖200/夜班补助200/五险）' },
  });

  const employeeIds = employees.map((e) => e.id);
  // 只清理本脚本员工的行，避免误删真实工资数据
  await prisma.payrollDetail.deleteMany({ where: { runId: run.id, employeeId: { in: employeeIds } } });
  // 签字挂在工资条上，先删签字再删工资条（避免外键残留）
  const demoPayslips = await prisma.payslip.findMany({ where: { runId: run.id, employeeId: { in: employeeIds } }, select: { id: true } });
  await prisma.payslipSignature.deleteMany({ where: { payslipId: { in: demoPayslips.map((p) => p.id) } } });
  await prisma.payslip.deleteMany({ where: { runId: run.id, employeeId: { in: employeeIds } } });

  const monthlies = await prisma.attendanceMonthly.findMany({
    where: { month, employeeId: { in: employeeIds } },
  });
  const monthlyByEmp = new Map(monthlies.map((m) => [m.employeeId, m]));

  let totalAmount = 0;
  let detailCount = 0;

  // 绩效等级（评估在 seedPerformance 生成，此处若已存在则取来算奖金系数）
  const perfReviews = await prisma.performanceReview.findMany({
    where: { cycle: { name: '演示-批量绩效周期' } },
    select: { employeeId: true, rating: true },
  });
  const ratingByEmp = new Map(perfReviews.map((r) => [r.employeeId, r.rating]));

  for (const [empIndex, emp] of employees.entries()) {
    const monthly = monthlyByEmp.get(emp.id);
    const base = emp.salary;
    const shouldDays = Number(monthly?.shouldWorkDays ?? 0);
    const workDays = Number(monthly?.workDays ?? 0);
    // 餐补按实际出勤比例发（与「出勤天数决定餐补」的业务规则一致）
    const meal = shouldDays > 0 ? Math.round((300 * workDays) / shouldDays) : 0;
    // 全勤奖 200：无薪假/迟到/缺勤任一即不发（有薪假不影响，与算薪引擎一致）
    const noUnpaidLeave = Number(monthly?.unpaidLeaveMinutes ?? 0) === 0;
    const fullAttendance =
      shouldDays > 0 && workDays === shouldDays && Number(monthly?.lateCount ?? 0) === 0 && noUnpaidLeave;
    const bonusFull = fullAttendance ? 200 : 0;
    // 夜班补助 200/班：按当月跨天夜班排班天数（钉钉「夜班班次数 × 单班标准」口径）
    const nightDays = nightDaysByEmp.get(emp.id) ?? 0;
    const nightAllowance = nightDays * 200;
    // 绩效奖金 = 基准 800 × 出勤率 × 等级系数（系数演示口径，见 PERF_BONUS_COEFF）
    const rating = ratingByEmp.get(emp.id);
    const coeff = rating ? (PERF_BONUS_COEFF[rating] ?? 1) : 1;
    const performance = Math.round((800 * Number(monthly?.attendanceRate ?? 0) * coeff) / 100);
    // 迟到/缺勤扣款：迟到每分钟 2 元，旷工每天按日工资扣
    const dayWage = base / 21.75;
    const lateDeduction = Math.round(Number(monthly?.totalLateMinutes ?? 0) * 2);
    const absentDeduction = Math.round(Number(monthly?.absentDays ?? 0) * dayWage);
    // 加班费：转加班费部分按 1.5/2 倍，仅作演示口径
    const overtimeHours = Number(monthly?.overtimePayWeekdayHours ?? 0) + Number(monthly?.overtimePayWeekendHours ?? 0);
    const overtimePay = Math.round((base / 21.75 / 8) * 1.5 * overtimeHours);
    // 五险个人扣款：养老8% + 医疗2% + 失业0.5%（工伤、生育个人不缴，钉钉口径）
    // 缴费基数 clamp 到演示城市下限 4000（与参保方案 baseMin 一致）
    const socialBase = Math.max(4000, Math.round(base));
    const pension = Math.round(socialBase * 0.08);
    const medical = Math.round(socialBase * 0.02);
    const unemployment = Math.round(socialBase * 0.005);
    const socialPersonal = pension + medical + unemployment;

    const items = [
      { itemCode: 'base', itemName: '基础工资', amount: base },
      { itemCode: 'meal', itemName: '餐补', amount: meal },
      { itemCode: 'bonus_full', itemName: '全勤奖', amount: bonusFull },
      { itemCode: 'night_allowance', itemName: '夜班补助', amount: nightAllowance },
      { itemCode: 'performance', itemName: '绩效奖金', amount: performance },
      { itemCode: 'overtime_pay', itemName: '加班费', amount: overtimePay },
      { itemCode: 'deduct_late', itemName: '迟到扣款', amount: -lateDeduction },
      { itemCode: 'deduct_absent', itemName: '缺勤扣款', amount: -absentDeduction },
      { itemCode: 'social_pension', itemName: '养老保险(个人)', amount: -pension },
      { itemCode: 'social_medical', itemName: '医疗保险(个人)', amount: -medical },
      { itemCode: 'social_unemployment', itemName: '失业保险(个人)', amount: -unemployment },
    ].filter((item) => item.amount !== 0);

    const total = items.reduce((sum, item) => sum + item.amount, 0);
    totalAmount += total;

    for (const item of items) {
      await prisma.payrollDetail.create({
        data: {
          runId: run.id,
          employeeId: emp.id,
          itemCode: item.itemCode,
          itemName: item.itemName,
          amount: item.amount,
          sourceRef: item.itemCode.startsWith('deduct') || item.itemCode.startsWith('social') ? month : null,
        },
      });
      detailCount++;
    }

    const viewed = emp.id % 5 === 0;
    const slip = await prisma.payslip.create({
      data: {
        runId: run.id,
        employeeId: emp.id,
        month,
        totalAmount: total,
        status: viewed ? 'viewed' : 'unviewed',
        viewedAt: viewed ? beijingDateTime(anchor, '10:00') : null,
        itemsJson: JSON.stringify({ items, meta: { shift: shiftNameByEmp.get(emp.id), nightDays, socialBase, rating: rating ?? null } }),
      },
    });
    // 工资条签字：3 种形态轮转 —— 手写签名（专业版）/ 点击确认（基础版）/ 待签
    const signMode = empIndex % 3;
    if (signMode !== 2) {
      const handwriting = signMode === 0;
      await prisma.payslipSignature.create({
        data: {
          payslipId: slip.id,
          employeeId: emp.id,
          method: handwriting ? 'handwriting' : 'click',
          status: 'signed',
          signatureImage: handwriting ? `/demo/signatures/${emp.employeeNo}.png` : null,
          signedAt: beijingDateTime(anchor, handwriting ? '10:30' : '10:15'),
          clientIp: `10.0.${1 + (empIndex % 5)}.${20 + empIndex}`,
          remark: handwriting ? '批量演示：手写签名确认（专业版）' : '批量演示：点击确认（基础版）',
        },
      });
    } else {
      await prisma.payslipSignature.create({
        data: {
          payslipId: slip.id,
          employeeId: emp.id,
          method: 'click',
          status: 'pending',
          remark: '批量演示：待员工确认',
        },
      });
    }
  }

  await prisma.payrollRun.update({
    where: { month },
    data: {
      totalEmployees: employees.length,
      totalAmount,
      status: 'published',
      publishedAt: beijingDateTime(anchor, '09:00'),
    },
  });

  return { runs: 1, details: detailCount, payslips: employees.length };
}

// ===== 4b) 社保公积金（参保方案 + 参保员工） =====

/** 参保方案定义：比例单位%，个人侧工伤/生育恒 0（钉钉口径） */
const INSURANCE_PLAN_DEFS = [
  {
    code: 'demo-si-hangzhou', name: '演示-杭州社保公积金方案', city: '杭州',
    baseMin: 4000, baseMax: 30000,
    rates: {
      pension:     { company: 14, personal: 8 },
      medical:     { company: 9.5, personal: 2 },
      unemployment:{ company: 0.5, personal: 0.5 },
      injury:      { company: 0.2, personal: 0 },
      maternity:   { company: 0.8, personal: 0 },
      housing_fund:{ company: 12, personal: 12 },
    },
  },
  {
    code: 'demo-si-shanghai', name: '演示-上海社保公积金方案', city: '上海',
    baseMin: 5000, baseMax: 32000,
    rates: {
      pension:     { company: 16, personal: 8 },
      medical:     { company: 10, personal: 2 },
      unemployment:{ company: 0.5, personal: 0.5 },
      injury:      { company: 0.16, personal: 0 },
      maternity:   { company: 1, personal: 0 },
      housing_fund:{ company: 7, personal: 7 },
    },
  },
  {
    code: 'demo-si-beijing', name: '演示-北京社保公积金方案', city: '北京',
    baseMin: 6000, baseMax: 35000,
    rates: {
      pension:     { company: 16, personal: 8 },
      medical:     { company: 9, personal: 2 },
      unemployment:{ company: 0.5, personal: 0.5 },
      injury:      { company: 0.4, personal: 0 },
      maternity:   { company: 0.8, personal: 0 },
      housing_fund:{ company: 12, personal: 12 },
    },
  },
];

async function seedSocialInsurance(
  employees: { id: number; employeeNo: string; name: string; salary: number }[],
  month: string,
  anchor: Date,
) {
  const plans: { id: number; code: string; baseMin: number; baseMax: number; rates: any }[] = [];
  for (const def of INSURANCE_PLAN_DEFS) {
    const row = await prisma.socialInsurancePlan.upsert({
      where: { code: def.code },
      update: { name: def.name, city: def.city, rates: def.rates as any, baseMin: def.baseMin, baseMax: def.baseMax, status: 'active' },
      create: {
        code: def.code, name: def.name, city: def.city,
        rates: def.rates as any, baseMin: def.baseMin, baseMax: def.baseMax,
        status: 'active', description: '批量演示数据：按城市参保方案（含五险+公积金）',
      },
    });
    plans.push({ id: row.id, code: def.code, baseMin: def.baseMin, baseMax: def.baseMax, rates: def.rates });
  }

  let enrollCount = 0;
  const startMonth = month;
  for (const [i, emp] of employees.entries()) {
    const plan = plans[i % plans.length];
    // 缴费基数 clamp 到方案上下限
    const base = Math.min(plan.baseMax, Math.max(plan.baseMin, Math.round(emp.salary)));
    const amounts: Record<string, { company: number; personal: number }> = {};
    for (const [key, rate] of Object.entries(plan.rates) as [string, { company: number; personal: number }][]) {
      amounts[key] = {
        company: Math.round((base * rate.company) / 100),
        personal: Math.round((base * rate.personal) / 100),
      };
    }
    // 状态：绝大多数在保，个别待投保/待停保，覆盖申报待办场景
    const status = i % 17 === 16 ? 'stopping' : i % 23 === 22 ? 'pending' : 'insured';
    const existing = await prisma.socialInsuranceEnrollment.findUnique({
      where: { employeeId_month: { employeeId: emp.id, month } },
    });
    const data = {
      planId: plan.id,
      baseAmount: base,
      startMonth,
      paymentMethod: i % 4 === 3 ? 'agency' : 'self',
      status,
      amounts: amounts as any,
      month,
      remark: `批量演示：${plan.code} 参保申报`,
    };
    if (existing) {
      await prisma.socialInsuranceEnrollment.update({ where: { id: existing.id }, data });
    } else {
      await prisma.socialInsuranceEnrollment.create({ data: { employeeId: emp.id, ...data } });
    }
    enrollCount++;
  }

  return { plans: plans.length, enrollments: enrollCount };
}

// ===== 5) 报销 =====

async function seedReimbursements(
  employees: { id: number; employeeNo: string; name: string; departmentId: number }[],
  anchor: Date,
) {
  const types = await prisma.reimbursementType.findMany({ where: { status: 'active' } });
  if (!types.length) return { count: 0 };
  const typeByCode = new Map(types.map((t) => [t.code, t]));

  const templates = [
    { code: 'traffic', title: '客户回访交通费', itemName: '市内打车', amount: 68.5 },
    { code: 'office', title: '工位耗材采购', itemName: '键鼠套装', amount: 129 },
    { code: 'travel', title: '异地项目出差', itemName: '高铁往返', amount: 486 },
    { code: 'welfare', title: '团队月度聚餐', itemName: '餐饮', amount: 320 },
  ];
  const statuses = ['draft', 'pending', 'approved', 'rejected'] as const;

  let count = 0;
  for (const [i, emp] of employees.entries()) {
    const template = templates[i % templates.length];
    const type = typeByCode.get(template.code) ?? types[0];
    const status = statuses[i % statuses.length];
    // 每人 1 张单，单号带工号，天然幂等
    const reimbursementNo = `BXDM${emp.employeeNo}${String((i % 9) + 1).padStart(2, '0')}`;
    const expenseDate = addDays(anchor, -(3 + (i % 20)));
    const amount = Math.round((template.amount + (i % 7) * 11) * 100) / 100;

    const existing = await prisma.reimbursement.findUnique({ where: { reimbursementNo } });
    if (existing) continue;

    const row = await prisma.reimbursement.create({
      data: {
        reimbursementNo,
        typeId: type.id,
        typeCode: type.code,
        title: `${template.title}（${emp.name}）`,
        description: '批量演示数据',
        totalAmount: amount,
        applicantId: emp.id,
        applicantName: emp.name,
        departmentId: emp.departmentId,
        status,
        items: {
          create: [
            {
              name: template.itemName,
              itemType: template.itemName,
              expenseDate,
              amount,
              description: '批量演示明细',
            },
          ],
        },
        // 大额单据附带凭证项（≥1000 元才要求，这里演示 486 元档不强制）
        attachments:
          amount >= 400
            ? { create: [{ fileName: `发票-${reimbursementNo}.pdf`, fileUrl: `/demo/invoices/${reimbursementNo}.pdf` }] }
            : undefined,
      },
    });

    // 已批准的生成付款记录，覆盖「待付款 / 已付款」两种状态
    if (status === 'approved') {
      const paid = i % 2 === 0;
      await prisma.reimbursementPayment.create({
        data: {
          reimbursementId: row.id,
          amount,
          paymentDate: paid ? addDays(anchor, -1) : null,
          status: paid ? 'paid' : 'pending',
          payMethod: 'bank',
          paidAt: paid ? beijingDateTime(anchor, '15:00') : null,
          remark: '批量演示付款',
        },
      });
    }
    count++;
  }
  return { count };
}

// ===== 6) 绩效（G7/G8：周期内已定级样本 + 等级强制分布） =====
//
// 为什么只补 G7 不硬造 G8 的「绩效等级→奖金系数」：
// 算薪模块（src/payroll）当前没有任何按等级取奖金系数的规则，只有一个与等级无关的
// 「绩效奖金」工资项。若在这里塞一个系数，演示数据就会和真实规则分叉（见测试方案 §2
// 「演示数据与自动化测试同源」）。G8 属于「代码规则尚未落地」，不是数据能补的，见报告。
const PERF_RATIO = { S: 10, A: 20, B: 50, C: 15, D: 5 };
// 20 人已定级：比例目标 2/4/10/3/1，与实际完全一致，distribution 校验应通过。
const PERF_RATING_PLAN: { rating: string; selfScore: number; managerScore: number }[] = [
  ...Array.from({ length: 2 }, () => ({ rating: 'S', selfScore: 96, managerScore: 97 })),
  ...Array.from({ length: 4 }, () => ({ rating: 'A', selfScore: 88, managerScore: 90 })),
  ...Array.from({ length: 10 }, () => ({ rating: 'B', selfScore: 78, managerScore: 80 })),
  ...Array.from({ length: 3 }, () => ({ rating: 'C', selfScore: 65, managerScore: 68 })),
  ...Array.from({ length: 1 }, () => ({ rating: 'D', selfScore: 50, managerScore: 52 })),
];

async function seedPerformance(
  employees: { id: number; employeeNo: string; name: string }[],
  anchor: Date,
) {
  const cycleName = '演示-批量绩效周期';
  let cycle = await prisma.performanceCycle.findFirst({ where: { name: cycleName } });
  if (!cycle) {
    cycle = await prisma.performanceCycle.create({
      data: {
        name: cycleName,
        type: 'quarterly',
        startDate: new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 2, 1)),
        endDate: new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0)),
        status: 'active',
        distributionEnabled: true,
        distributionRatios: PERF_RATIO,
      },
    });
  } else if (!cycle.distributionEnabled) {
    cycle = await prisma.performanceCycle.update({
      where: { id: cycle.id },
      data: { distributionEnabled: true, distributionRatios: PERF_RATIO },
    });
  }

  // 目标：每人 4 条，权重 40/30/20/10 合计 100（覆盖「权重合计=100」样本）
  const goalDefs = [
    { title: '客户满意度 ≥ 95%', weight: 40, progress: 92 },
    { title: '工单首响 ≤ 30 分钟', weight: 30, progress: 100 },
    { title: '知识库新增 12 篇', weight: 20, progress: 75 },
    { title: '团队培训完成率 100%', weight: 10, progress: 100 },
  ];
  let goalCount = 0;
  for (const emp of employees) {
    const existing = await prisma.performanceGoal.count({ where: { cycleId: cycle.id, employeeId: emp.id } });
    if (existing > 0) continue;
    for (const g of goalDefs) {
      await prisma.performanceGoal.create({
        data: {
          cycleId: cycle.id,
          employeeId: emp.id,
          title: g.title,
          weight: g.weight,
          progress: g.progress,
          status: 'in_progress',
          dueDate: new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0)),
        },
      });
      goalCount++;
    }
  }

  // 评估：前 20 人按计划定级。总分与等级走引擎口径，不自相矛盾。
  let reviewCount = 0;
  for (const [i, emp] of employees.slice(0, PERF_RATING_PLAN.length).entries()) {
    const plan = PERF_RATING_PLAN[i];
    const existing = await prisma.performanceReview.findFirst({
      where: { cycleId: cycle.id, employeeId: emp.id },
    });
    const finalScore = computeFinalScore({ selfScore: plan.selfScore, managerScore: plan.managerScore });
    const rating = mapRating(finalScore);
    const data = {
      selfScore: plan.selfScore,
      managerScore: plan.managerScore,
      finalScore: finalScore ?? undefined,
      rating: rating ?? undefined,
      status: 'finalized',
      selfComment: '批量演示：本周期目标达成情况自评。',
      managerComment: `批量演示：主管评定 ${rating} 级。`,
      developmentPlan: '下周期聚焦短板项改进。',
      promotionRecommendation: rating === 'S',
    };
    if (existing) {
      await prisma.performanceReview.update({ where: { id: existing.id }, data });
    } else {
      await prisma.performanceReview.create({
        data: { cycleId: cycle.id, employeeId: emp.id, ...data },
      });
    }
    reviewCount++;
  }

  // 落库后回读真实等级，跑一次分布校验，把结果打进日志（与 §6 口径同源）
  const stored = await prisma.performanceReview.findMany({
    where: { cycleId: cycle.id, rating: { in: [...RATINGS] } },
    select: { rating: true },
  });
  const check = checkRatingDistribution(
    stored.map((r) => r.rating),
    PERF_RATIO,
  );
  const dist = RATINGS.map((r) => `${r}${check.actual[r]}`).join('/');
  return {
    cycleId: cycle.id,
    goals: goalCount,
    reviews: reviewCount,
    distribution: dist,
    distributionOk: check.ok,
  };
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

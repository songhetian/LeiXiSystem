// S08 · 考勤月报聚合引擎（domain 纯函数，零框架依赖）
// 依据：CONTEXT.md 业务规则、spec 2.2、new-tables.md 第3节
//
// 规则：
//  - 出勤天数 = **真正出勤**的日报数（请假 / 周末 / 法定节假日不计），餐补以此为准
//  - 迟到/早退次数统计；缺勤天数统计；请假时长统计（并单独汇总无薪假部分）
//  - 加班按日类型分桶：平日 / 休息日 / 法定节假日（算薪分别取 1.5 / 2 / 3 倍）
//  - 加班小时来自**已批加班申请**（ADR-0041），不再从日报的打卡推算分钟累加

import { round2 } from '../../common/money.util';

export interface DailyRecord {
  workDate: string;
  status: 'normal' | 'late' | 'early' | 'late_early' | 'absent' | 'half_absent' | 'abnormal' | 'makeup' | 'holiday' | 'leave' | 'weekend';
  lateMinutes: number;
  earlyMinutes: number;
  leaveMinutes: number;
  unpaidLeaveMinutes: number;
  /** 当天实际工作时长（分钟）；缺省按 0，旧调用方无需改动 */
  workMinutes?: number;
  /** 迟到分级（late-level.ts）；缺省视为普通迟到，兼容旧数据 */
  lateLevel?: 'normal' | 'serious' | 'absent_late' | string;
  /** 上班缺卡 / 下班缺卡（late-level.ts 的方向判定结果） */
  missingIn?: boolean;
  missingOut?: boolean;
}

export interface MonthlyResult {
  workDays: number;
  /** 应出勤天数：当月排班工作日数（含请假、旷工），不含休息日/法定节假日 —— 钉钉同口径 */
  shouldWorkDays: number;
  /** 出勤率（百分比，两位小数）= 出勤天数 / 应出勤天数；分母为 0 时取 0 */
  attendanceRate: number;
  /** 休息天数（含法定节假日）：钉钉月报「休息天数」同口径 */
  restDays: number;
  /** 累计工作时长（分钟） */
  workMinutes: number;
  lateCount: number;
  /** 严重迟到次数 / 时长，是 lateCount / totalLateMinutes 的子集 */
  seriousLateCount: number;
  seriousLateMinutes: number;
  /** 旷工迟到次数，是 lateCount 的子集 */
  absentLateCount: number;
  earlyCount: number;
  totalLateMinutes: number;
  totalEarlyMinutes: number;
  absentDays: number;
  /**
   * 迟到累计折算的旷工天数（钉钉「累计迟到」规则）：每累计 N 次迟到折算 1 天旷工。
   * **不并入 absentDays** —— 真实旷工与折算旷工的追责/扣款规则不同，
   * 混在一个字段里就无法区分「人没来」和「人来得太晚」。
   */
  lateToAbsentDays: number;
  missingInCount: number;
  missingOutCount: number;
  leaveMinutes: number;
  unpaidLeaveMinutes: number;
  overtimeHours: number;
  overtimeWeekdayHours: number;
  overtimeWeekendHours: number;
  overtimeHolidayHours: number;
}

/**
 * 计入「出勤天数」的状态。
 * 请假（leave）与周末/法定（weekend/holiday）都不是出勤：
 * 前者不发餐补、后者若有实际工作则走加班费，避免既发餐补又计加班。
 */
const ATTENDED_STATUSES = new Set<DailyRecord['status']>([
  'normal',
  'late',
  'early',
  'late_early',
  'abnormal',
  'half_absent',
  'makeup',
]);

export interface MonthlyOptions {
  /**
   * 每累计多少次迟到折算 1 天旷工（钉钉「累计迟到」规则）。
   * 0 / 缺省 = 关闭。只影响 lateToAbsentDays，不改动 absentDays 与迟到次数。
   */
  lateToAbsentCount?: number;
  /**
   * 加班小时（按日类型分桶），来自**已批加班申请**（ADR-0041）。
   * 缺省全 0 —— 日报不再推算加班，月报加班完全以申请口径为准。
   */
  overtimeHours?: { weekday: number; weekend: number; holiday: number };
}

/** 数值兜底：NaN / ±Infinity / 非数字统一归 0，避免脏分钟数污染月报合计 */
function finiteOrZero(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function buildMonthly(dailies: DailyRecord[], options: MonthlyOptions = {}): MonthlyResult {
  let workDays = 0;
  let shouldWorkDays = 0;
  let restDays = 0;
  let workMinutes = 0;
  let lateCount = 0;
  let seriousLateCount = 0;
  let seriousLateMinutes = 0;
  let absentLateCount = 0;
  let earlyCount = 0;
  let totalLateMinutes = 0;
  let totalEarlyMinutes = 0;
  let absentDays = 0;
  let missingInCount = 0;
  let missingOutCount = 0;
  let leaveMinutes = 0;
  let unpaidLeaveMinutes = 0;

  for (const d of dailies) {
    if (ATTENDED_STATUSES.has(d.status)) {
      workDays++;
    }
    // 应出勤 = 有排班的非休息日（请假/旷工也算应出勤，否则「请假多的人出勤率反而 100%」）
    if (d.status !== 'weekend' && d.status !== 'holiday') {
      shouldWorkDays++;
    }
    // 休息日/法定节假日当天不出勤即计入休息天数；若当天来了（有加班）则算加班日，
    // 不计休息 —— 与钉钉「出勤天数 + 休息天数 + 请假天数 ≠ 自然日」的处理一致。
    if (d.status === 'weekend' || d.status === 'holiday') {
      restDays++;
    }
    if (d.status === 'absent') {
      absentDays++;
    }

    const lateMinutes = finiteOrZero(d.lateMinutes);
    if (d.status === 'late' || d.status === 'late_early') {
      lateCount++;
      const level = d.lateLevel ?? 'normal';
      if (level === 'serious') {
        seriousLateCount++;
        seriousLateMinutes += lateMinutes;
      } else if (level === 'absent_late') {
        // 旷工迟到同时计入严重迟到分项：它的迟到分钟必然 ≥ 严重阈值，
        // 若只记「旷工迟到」而漏记严重迟到，两列相加会和迟到总数对不上。
        absentLateCount++;
        seriousLateCount++;
        seriousLateMinutes += lateMinutes;
      }
    }
    if (d.status === 'early' || d.status === 'late_early') {
      earlyCount++;
    }
    if (d.missingIn) missingInCount++;
    if (d.missingOut) missingOutCount++;

    workMinutes += Math.max(0, Math.floor(finiteOrZero(d.workMinutes ?? 0)));
    totalLateMinutes += lateMinutes;
    totalEarlyMinutes += finiteOrZero(d.earlyMinutes);
    leaveMinutes += finiteOrZero(d.leaveMinutes);
    unpaidLeaveMinutes += finiteOrZero(d.unpaidLeaveMinutes);
  }

  // 迟到累计折算旷工：只在阈值 >0 时生效，且向下取整（不满一档不折算，避免"3 次迟到扣 1 天"变成"1 次也算"）
  const lateToAbsentCount = Math.floor(finiteOrZero(options.lateToAbsentCount ?? 0));
  const lateToAbsentDays =
    lateToAbsentCount > 0 ? Math.floor(lateCount / lateToAbsentCount) : 0;

  // 加班小时由已批加班申请按日类型传入（ADR-0041），总加班 = 三桶之和
  const overtimeWeekdayHours = round2(finiteOrZero(options.overtimeHours?.weekday ?? 0));
  const overtimeWeekendHours = round2(finiteOrZero(options.overtimeHours?.weekend ?? 0));
  const overtimeHolidayHours = round2(finiteOrZero(options.overtimeHours?.holiday ?? 0));
  const overtimeHours = round2(overtimeWeekdayHours + overtimeWeekendHours + overtimeHolidayHours);

  return {
    workDays,
    shouldWorkDays,
    // 出勤率保留两位小数；没有应出勤（全月休息）时取 0 而不是 100，避免误导
    attendanceRate: shouldWorkDays > 0 ? Math.round((workDays / shouldWorkDays) * 10000) / 100 : 0,
    restDays,
    workMinutes,
    lateCount,
    seriousLateCount,
    seriousLateMinutes,
    absentLateCount,
    earlyCount,
    totalLateMinutes,
    totalEarlyMinutes,
    absentDays,
    lateToAbsentDays,
    missingInCount,
    missingOutCount,
    leaveMinutes,
    unpaidLeaveMinutes,
    // 总加班小时由三桶定点相加得出，保证「总 = 分项之和」
    overtimeHours,
    overtimeWeekdayHours,
    overtimeWeekendHours,
    overtimeHolidayHours,
  };
}

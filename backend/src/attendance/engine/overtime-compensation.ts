// S25 · 加班补偿方式 × 日类型分桶（domain 纯函数，零框架依赖）
//
// 依据钉钉《考勤报表》：加班总时长下面还分两组 ——
//   加班时长（转调休）：工作日 / 休息日 / 节假日
//   加班时长（转加班费）：工作日 / 休息日 / 节假日
// 本系统原先只有「按日类型拆分」，没有「按补偿方式拆分」，于是：
//   - 转调休的加班被算进了加班费（多发钱），或者反过来（少发钱）；
//   - 调休余额只能靠人工台账维护，没有可核对的推导口径。
//
// 口径（2026-12-17，ADR-0041）：这里的时长来自**已审批的加班申请**（OvertimeRecord），
// 也是月报加班小时的唯一来源 —— 日报不再从打卡推算加班。

/** 补偿方式：pending = 保留待选（ADR-0043，月报生成/确认前再决定） */
export type OvertimeCompensation = 'comp_time' | 'overtime_pay' | 'pending';

export const OVERTIME_COMPENSATION_LABELS: Record<string, string> = {
  comp_time: '转调休',
  overtime_pay: '转加班费',
  pending: '待选择',
};

/** 归入分桶的加班事实（一天一条，日类型由调用方按日历判定后传入） */
export interface OvertimeBucketRecord {
  compensation: string;
  hours: number;
  /** 加班发生在哪种日子上：平日 / 休息日 / 法定节假日 */
  dayType: 'weekday' | 'weekend' | 'holiday';
}

export interface OvertimeCompensationSplit {
  compTimeWeekdayHours: number;
  compTimeWeekendHours: number;
  compTimeHolidayHours: number;
  overtimePayWeekdayHours: number;
  overtimePayWeekendHours: number;
  overtimePayHolidayHours: number;
  compTimeTotalHours: number;
  overtimePayTotalHours: number;
  /** 保留待选（尚未决定补偿方式，不计薪也不折算调休，但计入总加班时长） */
  pendingWeekdayHours: number;
  pendingWeekendHours: number;
  pendingHolidayHours: number;
  pendingTotalHours: number;
}

export const EMPTY_OVERTIME_SPLIT: Readonly<OvertimeCompensationSplit> = {
  compTimeWeekdayHours: 0,
  compTimeWeekendHours: 0,
  compTimeHolidayHours: 0,
  overtimePayWeekdayHours: 0,
  overtimePayWeekendHours: 0,
  overtimePayHolidayHours: 0,
  compTimeTotalHours: 0,
  overtimePayTotalHours: 0,
  pendingWeekdayHours: 0,
  pendingWeekendHours: 0,
  pendingHolidayHours: 0,
  pendingTotalHours: 0,
};

/** 保留两位小数，避免浮点累加出现 7.199999999 */
function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * 归一补偿方式：未知值一律按「转调休」处理。
 * 选调休而不是加班费，是因为多给钱难追回、多给假容易核销 —— 与全勤奖
 * 「未配置的假期类型按无薪」同一种保守取向。
 */
export function normalizeCompensation(value: string | null | undefined): OvertimeCompensation {
  if (value === 'overtime_pay') return 'overtime_pay';
  if (value === 'pending') return 'pending';
  return 'comp_time';
}

/**
 * 按「补偿方式 × 日类型」交叉累加。
 * 恒等式：compTimeTotalHours + overtimePayTotalHours + pendingTotalHours = 入参 hours 之和。
 */
export function splitOvertimeByCompensation(
  records: readonly OvertimeBucketRecord[],
): OvertimeCompensationSplit {
  const acc = { ...EMPTY_OVERTIME_SPLIT } as OvertimeCompensationSplit;
  // 声明式累加表：把「补偿方式 × 日类型」折叠成 6 个字段名，避免 6 个 if 分支写歪
  const fieldOf: Record<string, Record<string, keyof OvertimeCompensationSplit>> = {
    comp_time: {
      weekday: 'compTimeWeekdayHours',
      weekend: 'compTimeWeekendHours',
      holiday: 'compTimeHolidayHours',
    },
    overtime_pay: {
      weekday: 'overtimePayWeekdayHours',
      weekend: 'overtimePayWeekendHours',
      holiday: 'overtimePayHolidayHours',
    },
    pending: {
      weekday: 'pendingWeekdayHours',
      weekend: 'pendingWeekendHours',
      holiday: 'pendingHolidayHours',
    },
  };

  for (const record of records) {
    const hours = Number(record.hours ?? 0);
    if (!Number.isFinite(hours) || hours <= 0) continue;
    const comp = normalizeCompensation(record.compensation);
    const field = fieldOf[comp]?.[record.dayType];
    if (!field) continue;
    acc[field] = round2(acc[field] + hours);
    if (comp === 'comp_time') {
      acc.compTimeTotalHours = round2(acc.compTimeTotalHours + hours);
    } else if (comp === 'overtime_pay') {
      acc.overtimePayTotalHours = round2(acc.overtimePayTotalHours + hours);
    } else {
      acc.pendingTotalHours = round2(acc.pendingTotalHours + hours);
    }
  }
  return acc;
}

export interface CompTimeBalance {
  /** 累计可用（Σ已批「转调休」加班小时） */
  accruedHours: number;
  /** 累计已用（Σ已批抵扣调休额度的请假小时） */
  usedHours: number;
  /** 结余（可为负：说明用了尚未产生的调休，需要人事核对） */
  balanceHours: number;
}

/**
 * 调休余额**推导**，不建余额表。
 *
 * 为什么不建表：调休的「产生」来自加班审批通过、「消耗」来自请假审批通过，
 * 两件事都已有唯一数据源（OvertimeRecord / LeaveRecord）与完整审批留痕。
 * 再建一张余额表就必须同时维护「审批通过时加减」和「驳回/撤销时回滚」两套逻辑，
 * 任何一次遗漏都会让余额永久漂移且无法自证。纯推导的代价只是每次查询多两条 count，
 * 换来的是「余额永远等于明细之差」这个不会说谎的性质。
 */
export function calcCompTimeBalance(
  accruedHours: number,
  usedHours: number,
): CompTimeBalance {
  // 非有限值（NaN / ±Infinity）按 0 处理，避免余额出现 NaN / Infinity
  const finiteOrZero = (value: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  const accrued = round2(finiteOrZero(accruedHours));
  const used = round2(finiteOrZero(usedHours));
  return {
    accruedHours: accrued,
    usedHours: used,
    balanceHours: round2(accrued - used),
  };
}

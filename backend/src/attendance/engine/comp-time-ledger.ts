// 调休来源分账（ADR-0044，domain 纯函数，零框架依赖）
//
// 调休额度仍以 VacationBalance 总额记账，但每笔流水带 source（入账来源）与
// sourceBreakdown（请假扣减/退回按来源拆分的明细），余额按来源聚合：
//   分来源余额 = 该来源入账 − 该来源已扣（含退回冲减）
// 扣减顺序固定：overtime → conversion → reward → manual → other（同来源 FIFO 由明细顺序保证）。

export type CompTimeSource = 'overtime' | 'manual' | 'conversion' | 'reward' | 'other';

/** 扣减顺序（ADR-0044）：加班转调休优先消耗，其次折算/奖励/手工/其他 */
export const COMP_TIME_DEDUCT_ORDER: readonly CompTimeSource[] = [
  'overtime',
  'conversion',
  'reward',
  'manual',
  'other',
];

export const COMP_TIME_SOURCES: readonly CompTimeSource[] = COMP_TIME_DEDUCT_ORDER;

export const COMP_TIME_SOURCE_LABELS: Record<CompTimeSource, string> = {
  overtime: '加班转调休',
  conversion: '假期折算',
  reward: '奖励/补偿',
  manual: '手工发放',
  other: '其他',
};

/** 手工发放允许的来源（加班转调休由系统自动入账，不允许手工指定） */
export const MANUAL_GRANT_SOURCES: readonly CompTimeSource[] = [
  'manual',
  'conversion',
  'reward',
  'other',
];

export function normalizeCompTimeSource(value: string | null | undefined): CompTimeSource | null {
  if (
    value === 'overtime' ||
    value === 'manual' ||
    value === 'conversion' ||
    value === 'reward' ||
    value === 'other'
  ) {
    return value;
  }
  return null;
}

/** 解析可折现来源配置（逗号分隔）；未配置时默认仅 overtime 可折现 */
export function parseCashableSources(raw: string | null | undefined): CompTimeSource[] {
  const fallback: CompTimeSource[] = ['overtime'];
  if (raw === null || raw === undefined) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  const result: CompTimeSource[] = [];
  for (const part of trimmed.split(',')) {
    const source = normalizeCompTimeSource(part.trim());
    if (source && !result.includes(source)) result.push(source);
  }
  return result.length > 0 ? result : fallback;
}

export interface CompTimeChangeLike {
  changeType: string;
  amount: number | string | { toNumber?: () => number };
  source?: string | null;
  sourceBreakdown?: unknown;
  referenceType?: string | null;
}

export interface CompTimeSourceBalance {
  source: CompTimeSource;
  accruedDays: number;
  usedDays: number;
  balanceDays: number;
}

function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function toNumber(value: CompTimeChangeLike['amount']): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value) || 0;
  if (typeof value === 'object' && typeof value.toNumber === 'function') return value.toNumber();
  return Number(value) || 0;
}

function parseBreakdown(raw: unknown): Partial<Record<CompTimeSource, number>> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const result: Partial<Record<CompTimeSource, number>> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const source = normalizeCompTimeSource(key);
    const amount = Number(val);
    if (source && Number.isFinite(amount) && amount > 0) {
      result[source] = round2((result[source] ?? 0) + amount);
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * 按来源聚合调休余额。
 * - 入账：conversion / addition / adjustment（正数）按 source 记 accrued；
 * - 扣减：deduction 或负数 adjustment 按 sourceBreakdown / source 记 used；
 * - 退回：addition 且 referenceType=leave_record 或带 sourceBreakdown 的退回，
 *   按明细冲减 used（不重复计入 accrued）。
 * 兼容历史数据：无 source 的加班转调休按 overtime，无明细的请假扣减按 overtime。
 */
export function aggregateCompTimeBySource(
  changes: readonly CompTimeChangeLike[],
): CompTimeSourceBalance[] {
  const map = new Map<CompTimeSource, { accrued: number; used: number }>();
  for (const source of COMP_TIME_SOURCES) map.set(source, { accrued: 0, used: 0 });
  const add = (source: CompTimeSource, field: 'accrued' | 'used', amount: number) => {
    const entry = map.get(source)!;
    entry[field] = round2(entry[field] + amount);
  };

  for (const change of changes) {
    const amount = toNumber(change.amount);
    if (!Number.isFinite(amount) || amount === 0) continue;
    const breakdown = parseBreakdown(change.sourceBreakdown);
    const singleSource = normalizeCompTimeSource(change.source) ?? 'overtime';

    if (change.changeType === 'deduction') {
      if (breakdown) {
        for (const [source, days] of Object.entries(breakdown)) {
          add(source as CompTimeSource, 'used', days);
        }
      } else {
        add(singleSource, 'used', Math.abs(amount));
      }
      continue;
    }

    if (change.changeType === 'adjustment' && amount < 0) {
      if (breakdown) {
        for (const [source, days] of Object.entries(breakdown)) {
          add(source as CompTimeSource, 'used', days);
        }
      } else {
        add(singleSource, 'used', Math.abs(amount));
      }
      continue;
    }

    // 请假驳回/撤回退回：冲减 used，不增加 accrued
    const isRefund = change.referenceType === 'leave_record' || breakdown !== null;
    if (isRefund) {
      if (breakdown) {
        for (const [source, days] of Object.entries(breakdown)) {
          const entry = map.get(source as CompTimeSource)!;
          entry.used = round2(Math.max(0, entry.used - days));
        }
      } else {
        const entry = map.get(singleSource)!;
        entry.used = round2(Math.max(0, entry.used - Math.abs(amount)));
      }
      continue;
    }

    // 入账（conversion / addition / 正数 adjustment）
    if (amount > 0) add(singleSource, 'accrued', amount);
  }

  return COMP_TIME_SOURCES.map((source) => {
    const entry = map.get(source)!;
    return {
      source,
      accruedDays: entry.accrued,
      usedDays: entry.used,
      balanceDays: round2(entry.accrued - entry.used),
    };
  });
}

export interface CompTimeDeductionPlan {
  /** 各来源扣减天数 */
  breakdown: Partial<Record<CompTimeSource, number>>;
  /** 实际可扣减合计 */
  consumedDays: number;
  /** 额度不足的差额（>0 表示余额不够） */
  shortageDays: number;
}

/**
 * 按固定顺序计算扣减拆分。
 * 负余额照实返回 shortageDays，不静默截断（调用方决定是否拒绝）。
 */
export function planCompTimeDeduction(
  balances: readonly CompTimeSourceBalance[],
  days: number,
): CompTimeDeductionPlan {
  const target = round2(days);
  const breakdown: Partial<Record<CompTimeSource, number>> = {};
  let remaining = target;
  for (const source of COMP_TIME_DEDUCT_ORDER) {
    if (remaining <= 0) break;
    const entry = balances.find((b) => b.source === source);
    const available = entry ? Math.max(0, entry.balanceDays) : 0;
    if (available <= 0) continue;
    const take = round2(Math.min(available, remaining));
    if (take > 0) {
      breakdown[source] = take;
      remaining = round2(remaining - take);
    }
  }
  const consumed = round2(target - remaining);
  return {
    breakdown,
    consumedDays: consumed,
    shortageDays: remaining > 0 ? round2(remaining) : 0,
  };
}

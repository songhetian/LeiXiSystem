// S25 · 考勤扣款计算（domain 纯函数，零框架依赖）
//
// 背景：`DeductionRule` 表与配置页早已存在，但没有任何消费方 —— 规则配了不生效。
// 这里把「月报事实 + 启用中的扣款规则」换算成应扣金额（以「分」为整数计算，
// 避免浮点误差；金额口径遵循 AGENTS.md「金额一律 decimal，禁止浮点」）。

import { toCents } from '../../common/money.util';

/** 扣款方式 */
export type DeductionMethod = 'amount' | 'percentage' | 'multiplier';

export interface DeductionRuleLike {
  id: number;
  name: string;
  /** late / early / absent / leave */
  type: string;
  method: string;
  /** method=amount 时的固定金额（元） */
  amount?: number | { toString(): string } | null;
  /** method=percentage 时按日工资的百分比 */
  percentage?: number | { toString(): string } | null;
  /** method=multiplier 时按日工资的倍数 */
  multiplier?: number | { toString(): string } | null;
  /** type=leave 时限定假期类型（unpaid=仅无薪假） */
  leaveType?: string | null;
  enabled: boolean;
}

/** 月报事实（判定所需的最小集） */
export interface MonthlyDeductionFact {
  lateCount: number;
  earlyCount: number;
  /** 缺勤天数（可为小数，半天 = 0.5） */
  absentDays: number;
  /** 无薪假天数 */
  unpaidLeaveDays: number;
  /** 月薪（元），用于 percentage / multiplier 换算日工资 */
  monthlySalary: number;
}

export interface DeductionHit {
  ruleId: number;
  ruleName: string;
  type: string;
  method: string;
  /** 命中次数/天数 */
  occurrences: number;
  /** 扣款金额（元，两位小数） */
  amount: number;
  reason: string;
}

export interface DeductionResult {
  /** 应扣合计（元，两位小数） */
  total: number;
  hits: DeductionHit[];
}

/** 月计薪天数（人社部口径 21.75）：日工资 = 月薪 / 21.75 */
export const SALARY_DAYS_PER_MONTH = 21.75;

const TYPE_LABELS: Record<string, string> = {
  late: '迟到',
  early: '早退',
  absent: '缺勤',
  leave: '请假',
};

/** 元 → 分（四舍五入到整分），统一走 common/money.util，金额全程用整数运算 */
export { toCents };

function numeric(value: DeductionRuleLike['amount']): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value.toString());
  return Number.isFinite(n) ? n : 0;
}

function finiteOrZero(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 该规则在月报事实下的命中次数（未命中返回 null） */
function occurrencesOf(fact: MonthlyDeductionFact, rule: DeductionRuleLike): number | null {
  switch (rule.type) {
    case 'late': {
      const n = finiteOrZero(fact.lateCount);
      return n > 0 ? n : null;
    }
    case 'early': {
      const n = finiteOrZero(fact.earlyCount);
      return n > 0 ? n : null;
    }
    case 'absent': {
      const n = finiteOrZero(fact.absentDays);
      return n > 0 ? n : null;
    }
    case 'leave': {
      // leaveType 缺省或无薪假口径：只对无薪假扣款（有薪假不扣，见 CONTEXT.md）
      const n = finiteOrZero(fact.unpaidLeaveDays);
      return n > 0 ? n : null;
    }
    default:
      return null;
  }
}

/**
 * 单条规则的扣款金额（分）。
 *
 * - amount      ：每次（次/天）固定扣 amount
 * - percentage  ：每次扣「日工资 × percentage%」
 * - multiplier  ：每次扣「日工资 × multiplier」
 * 日工资 = 月薪 / 21.75；未配置月薪时 percentage/multiplier 类规则不产生扣款（而不是按 0 元扣）。
 */
function ruleCents(fact: MonthlyDeductionFact, rule: DeductionRuleLike, occurrences: number): number {
  const dailySalaryCents = toCents(fact.monthlySalary / SALARY_DAYS_PER_MONTH);
  switch (rule.method) {
    case 'amount':
      return toCents(numeric(rule.amount)) * Math.round(occurrences * 100) / 100;
    case 'percentage':
      if (dailySalaryCents <= 0) return 0;
      return Math.round((dailySalaryCents * numeric(rule.percentage) * occurrences) / 100);
    case 'multiplier':
      if (dailySalaryCents <= 0) return 0;
      return Math.round(dailySalaryCents * numeric(rule.multiplier) * occurrences);
    default:
      return 0;
  }
}

/**
 * 月报应扣合计。
 *
 * 同一 type 允许多条规则并存（例如「迟到固定 20 元」+「迟到按日工资 10%」），
 * 它们在配置语义上是并列的处罚项，故全部累加；是否重复配置由人事在规则页判定。
 */
export function calcDeductions(
  fact: MonthlyDeductionFact,
  rules: readonly DeductionRuleLike[],
): DeductionResult {
  const hits: DeductionHit[] = [];
  let totalCents = 0;

  for (const rule of [...rules].sort((a, b) => a.id - b.id)) {
    if (!rule.enabled) continue;
    if (!TYPE_LABELS[rule.type]) continue;
    const occurrences = occurrencesOf(fact, rule);
    if (occurrences === null) continue;
    const cents = Math.round(ruleCents(fact, rule, occurrences));
    if (cents <= 0) continue;

    totalCents += cents;
    hits.push({
      ruleId: rule.id,
      ruleName: rule.name,
      type: rule.type,
      method: rule.method,
      occurrences,
      amount: cents / 100,
      reason: `${TYPE_LABELS[rule.type]} ${occurrences}${rule.type === 'late' || rule.type === 'early' ? ' 次' : ' 天'} · ${rule.name}`,
    });
  }

  return { total: totalCents / 100, hits };
}

/** 无薪假分钟 → 天（8 小时 = 1 天，与月报 leaveMinutes 口径一致） */
export function unpaidLeaveDaysOf(unpaidLeaveMinutes: number): number {
  if (!Number.isFinite(unpaidLeaveMinutes) || unpaidLeaveMinutes <= 0) return 0;
  return Math.round((unpaidLeaveMinutes / 480) * 100) / 100;
}

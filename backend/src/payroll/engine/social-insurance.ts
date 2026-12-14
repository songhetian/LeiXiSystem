// 社保公积金计算（domain 纯函数，零框架依赖）
//
// 背景：`SocialInsurancePlan`（按城市配置各险种比例与基数上下限）与
// `SocialInsuranceEnrollment`（员工申报缴费基数）早已建表，但没有任何消费方。
// 本引擎把「方案比例 + 员工基数」换算成各险种金额与个人承担合计，
// 供参保管理页展示与算薪批次扣款（个人部分回流工资条「社保代扣」项）。
//
// 口径：
//  - 缴费基数先夹到方案的 [baseMin, baseMax]（钉钉同口径：申报超限按限缴）
//  - 各险种金额 = 基数 × 比例（百分比，如 8 表示 8%），逐险种四舍五入到分后求和，
//    保证「分项之和 = 合计」可对账
//  - 工伤 / 生育个人不缴费 —— 由方案数据表达（personal 为 0），引擎不做硬编码特判
//  - 金额一律整数分运算（AGENTS.md：金额禁止浮点）

import { toCents, fromCents } from '../../common/money.util';

/** 单险种比例（百分比）：company=单位承担，personal=个人承担 */
export interface InsuranceRatePair {
  company?: number | string | null;
  personal?: number | string | null;
}

/** 方案 rates JSON 的形状：险种编码 → 比例对 */
export type InsuranceRates = Record<string, InsuranceRatePair>;

/** 计算结果：各险种金额（元）+ 个人承担合计（元） */
export interface InsuranceAmountsResult {
  /** 险种编码 → { company, personal }（元，两位小数） */
  amounts: Record<string, { company: number; personal: number }>;
  /** 个人承担合计（元，逐险种定点累加） */
  personalTotal: number;
  /** 计费基数（申报基数夹到方案上下限后的实际值，供展示与留痕） */
  effectiveBase: number;
}

/** Prisma Decimal / 数字 / 字符串统一转数字，非法返回 null */
function numeric(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(n) ? n : null;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** 百分比（8 表示 8%）× 基数 → 金额（元）。基数先转整数分再乘比例，全程整数 */
function amountOf(base: number, percent: unknown): number {
  const p = numeric(percent);
  if (p === null || p <= 0) return 0;
  return fromCents(Math.round((toCents(base) * p) / 100));
}

/**
 * 按方案比例与申报基数计算各险种金额。
 * rates 结构异常（非对象 / 空表）时返回全 0 —— 扣 0 对员工有利、且不会让算薪批次崩掉；
 * 方案保存入口已做结构校验，正常运行到这里的 rates 都是合法形状。
 */
export function computeInsuranceAmounts(
  rates: InsuranceRates,
  baseAmount: number,
  baseMin: number,
  baseMax: number,
): InsuranceAmountsResult {
  const raw = numeric(baseAmount) ?? 0;
  const min = numeric(baseMin);
  const max = numeric(baseMax);
  // 夹取上下限：任一边界非法（NaN/非正数）就视为不设限；非正基数按 0 计（负基数会变成负扣款=倒贴钱）
  let base = raw > 0 ? raw : 0;
  if (min !== null && min > 0 && base < min) base = min;
  if (max !== null && max > 0 && base > max) base = max;
  const effectiveBase = round2(base);

  const amounts: Record<string, { company: number; personal: number }> = {};
  let personalCents = 0;
  for (const [code, pair] of Object.entries(rates ?? {})) {
    if (!pair || typeof pair !== 'object') continue;
    const company = amountOf(base, pair.company);
    const personal = amountOf(base, pair.personal);
    amounts[code] = { company, personal };
    personalCents += toCents(personal);
  }
  return { amounts, personalTotal: fromCents(personalCents), effectiveBase };
}

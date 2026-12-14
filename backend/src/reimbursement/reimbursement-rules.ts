// S25 · 报销单据规则（domain 纯函数，零框架依赖）
//
// 背景：`ExpenseStandard`（费用标准）表与财务配置页早已存在，但**没有任何消费方** ——
// 人事在后台配了「市内交通 100 元/次」，员工提交 500 元的市内交通照样一路通过，
// 全靠审批人肉眼比对。同时缺少两件平台标配的护栏（钉钉/飞书报销均有）：
//   1) 同人同类型同金额短时间重复提交 → 重复报销、重复付款；
//   2) 大额单据无凭证附件 → 审批人无从核对，事后审计无据。
// 这里把三条判定收敛为纯函数，创建与提交两条入口共用同一份口径。

import { toCents } from '../common/money.util';

/** 附件必传阈值（元）：单据总额达到该值必须有凭证 */
export const ATTACHMENT_REQUIRED_AMOUNT = 1000;

/** 重复提交的判定窗口（小时） */
export const DUPLICATE_WINDOW_HOURS = 24;

/** 参与重复判定「仍在流程中」的状态（已驳回/已取消不算重复） */
export const DUPLICATE_STATUSES: readonly string[] = ['pending', 'approving'];

export interface ExpenseStandardLike {
  id: number;
  name: string;
  /** 费用类别（如「交通」「餐饮」） */
  category: string;
  /** 限额（元），Prisma Decimal 或 number */
  amount: number | { toString(): string } | null;
  status: string;
}

export interface ReimbursementItemLike {
  itemType?: string | null;
  name?: string | null;
  amount: number;
}

export interface StandardViolation {
  /** 明细名称（展示用） */
  itemName: string;
  standardName: string;
  /** 标准限额（元） */
  limit: number;
  /** 明细金额（元） */
  amount: number;
}

/** Prisma Decimal / number 统一转「分」 */
function amountToCents(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(n) ? toCents(n) : 0;
}

function normalize(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim().toLowerCase();
}

/**
 * 明细 ↔ 费用标准的对应关系。
 *
 * 先精确匹配（名称或类别与明细名完全相同），再退化为互相包含：
 * 明细「市内交通」可以被「交通」类别命中，但两个不同的精确名称不会被互相套用。
 * 只考虑启用中的标准，停用标准不参与限额校验。
 */
export function matchStandard(
  item: ReimbursementItemLike,
  standards: readonly ExpenseStandardLike[],
): ExpenseStandardLike | null {
  const label = normalize(item.itemType || item.name);
  if (!label) return null;
  const enabled = standards.filter((s) => s.status === 'enabled');

  const exact = enabled.find((s) => normalize(s.name) === label || normalize(s.category) === label);
  if (exact) return exact;

  return (
    enabled.find((s) => {
      const name = normalize(s.name);
      const category = normalize(s.category);
      return (
        (name !== '' && (label.includes(name) || name.includes(label))) ||
        (category !== '' && (label.includes(category) || category.includes(label)))
      );
    }) ?? null
  );
}

/** 逐条明细跑费用标准，返回所有超限项（限额为 0 视为未设限额，不拦） */
export function findStandardViolations(
  items: readonly ReimbursementItemLike[],
  standards: readonly ExpenseStandardLike[],
): StandardViolation[] {
  const violations: StandardViolation[] = [];
  for (const item of items) {
    const standard = matchStandard(item, standards);
    if (!standard) continue;
    const limitCents = amountToCents(standard.amount);
    if (limitCents <= 0) continue;
    const itemCents = amountToCents(item.amount);
    if (itemCents > limitCents) {
      violations.push({
        itemName: item.itemType?.trim() || item.name?.trim() || '未命名明细',
        standardName: standard.name,
        limit: limitCents / 100,
        amount: itemCents / 100,
      });
    }
  }
  return violations;
}

/** 是否缺少必传凭证：达到阈值且整单没有任何附件（单据附件或明细凭证都算） */
export function requiresAttachment(totalAmount: number, attachmentCount: number): boolean {
  if (attachmentCount > 0) return false;
  return amountToCents(totalAmount) >= toCents(ATTACHMENT_REQUIRED_AMOUNT);
}

/** 重复提交的查询下界（now 往前 24 小时） */
export function duplicateWindowStart(now: Date = new Date()): Date {
  return new Date(now.getTime() - DUPLICATE_WINDOW_HOURS * 60 * 60 * 1000);
}

/** 金额是否相同（按分比较，避免 100.001 与 100 被误判为不同） */
export function sameAmount(a: unknown, b: unknown): boolean {
  return amountToCents(a) === amountToCents(b);
}

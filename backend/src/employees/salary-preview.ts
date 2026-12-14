// HR 改薪前的「当前工资构成 + 改动前后对比」纯函数（domain 层，零框架依赖）。
//
// 为什么单独抽出来：改薪是敏感操作，前端要在提交前弹出「当前构成 / 改后预估 / 差额」
// 让 HR 确认。若把对比逻辑散在 service 里，接口与弹窗展示口径容易漂移；
// 集中在此，service 只负责从库里取员工薪资与最近工资条，再把结果交给它组装。

import { toCents, fromCents } from '../common/money.util';

export interface SalaryItemLike {
  itemCode: string;
  itemName: string;
  amount: number;
}

export interface SalaryPreviewInput {
  /** 员工表当前基本工资（可能已含上次改薪，但尚未到生效月） */
  currentSalary: number;
  /** 当前计薪月实际生效的基本工资（最近一条 salaryAdjustment；无则 null） */
  effectiveSalary: number | null;
  /** 最近一期工资条构成（itemCode / itemName / amount） */
  items: SalaryItemLike[];
  /** 本次拟设置的新基本工资 */
  newSalary: number;
  /** 新薪资生效月 YYYY-MM（改薪次月生效） */
  effectiveMonth: string;
}

export interface SalaryPreviewResult {
  effectiveMonth: string;
  /** 作为「改动前」口径的基本工资：优先计薪月生效值，回退员工当前值 */
  baseBefore: number;
  /** 本次拟设置的基本工资 */
  baseAfter: number;
  /** 基本工资差额（定点） */
  baseDelta: number;
  /** 当前工资构成（保证含 base 项，便于逐项展示） */
  currentItems: SalaryItemLike[];
  /** 按新基本工资重算后的构成（其它项保持不变） */
  projectedItems: SalaryItemLike[];
  /** 当前构成合计（定点） */
  currentTotal: number;
  /** 改后预估合计（定点） */
  projectedTotal: number;
  /** 合计差额（定点） */
  delta: number;
  /** 是否发生实际变动 */
  changed: boolean;
}

/** 金额一律走「分」定点运算，返回元 */
function sumCentsOf(items: readonly SalaryItemLike[]): number {
  return items.reduce((acc, i) => acc + toCents(Number(i.amount) || 0), 0);
}

export function buildSalaryPreview(input: SalaryPreviewInput): SalaryPreviewResult {
  const baseBefore = input.effectiveSalary !== null && input.effectiveSalary !== undefined
    ? Number(input.effectiveSalary)
    : Number(input.currentSalary) || 0;
  const baseAfter = Number(input.newSalary) || 0;
  const baseDelta = fromCents(toCents(baseAfter) - toCents(baseBefore));

  // 工资条构成里可能没有 base（历史脏数据或演示项缺失），补一条保证对比完整
  const hasBase = input.items.some((i) => i.itemCode === 'base');
  const currentItems: SalaryItemLike[] = hasBase
    ? input.items.map((i) => ({ ...i, amount: Number(i.amount) || 0 }))
    : [{ itemCode: 'base', itemName: '基本工资', amount: baseBefore }, ...input.items.map((i) => ({ ...i, amount: Number(i.amount) || 0 }))];

  // 改动后：base 换成新值，其它项原样保留（餐补/全勤/社保等由各自规则决定，改薪预览不重算）
  const projectedItems = currentItems.map((i) =>
    i.itemCode === 'base' ? { ...i, amount: baseAfter } : { ...i },
  );

  const currentTotal = fromCents(sumCentsOf(currentItems));
  const projectedTotal = fromCents(sumCentsOf(projectedItems));
  const delta = fromCents(toCents(projectedTotal) - toCents(currentTotal));

  return {
    effectiveMonth: input.effectiveMonth,
    baseBefore,
    baseAfter,
    baseDelta,
    currentItems,
    projectedItems,
    currentTotal,
    projectedTotal,
    delta,
    changed: baseDelta !== 0,
  };
}

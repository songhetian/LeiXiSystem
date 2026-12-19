import { formatMoney } from '@/lib/format';
import type { PayslipItem } from '@/services/payslip';

/**
 * 金额字符串 → 整数分。
 *
 * 后端金额是 decimal 的 `toFixed(2)` 字符串，`Number(x) * 100` 会先转成 IEEE754
 * 再乘一百，属于「先浮点后定点」；这里按字符串拆整数/小数位拼整数，全程不碰浮点，
 * 顺带兼容千分位与非法值（非法值按 0 处理，不产生 NaN 传播到整列差额）。
 */
export function toCents(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const raw = String(value).trim().replace(/,/g, '');
  const matched = /^(-?)(\d*)(?:\.(\d*))?$/.exec(raw);
  // 整数位允许为空（'.5' 这类输入），但整体必须像数字
  if (!matched || (!matched[2] && !matched[3])) return 0;
  const integer = matched[2] || '0';
  const fraction = matched[3] ?? '';
  // 小数位按四舍五入到分：截断会让 12.999 少 1 分，差额方向甚至可能被吞成「持平」
  const cents = Number(integer) * 100 + Math.round(Number(`0.${fraction || '0'}`) * 100);
  // -0 会落进 is-flat 且不带负号，统一归一成 0
  return matched[1] === '-' && cents !== 0 ? -cents : cents;
}

/** 按分求差，避免浮点误差；正数=本月比上月多，负数=少 */
export function diffCents(current: unknown, previous: unknown): number {
  return toCents(current) - toCents(previous);
}

/** 差额文本：带 +/− 号与涨跌色（涨绿跌红，持平中性） */
export function DeltaText({ cents }: { cents: number }) {
  const tone = cents > 0 ? 'is-up' : cents < 0 ? 'is-down' : 'is-flat';
  const sign = cents > 0 ? '+' : cents < 0 ? '-' : '';
  // 统一走 formatMoney：钱只在一个地方格式化，避免 toLocaleString 的 ICU 差异
  return <span className={`lx-payslip-delta ${tone}`}>{sign + formatMoney(Math.abs(cents) / 100)}</span>;
}

export type ItemDiffKind = 'added' | 'removed' | 'changed';

export interface ItemDiff {
  code: string;
  name: string;
  kind: ItemDiffKind;
  /** 差额（分）：正=本月多，负=本月少 */
  delta: number;
}

export const itemDiffLabels: Record<ItemDiffKind, string> = {
  added: '新增',
  removed: '取消',
  changed: '变动',
};

/**
 * 逐项对比两个月工资条：新增项、取消项、金额变动项。
 * 员工问「这个月为什么不一样」时，光看合计差额看不出是哪一项变了，
 * 必须落到具体工资项（如社保基数调整、少一次加班费）。
 */
export function diffPayslipItems(current: PayslipItem[], previous: PayslipItem[]): ItemDiff[] {
  const currentMap = new Map(current.map((i) => [i.code, i]));
  const previousMap = new Map(previous.map((i) => [i.code, i]));
  const rows: ItemDiff[] = [];

  for (const item of current) {
    const prev = previousMap.get(item.code);
    if (!prev) {
      rows.push({
        code: item.code,
        name: item.name,
        kind: 'added',
        delta: toCents(item.amount),
      });
      continue;
    }
    const delta = diffCents(item.amount, prev.amount);
    if (delta !== 0) rows.push({ code: item.code, name: item.name, kind: 'changed', delta });
  }
  for (const item of previous) {
    if (!currentMap.has(item.code)) {
      rows.push({
        code: item.code,
        name: item.name,
        kind: 'removed',
        delta: -toCents(item.amount),
      });
    }
  }
  return rows;
}


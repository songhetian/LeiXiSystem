import type { SalaryPreview, SalaryPreviewItem } from '@/services/employee';

/**
 * 判断本次编辑是否真的改了基本工资（salary 在 Employee 里是字符串，注意数值比较）。
 * 没改就不弹确认框，避免 HR 每次编辑其它字段都被打断。
 */
export function isSalaryChanged(originalSalary: string | number | undefined, formSalary: unknown): boolean {
  if (formSalary === undefined || formSalary === '' || formSalary === null) return false;
  const next = Number(formSalary);
  if (!Number.isFinite(next)) return false;
  const prev = Number(originalSalary);
  if (!Number.isFinite(prev)) return false;
  return next !== prev;
}

/** 带符号的金额文案（正数为 +，负数为 -，0 为 ±0） */
export function signedAmount(amount: number): string {
  const sign = amount > 0 ? '+' : amount < 0 ? '-' : '±';
  return `${sign}¥${Math.abs(amount).toLocaleString('zh-CN')}`;
}

export interface SalaryPreviewSummary {
  title: string;
  lines: string[];
  changed: boolean;
}

/**
 * 把预览数据转成确认弹窗的文案行（纯函数，便于单测锁定口径）。
 * 展示：生效月、改动前后基本工资、差额、当前构成逐项、改后预估合计。
 */
export function summarizeSalaryPreview(preview: SalaryPreview): SalaryPreviewSummary {
  const lines: string[] = [
    `生效月：${preview.effectiveMonth}`,
    `基本工资：¥${preview.baseBefore.toLocaleString('zh-CN')} → ¥${preview.baseAfter.toLocaleString('zh-CN')}（${signedAmount(preview.baseDelta)}）`,
  ];
  const detail = preview.currentItems
    .map((item: SalaryPreviewItem) => `  · ${item.itemName}：¥${item.amount.toLocaleString('zh-CN')}`)
    .join('\n');
  if (detail) lines.push(`当前工资构成：\n${detail}`);
  lines.push(
    `合计：¥${preview.currentTotal.toLocaleString('zh-CN')} → ¥${preview.projectedTotal.toLocaleString('zh-CN')}（${signedAmount(preview.delta)}）`,
  );
  return {
    title: preview.changed ? '确认修改基本工资？' : '基本工资未变化',
    lines,
    changed: preview.changed,
  };
}

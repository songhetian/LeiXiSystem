import {
  isSalaryChanged,
  signedAmount,
  summarizeSalaryPreview,
} from '../salary-preview';
import type { SalaryPreview } from '@/services/employee';

describe('isSalaryChanged（是否弹改薪确认框）', () => {
  it('表单未传或为空时不算改动', () => {
    expect(isSalaryChanged(5000, undefined)).toBe(false);
    expect(isSalaryChanged(5000, '')).toBe(false);
    expect(isSalaryChanged(5000, null)).toBe(false);
  });

  it('数值相等（字符串/数字混比）不算改动', () => {
    expect(isSalaryChanged('5000', 5000)).toBe(false);
    expect(isSalaryChanged(5000, '5000')).toBe(false);
  });

  it('数值不同才算改动', () => {
    expect(isSalaryChanged(5000, 6000)).toBe(true);
    expect(isSalaryChanged('5000', '3800')).toBe(true);
  });

  it('非数值输入不算改动', () => {
    expect(isSalaryChanged(5000, 'abc')).toBe(false);
  });
});

describe('signedAmount（带符号金额）', () => {
  it('正数 +、负数 -、零 ±', () => {
    expect(signedAmount(1000)).toBe('+¥1,000');
    expect(signedAmount(-500)).toBe('-¥500');
    expect(signedAmount(0)).toBe('±¥0');
  });
});

describe('summarizeSalaryPreview（确认弹窗文案）', () => {
  const preview: SalaryPreview = {
    effectiveMonth: '2027-01',
    baseBefore: 5000,
    baseAfter: 6000,
    baseDelta: 1000,
    currentItems: [
      { itemCode: 'base', itemName: '基本工资', amount: 5000 },
      { itemCode: 'meal', itemName: '餐补', amount: 220 },
    ],
    projectedItems: [
      { itemCode: 'base', itemName: '基本工资', amount: 6000 },
      { itemCode: 'meal', itemName: '餐补', amount: 220 },
    ],
    currentTotal: 5220,
    projectedTotal: 6220,
    delta: 1000,
    changed: true,
  };

  it('标题区分是否改动', () => {
    expect(summarizeSalaryPreview(preview).title).toBe('确认修改基本工资？');
    expect(summarizeSalaryPreview({ ...preview, changed: false }).title).toBe('基本工资未变化');
  });

  it('文案含生效月、前后基本工资、构成逐项与合计差额', () => {
    const { lines } = summarizeSalaryPreview(preview);
    const text = lines.join('\n');
    expect(text).toContain('2027-01');
    expect(text).toContain('¥5,000');
    expect(text).toContain('¥6,000');
    expect(text).toContain('餐补');
    expect(text).toContain('+¥1,000');
  });
});

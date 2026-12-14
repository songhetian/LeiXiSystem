import {
  buildSalaryPreview,
  SalaryItemLike,
} from './salary-preview';

/**
 * HR 改薪前的「当前构成 + 改动前后对比」纯函数口径。
 * 零框架依赖：service 只负责从库里取员工薪资/最近工资条，组装交给这里。
 */
describe('buildSalaryPreview（薪资改动前后对比）', () => {
  const items: SalaryItemLike[] = [
    { itemCode: 'base', itemName: '基本工资', amount: 5000 },
    { itemCode: 'meal', itemName: '餐补', amount: 220 },
    { itemCode: 'bonus_full', itemName: '全勤奖', amount: 200 },
    { itemCode: 'social_pension', itemName: '养老保险', amount: -400 },
  ];

  it('按新基本工资替换 base 项并重算合计，其它项保持不变', () => {
    const result = buildSalaryPreview({
      currentSalary: 5000,
      effectiveSalary: 5000,
      items,
      newSalary: 8000,
      effectiveMonth: '2027-01',
    });
    expect(result.currentTotal).toBe(5020); // 5000+220+200-400
    expect(result.projectedTotal).toBe(8020); // 8000+220+200-400
    expect(result.delta).toBe(3000);
    expect(result.baseDelta).toBe(3000);
  });

  it('生效工资优先于员工当前 salary 作为「改动前」口径（改薪次月生效场景）', () => {
    const result = buildSalaryPreview({
      currentSalary: 8000, // 员工表当前值已是上次改后的
      effectiveSalary: 5000, // 但计薪月实际生效仍是 5000
      items,
      newSalary: 6000,
      effectiveMonth: '2027-02',
    });
    expect(result.baseBefore).toBe(5000);
    expect(result.baseDelta).toBe(1000);
    expect(result.projectedTotal).toBe(6020);
  });

  it('新薪资等于生效工资时 delta 为 0（无实际变动）', () => {
    const result = buildSalaryPreview({
      currentSalary: 5000,
      effectiveSalary: 5000,
      items,
      newSalary: 5000,
      effectiveMonth: '2027-01',
    });
    expect(result.delta).toBe(0);
    expect(result.changed).toBe(false);
  });

  it('工资条中无 base 项时，仍按传入薪资补一条 base 参与对比', () => {
    const result = buildSalaryPreview({
      currentSalary: 5000,
      effectiveSalary: null,
      items: [{ itemCode: 'meal', itemName: '餐补', amount: 220 }],
      newSalary: 5500,
      effectiveMonth: '2027-01',
    });
    expect(result.baseBefore).toBe(5000);
    expect(result.currentItems.some((i) => i.itemCode === 'base')).toBe(true);
    expect(result.projectedTotal).toBe(5720); // 5500+220
  });

  it('空构成时退化为纯基本工资对比，不产生 NaN', () => {
    const result = buildSalaryPreview({
      currentSalary: 3800,
      effectiveSalary: null,
      items: [],
      newSalary: 5000,
      effectiveMonth: '2027-01',
    });
    expect(result.currentTotal).toBe(3800);
    expect(result.projectedTotal).toBe(5000);
    expect(result.delta).toBe(1200);
    expect(Number.isNaN(result.delta)).toBe(false);
  });
});

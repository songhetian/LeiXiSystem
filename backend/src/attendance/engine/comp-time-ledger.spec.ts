import {
  aggregateCompTimeBySource,
  parseCashableSources,
  planCompTimeDeduction,
} from './comp-time-ledger';

describe('comp-time-ledger · 调休来源分账（ADR-0044）', () => {
  it('按来源聚合入账与扣减，兼容历史无 source 的加班转调休/请假扣减', () => {
    const balances = aggregateCompTimeBySource([
      // 历史加班转调休（无 source）→ 归入 overtime
      { changeType: 'conversion', amount: 1, referenceType: 'overtime_record' },
      // 手工发放
      { changeType: 'adjustment', amount: 0.5, source: 'manual' },
      // 请假扣减按来源拆分
      {
        changeType: 'deduction',
        amount: 0.75,
        referenceType: 'leave_record',
        sourceBreakdown: { overtime: 0.5, manual: 0.25 },
      },
    ]);

    const bySource = Object.fromEntries(balances.map((b) => [b.source, b]));
    expect(bySource.overtime).toMatchObject({ accruedDays: 1, usedDays: 0.5, balanceDays: 0.5 });
    expect(bySource.manual).toMatchObject({ accruedDays: 0.5, usedDays: 0.25, balanceDays: 0.25 });
    expect(bySource.conversion).toMatchObject({ balanceDays: 0 });
  });

  it('请假驳回/撤回按原拆分明细退回（冲减 used，不重复计入 accrued）', () => {
    const balances = aggregateCompTimeBySource([
      { changeType: 'conversion', amount: 1, source: 'overtime' },
      { changeType: 'adjustment', amount: 1, source: 'manual' },
      {
        changeType: 'deduction',
        amount: 1.5,
        referenceType: 'leave_record',
        sourceBreakdown: { overtime: 1, manual: 0.5 },
      },
      {
        changeType: 'addition',
        amount: 1.5,
        referenceType: 'leave_record',
        sourceBreakdown: { overtime: 1, manual: 0.5 },
      },
    ]);

    const bySource = Object.fromEntries(balances.map((b) => [b.source, b]));
    expect(bySource.overtime).toMatchObject({ accruedDays: 1, usedDays: 0, balanceDays: 1 });
    expect(bySource.manual).toMatchObject({ accruedDays: 1, usedDays: 0, balanceDays: 1 });
  });

  it('扣减顺序固定为 overtime → conversion → reward → manual → other，不足返回 shortage', () => {
    const balances = aggregateCompTimeBySource([
      { changeType: 'conversion', amount: 1, source: 'overtime' },
      { changeType: 'adjustment', amount: 1, source: 'manual' },
      { changeType: 'adjustment', amount: 1, source: 'reward' },
    ]);

    const plan = planCompTimeDeduction(balances, 2.5);

    expect(plan.breakdown).toEqual({ overtime: 1, reward: 1, manual: 0.5 });
    expect(plan.consumedDays).toBe(2.5);
    expect(plan.shortageDays).toBe(0);

    const shortage = planCompTimeDeduction(balances, 5);
    expect(shortage.shortageDays).toBe(2);
  });

  it('可折现来源配置：默认仅 overtime；支持逗号分隔扩展', () => {
    expect(parseCashableSources(null)).toEqual(['overtime']);
    expect(parseCashableSources('')).toEqual(['overtime']);
    expect(parseCashableSources('overtime,conversion')).toEqual(['overtime', 'conversion']);
    expect(parseCashableSources('unknown')).toEqual(['overtime']);
  });
});

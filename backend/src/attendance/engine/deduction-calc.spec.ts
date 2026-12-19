import { calcDeductions, toCents, unpaidLeaveDaysOf, type DeductionRuleLike } from './deduction-calc';

function rule(overrides: Partial<DeductionRuleLike>): DeductionRuleLike {
  return {
    id: 1,
    name: '迟到固定扣款',
    type: 'late',
    method: 'amount',
    amount: 20,
    percentage: null,
    multiplier: null,
    leaveType: null,
    enabled: true,
    ...overrides,
  };
}

const baseFact = {
  lateCount: 3,
  earlyCount: 1,
  absentDays: 0,
  unpaidLeaveDays: 0,
  monthlySalary: 21750, // 日工资 = 1000 元
};

describe('calcDeductions', () => {
  it('固定金额：每次扣固定值 × 次数', () => {
    const r = calcDeductions(baseFact, [rule({})]);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].occurrences).toBe(3);
    expect(r.total).toBe(60);
  });

  it('按日工资百分比：迟到 3 次 × 日工资 1000 × 10% = 300', () => {
    const r = calcDeductions(baseFact, [rule({ method: 'percentage', percentage: 10, amount: null })]);
    expect(r.total).toBe(300);
  });

  it('按日工资倍数：早退 1 次 × 日工资 1000 × 0.5 = 500', () => {
    const r = calcDeductions(baseFact, [
      rule({ type: 'early', method: 'multiplier', multiplier: 0.5, amount: null }),
    ]);
    expect(r.total).toBe(500);
  });

  it('未配置月薪时百分比/倍数类规则不扣款（而不是按 0 元算成全额）', () => {
    const r = calcDeductions({ ...baseFact, monthlySalary: 0 }, [
      rule({ method: 'percentage', percentage: 10, amount: null }),
    ]);
    expect(r.total).toBe(0);
    expect(r.hits).toHaveLength(0);
  });

  it('缺勤按天累计，半天也能算', () => {
    const r = calcDeductions(
      { ...baseFact, absentDays: 1.5 },
      [rule({ type: 'absent', method: 'amount', amount: 200 })],
    );
    expect(r.total).toBe(300);
  });

  it('请假只对无薪假扣款，有薪假不扣', () => {
    const noUnpaid = calcDeductions({ ...baseFact, unpaidLeaveDays: 0 }, [
      rule({ type: 'leave', method: 'amount', amount: 100 }),
    ]);
    expect(noUnpaid.total).toBe(0);

    const withUnpaid = calcDeductions({ ...baseFact, unpaidLeaveDays: 2 }, [
      rule({ type: 'leave', method: 'amount', amount: 100 }),
    ]);
    expect(withUnpaid.total).toBe(200);
  });

  it('停用规则、未知类型不参与计算', () => {
    const r = calcDeductions(baseFact, [
      rule({ id: 1, enabled: false }),
      rule({ id: 2, type: 'unknown' }),
    ]);
    expect(r.total).toBe(0);
    expect(r.hits).toHaveLength(0);
  });

  it('多条规则并列累加，金额按分取整不产生浮点误差', () => {
    const r = calcDeductions({ ...baseFact, monthlySalary: 10000 }, [
      rule({ id: 1, method: 'amount', amount: 0.1 }),
      rule({ id: 2, method: 'percentage', percentage: 33.33, amount: null }),
    ]);
    // 0.1 × 3 = 0.3；日工资 459.77 × 33.33% × 3 = 459.72
    expect(r.total).toBeCloseTo(0.3 + 459.72, 2);
    expect(r.hits).toHaveLength(2);
  });

  it('无迟到早退等事实时不产生扣款明细', () => {
    const r = calcDeductions(
      { lateCount: 0, earlyCount: 0, absentDays: 0, unpaidLeaveDays: 0, monthlySalary: 10000 },
      [rule({})],
    );
    expect(r).toEqual({ total: 0, hits: [] });
  });
});

describe('unpaidLeaveDaysOf', () => {
  it('480 分钟 = 1 天，240 分钟 = 0.5 天', () => {
    expect(unpaidLeaveDaysOf(480)).toBe(1);
    expect(unpaidLeaveDaysOf(240)).toBe(0.5);
    expect(unpaidLeaveDaysOf(0)).toBe(0);
    expect(unpaidLeaveDaysOf(-10)).toBe(0);
  });

  it('不足 1 分钟折算为 0 天；Infinity / NaN 归 0', () => {
    expect(unpaidLeaveDaysOf(1)).toBe(0);
    expect(unpaidLeaveDaysOf(720)).toBe(1.5);
    expect(unpaidLeaveDaysOf(Number.POSITIVE_INFINITY)).toBe(0);
    expect(unpaidLeaveDaysOf(Number.NaN)).toBe(0);
  });
});

describe('calcDeductions — 边界 / 极限 / 防护', () => {
  it('固定金额按分四舍五入：1.005 元应为 1.01 元而非 1.00', () => {
    const r = calcDeductions({ ...baseFact, lateCount: 1 }, [
      rule({ amount: 1.005 }),
    ]);
    expect(r.total).toBe(1.01);
    expect(toCents(1.005)).toBe(101);
  });

  it('缺勤天数 Infinity / NaN 不产生扣款；月薪 Infinity 不产生 Infinity', () => {
    const infAbsent = calcDeductions(
      { ...baseFact, absentDays: Number.POSITIVE_INFINITY },
      [rule({ type: 'absent', amount: 20 })],
    );
    expect(infAbsent).toEqual({ total: 0, hits: [] });

    const nanFact = calcDeductions(
      {
        lateCount: Number.NaN,
        earlyCount: Number.NEGATIVE_INFINITY,
        absentDays: Number.NaN,
        unpaidLeaveDays: Number.NaN,
        monthlySalary: Number.POSITIVE_INFINITY,
      },
      [
        rule({ type: 'late', method: 'percentage', percentage: 10, amount: null }),
        rule({ id: 2, type: 'early', method: 'multiplier', multiplier: 0.5, amount: null }),
        rule({ id: 3, type: 'absent', amount: 20 }),
      ],
    );
    expect(nanFact).toEqual({ total: 0, hits: [] });
  });

  it('负次数 / 负金额 / 负比例 / 负倍数规则不扣款', () => {
    const r = calcDeductions({ ...baseFact, lateCount: -3, earlyCount: -1 }, [
      rule({ type: 'late', amount: -20 }),
      rule({ id: 2, type: 'early', method: 'percentage', percentage: -10, amount: null }),
      rule({ id: 3, type: 'early', method: 'multiplier', multiplier: -0.5, amount: null }),
    ]);
    expect(r).toEqual({ total: 0, hits: [] });
  });

  it('负月薪时百分比/倍数规则不扣款（避免负数×负比例变成奖励）', () => {
    const r = calcDeductions({ ...baseFact, monthlySalary: -21750 }, [
      rule({ method: 'percentage', percentage: 10, amount: null }),
    ]);
    expect(r).toEqual({ total: 0, hits: [] });
  });

  it('未知扣款方式 / 禁用规则 / 未配置阈值均跳过', () => {
    const r = calcDeductions(baseFact, [
      rule({ method: 'unknown' as any }),
      rule({ id: 2, enabled: false }),
      rule({ id: 3, type: 'absent' }),
    ]);
    expect(r).toEqual({ total: 0, hits: [] });
  });

  it('小数次数（半天缺勤）按比例计算并四舍五入到分', () => {
    const r = calcDeductions(
      { ...baseFact, lateCount: 0, earlyCount: 0, absentDays: 0.5 },
      [rule({ type: 'absent', amount: 20 })],
    );
    expect(r.total).toBe(10);
    expect(r.hits[0].occurrences).toBe(0.5);
  });
});

// 社保计算引擎用例（TDD：先红后绿）
//
// 口径依据：schema.prisma「社保公积金」注释 —— 参考钉钉智能薪酬，
// 按城市建参保方案（险种比例/基数上下限），员工申报缴费基数；
// 工伤、生育个人不缴费（方案数据里 personal 为 0，引擎不特判）。

import { computeInsuranceAmounts } from './social-insurance';

/** 演示方案（与 seed-demo-attendance 的 demoRates 同构） */
const demoRates = {
  pension: { company: 16, personal: 8 },
  medical: { company: 8, personal: 2 },
  unemployment: { company: 0.5, personal: 0.5 },
  injury: { company: 0.4, personal: 0 },
  maternity: { company: 0.8, personal: 0 },
  housing_fund: { company: 12, personal: 12 },
};

describe('computeInsuranceAmounts — 社保金额计算', () => {
  it('基数在上下限内：各险种金额 = 基数 × 比例，个人合计 = 分项定点累加', () => {
    const r = computeInsuranceAmounts(demoRates, 5000, 4000, 20000);

    expect(r.effectiveBase).toBe(5000);
    // 5000 × 8% = 400；× 2% = 100；× 0.5% = 25；× 12% = 600
    expect(r.amounts.pension.personal).toBe(400);
    expect(r.amounts.medical.personal).toBe(100);
    expect(r.amounts.unemployment.personal).toBe(25);
    expect(r.amounts.housing_fund.personal).toBe(600);
    // 工伤 / 生育个人不缴费
    expect(r.amounts.injury.personal).toBe(0);
    expect(r.amounts.maternity.personal).toBe(0);
    // 400 + 100 + 25 + 0 + 0 + 600 = 1125
    expect(r.personalTotal).toBe(1125);
    // 单位侧用于报表：pension 16% = 800
    expect(r.amounts.pension.company).toBe(800);
  });

  it('申报基数低于下限：按下限计（钉钉限缴口径）', () => {
    const r = computeInsuranceAmounts(demoRates, 3000, 4000, 20000);
    expect(r.effectiveBase).toBe(4000);
    // 4000 × 8% = 320
    expect(r.amounts.pension.personal).toBe(320);
    expect(r.personalTotal).toBe(900); // 320+80+20+0+0+480
  });

  it('申报基数高于上限：按上限计', () => {
    const r = computeInsuranceAmounts(demoRates, 30000, 4000, 20000);
    expect(r.effectiveBase).toBe(20000);
    // 20000 × 12% = 2400
    expect(r.amounts.housing_fund.personal).toBe(2400);
  });

  it('比例带小数（0.5%）：整数分运算不丢分（4000 × 0.5% = 20 元整）', () => {
    const r = computeInsuranceAmounts(demoRates, 4033, 4000, 20000);
    // 4033 × 0.5% = 20.165 → 20.17（四舍五入到分）
    expect(r.amounts.unemployment.personal).toBe(20.17);
  });

  it('rates 结构异常 / 空表：返回全 0，不抛错（扣 0 对员工有利，不拖垮算薪）', () => {
    expect(computeInsuranceAmounts(null as any, 5000, 0, 0).personalTotal).toBe(0);
    expect(computeInsuranceAmounts({} as any, 5000, 0, 0).personalTotal).toBe(0);
    expect(computeInsuranceAmounts({ broken: 'x' } as any, 5000, 0, 0).personalTotal).toBe(0);
  });

  it('基数非法（NaN/负数）：按 0 计，不产生负扣款', () => {
    const r = computeInsuranceAmounts(demoRates, NaN, 0, 0);
    expect(r.effectiveBase).toBe(0);
    expect(r.personalTotal).toBe(0);
    const r2 = computeInsuranceAmounts(demoRates, -100, 0, 0);
    expect(r2.effectiveBase).toBe(0);
    expect(r2.personalTotal).toBe(0);
  });
});

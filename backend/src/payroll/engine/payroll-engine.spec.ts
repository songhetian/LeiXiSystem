import {
  calculatePayroll,
  assertPayrollBalanced,
  performanceBonusForRating,
  RATING_BONUS_COEFFICIENT,
  PayrollItem,
  AttendanceSnapshot,
  PayrollConfig,
} from './payroll-engine';
// 金额定点工具已下沉到 common，本文件只验证算薪规则本身
import { round2, toCents, sumCents } from '../../common/money.util';

describe('assertPayrollBalanced — 明细定点累加对账', () => {
  it('明细定点累加等于批次总额时通过（含浮点漂移场景）', () => {
    expect(() => assertPayrollBalanced([0.1, 0.2], 0.3)).not.toThrow();
    expect(() => assertPayrollBalanced([], 0)).not.toThrow();
    expect(() => assertPayrollBalanced([5000, -100.005], 4899.99)).not.toThrow();
  });

  it('明细定点累加与批次总额不等时抛错（漏项或漂移未收敛）', () => {
    expect(() => assertPayrollBalanced([1.005], 1)).toThrow(/算薪对账失败/);
    expect(() => assertPayrollBalanced([100, 200], 400)).toThrow(/算薪对账失败/);
  });
});

describe('calculatePayroll — 精度验证', () => {
  const defaultConfig = {
    fullAttendanceBonus: 200,
    mealAllowancePerDay: 10,
  };

  it('全勤时薪资计算正确', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000 },
      {
        workDays: 22,
        scheduledDays: 22,
        absentDays: 0,
        lateCount: 0,
        earlyCount: 0,
        noLeave: true,
        overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
        socialInsurance: 500,
      },
      defaultConfig,
    );
    expect(result.total).toBe(4920);
  });

  it('社保按员工参保情况注入：未参保（socialInsurance 缺省）不产生社保项，不再一刀切扣固定额', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000 },
      {
        workDays: 22,
        scheduledDays: 22,
        absentDays: 0,
        lateCount: 0,
        earlyCount: 0,
        noLeave: true,
        overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
      },
      defaultConfig,
    );
    expect(result.items.find((i) => i.code === 'social')).toBeUndefined();
    // 5000 + 全勤 200 + 餐补 220 = 5420，没有社保扣款
    expect(result.total).toBe(5420);
  });

  it('社保个人承担按参保记录注入（金额来自社保引擎，正数进负项）', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000 },
      {
        workDays: 22,
        scheduledDays: 22,
        absentDays: 0,
        lateCount: 0,
        earlyCount: 0,
        noLeave: true,
        overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
        socialInsurance: 1125,
      },
      defaultConfig,
    );
    const item = result.items.find((i) => i.code === 'social');
    expect(item?.name).toBe('社保代扣');
    expect(item?.amount).toBe(-1125);
  });

  it('total 恒等于明细的定点累加（不因浮点漂移而偏离）', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 8333.33 },
      {
        workDays: 21,
        scheduledDays: 23,
        absentDays: 2,
        lateCount: 3,
        earlyCount: 2,
        noLeave: false,
        overtimeHours: { weekday: 7, weekend: 2, holiday: 1 },
      },
      { ...defaultConfig, lateDeductionPerTime: 33.33, earlyDeductionPerTime: 16.67 },
    );
    const itemsCents = sumCents(result.items.map((i) => i.amount));
    expect(toCents(result.total)).toBe(itemsCents);
    expect(round2(result.total)).toBe(result.total);
    expect(() => assertPayrollBalanced(result.items.map((i) => i.amount), result.total)).not.toThrow();
  });

  it('缺勤时基本工资不变，缺勤扣款单独列出', () => {
    const result = calculatePayroll(
      { name: '李四', basicSalary: 3000 },
      {
        workDays: 15,
        scheduledDays: 22,
        absentDays: 7,
        lateCount: 0,
        earlyCount: 0,
        noLeave: false,
        overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
      },
      defaultConfig,
    );
    const baseItem = result.items.find((i: PayrollItem) => i.code === 'base');
    expect(baseItem!.amount).toBe(3000);
    const absentItem = result.items.find((i: PayrollItem) => i.code === 'absent');
    expect(absentItem).toBeDefined();
    expect(absentItem!.amount).toBeLessThan(0);
  });
});

describe('calculatePayroll — 早退扣款逻辑', () => {
  const configWithDeduction: PayrollConfig = {
    fullAttendanceBonus: 200,
    mealAllowancePerDay: 10,
    lateDeductionPerTime: 50,
    earlyDeductionPerTime: 50,
  };

  const baseSnapshot: AttendanceSnapshot = {
    workDays: 22,
    scheduledDays: 22,
    absentDays: 0,
    lateCount: 0,
    earlyCount: 0,
    noLeave: true,
    overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
  };

  it('有早退则无全勤奖', () => {
    const result = calculatePayroll(
      { name: '王五', basicSalary: 5000 },
      { ...baseSnapshot, earlyCount: 1 },
      configWithDeduction,
    );
    const bonusItem = result.items.find((i: PayrollItem) => i.code === 'bonus');
    expect(bonusItem).toBeUndefined();
  });

  it('早退扣款计算正确', () => {
    const result = calculatePayroll(
      { name: '赵六', basicSalary: 5000 },
      { ...baseSnapshot, earlyCount: 2 },
      configWithDeduction,
    );
    const earlyDeductItem = result.items.find((i: PayrollItem) => i.code === 'earlyDeduct');
    expect(earlyDeductItem).toBeDefined();
    expect(earlyDeductItem!.amount).toBe(-100);
  });

  it('同时有迟到和早退时叠加扣款', () => {
    const result = calculatePayroll(
      { name: '孙七', basicSalary: 5000 },
      { ...baseSnapshot, lateCount: 2, earlyCount: 3 },
      configWithDeduction,
    );
    const lateDeductItem = result.items.find((i: PayrollItem) => i.code === 'lateDeduct');
    const earlyDeductItem = result.items.find((i: PayrollItem) => i.code === 'earlyDeduct');
    const bonusItem = result.items.find((i: PayrollItem) => i.code === 'bonus');
    expect(lateDeductItem!.amount).toBe(-100);
    expect(earlyDeductItem!.amount).toBe(-150);
    expect(bonusItem).toBeUndefined();
  });

  it('未配置扣款时不产生扣款项目', () => {
    const configWithoutDeduction: PayrollConfig = {
      fullAttendanceBonus: 200,
      mealAllowancePerDay: 10,
    };
    const result = calculatePayroll(
      { name: '周八', basicSalary: 5000 },
      { ...baseSnapshot, earlyCount: 2, lateCount: 1 },
      configWithoutDeduction,
    );
    const lateDeductItem = result.items.find((i: PayrollItem) => i.code === 'lateDeduct');
    const earlyDeductItem = result.items.find((i: PayrollItem) => i.code === 'earlyDeduct');
    expect(lateDeductItem).toBeUndefined();
    expect(earlyDeductItem).toBeUndefined();
    const bonusItem = result.items.find((i: PayrollItem) => i.code === 'bonus');
    expect(bonusItem).toBeUndefined();
  });

  it('早退次数为0时不产生早退扣款', () => {
    const result = calculatePayroll(
      { name: '吴九', basicSalary: 5000 },
      { ...baseSnapshot, earlyCount: 0 },
      configWithDeduction,
    );
    const earlyDeductItem = result.items.find((i: PayrollItem) => i.code === 'earlyDeduct');
    expect(earlyDeductItem).toBeUndefined();
  });
});

describe('绩效奖金：等级 × 系数（正式规则）', () => {
  const baseConfig: PayrollConfig = {
    fullAttendanceBonus: 200,
    mealAllowancePerDay: 10,
    performanceBonusBase: 800,
  };
  const snapshot: AttendanceSnapshot = {
    workDays: 21,
    scheduledDays: 21,
    absentDays: 0,
    lateCount: 0,
    earlyCount: 0,
    noLeave: true,
    overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
  };

  it('系数表口径：S1.5 / A1.2 / B1.0 / C0.7 / D0.4', () => {
    expect(RATING_BONUS_COEFFICIENT).toEqual({ S: 1.5, A: 1.2, B: 1.0, C: 0.7, D: 0.4 });
  });

  it('各等级按 基准 × 系数 定点计算', () => {
    expect(performanceBonusForRating(800, 'S')).toBe(1200);
    expect(performanceBonusForRating(800, 'A')).toBe(960);
    expect(performanceBonusForRating(800, 'B')).toBe(800);
    expect(performanceBonusForRating(800, 'C')).toBe(560);
    expect(performanceBonusForRating(800, 'D')).toBe(320);
  });

  it('算薪时把绩效奖金作为独立薪资项写入（code=performanceBonus）', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000, performanceRating: 'A' },
      snapshot,
      baseConfig,
    );
    const item = result.items.find((i) => i.code === 'performanceBonus');
    expect(item?.name).toBe('绩效奖金');
    expect(item?.amount).toBe(960);
  });

  it('基准为 0 时不产生绩效奖金项（默认关闭，不破坏历史）', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000, performanceRating: 'A' },
      snapshot,
      { ...baseConfig, performanceBonusBase: 0 },
    );
    expect(result.items.find((i) => i.code === 'performanceBonus')).toBeUndefined();
  });

  it('无有效绩效等级时不发绩效奖（避免无数据也拿满额）', () => {
    expect(performanceBonusForRating(800, null)).toBe(0);
    expect(performanceBonusForRating(800, 'X' as any)).toBe(0);
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000, performanceRating: null },
      snapshot,
      baseConfig,
    );
    expect(result.items.find((i) => i.code === 'performanceBonus')).toBeUndefined();
  });

  it('绩效奖金参与定点合计，total 恒等于明细累加', () => {
    const result = calculatePayroll(
      { name: '张三', basicSalary: 5000, performanceRating: 'S' },
      snapshot,
      baseConfig,
    );
    // total 是元，明细累加也按元（float 相加在本例恰为整数，避免引入 fromCents）
    expect(result.total).toBe(result.items.reduce((s, i) => s + i.amount, 0));
  });
});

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

describe('calculatePayroll — 加班费倍率可配置（ADR-0043）', () => {
  const baseCfg = { fullAttendanceBonus: 200, mealAllowancePerDay: 10 };

  it('默认倍率 1.5 / 2 / 3', () => {
    const r = calculatePayroll(
      { name: '张三', basicSalary: 8700 },
      { workDays: 21, scheduledDays: 21, absentDays: 0, lateCount: 0, earlyCount: 0, noLeave: true,
        overtimeHours: { weekday: 8, weekend: 0, holiday: 0 } },
      baseCfg,
    );
    // 小时基数 = 8700 / 21.75 / 8 = 50；平日 8h × 1.5 × 50 = 600
    expect(r.items.find((i) => i.code === 'overtime')?.amount).toBe(600);
  });

  it('倍率设为 1 时加班费 = 正常工资（小时基数 × 小时）', () => {
    const r = calculatePayroll(
      { name: '张三', basicSalary: 8700 },
      { workDays: 21, scheduledDays: 21, absentDays: 0, lateCount: 0, earlyCount: 0, noLeave: true,
        overtimeHours: { weekday: 8, weekend: 0, holiday: 0 } },
      { ...baseCfg, overtimeRates: { weekday: 1, weekend: 1, holiday: 1 } },
    );
    expect(r.items.find((i) => i.code === 'overtime')?.amount).toBe(400);
  });

  it('倍率设为 0 时不产生加班费项', () => {
    const r = calculatePayroll(
      { name: '张三', basicSalary: 8700 },
      { workDays: 21, scheduledDays: 21, absentDays: 0, lateCount: 0, earlyCount: 0, noLeave: true,
        overtimeHours: { weekday: 8, weekend: 4, holiday: 2 } },
      { ...baseCfg, overtimeRates: { weekday: 0, weekend: 0, holiday: 0 } },
    );
    expect(r.items.find((i) => i.code === 'overtime')).toBeUndefined();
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

describe('calculatePayroll — 边界 / 极限 / 防护', () => {
  const zeroCfg: PayrollConfig = { fullAttendanceBonus: 0, mealAllowancePerDay: 0 };
  const zeroSnapshot: AttendanceSnapshot = {
    workDays: 0,
    scheduledDays: 0,
    absentDays: 0,
    lateCount: 0,
    earlyCount: 0,
    noLeave: true,
    overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
  };

  it('全 0 输入只产生基本工资项，合计为 0', () => {
    const result = calculatePayroll({ name: '零', basicSalary: 0 }, zeroSnapshot, zeroCfg);
    expect(result.items).toEqual([{ code: 'base', name: '基本工资', amount: 0 }]);
    expect(result.total).toBe(0);
  });

  it('负基本工资保留负项且不产生 NaN，合计仍等于明细定点累加', () => {
    const result = calculatePayroll(
      { name: '负', basicSalary: -1000 },
      { ...zeroSnapshot, workDays: 21 },
      { fullAttendanceBonus: 0, mealAllowancePerDay: 10 },
    );
    expect(result.items.find((i) => i.code === 'base')?.amount).toBe(-1000);
    expect(Number.isFinite(result.total)).toBe(true);
    expect(toCents(result.total)).toBe(sumCents(result.items.map((i) => i.amount)));
  });

  it('极大基本工资（1e21）不产生 NaN/Infinity，明细与合计均为有限数', () => {
    const result = calculatePayroll(
      { name: '巨富', basicSalary: 1e21 },
      { ...zeroSnapshot, scheduledDays: 22, absentDays: 1, workDays: 21, overtimeHours: { weekday: 1, weekend: 0, holiday: 0 } },
      { fullAttendanceBonus: 200, mealAllowancePerDay: 10 },
    );
    expect(Number.isFinite(result.total)).toBe(true);
    expect(result.total).toBeGreaterThan(0);
    for (const item of result.items) {
      expect(Number.isFinite(item.amount)).toBe(true);
    }
    expect(result.items.find((i) => i.code === 'base')?.amount).toBeGreaterThan(0);
  });

  it('缺勤 100%（缺勤天数 = 应出勤天数）扣完全部基本工资且无全勤奖', () => {
    const result = calculatePayroll(
      { name: '全勤缺', basicSalary: 5000 },
      {
        ...zeroSnapshot,
        scheduledDays: 22,
        absentDays: 22,
        workDays: 0,
      },
      { fullAttendanceBonus: 200, mealAllowancePerDay: 10 },
    );
    expect(result.items.find((i) => i.code === 'absent')?.amount).toBe(-5000);
    expect(result.items.find((i) => i.code === 'bonus')).toBeUndefined();
    expect(result.items.find((i) => i.code === 'meal')).toBeUndefined();
    expect(result.total).toBe(0);
  });

  it('应出勤天数为 0 且存在缺勤天数时不做除零：不产生缺勤扣款项，也不产生 NaN', () => {
    const result = calculatePayroll(
      { name: '脏数据', basicSalary: 5000 },
      { ...zeroSnapshot, scheduledDays: 0, absentDays: 2 },
      { fullAttendanceBonus: 200, mealAllowancePerDay: 0 },
    );
    expect(result.items.find((i) => i.code === 'absent')).toBeUndefined();
    expect(result.items.find((i) => i.code === 'bonus')).toBeUndefined();
    expect(Number.isFinite(result.total)).toBe(true);
    expect(result.items.every((i) => Number.isFinite(i.amount))).toBe(true);
  });

  it('全勤奖边界：无薪假（noLeave=false）即使无迟到早退缺勤也取消全勤奖', () => {
    const cfg: PayrollConfig = { fullAttendanceBonus: 200, mealAllowancePerDay: 10 };
    const withUnpaidLeave = calculatePayroll(
      { name: '有假', basicSalary: 5000 },
      { ...zeroSnapshot, scheduledDays: 22, workDays: 21, noLeave: false },
      cfg,
    );
    expect(withUnpaidLeave.items.find((i) => i.code === 'bonus')).toBeUndefined();

    const full = calculatePayroll(
      { name: '全勤', basicSalary: 5000 },
      { ...zeroSnapshot, scheduledDays: 22, workDays: 22, noLeave: true },
      cfg,
    );
    expect(full.items.find((i) => i.code === 'bonus')?.amount).toBe(200);
  });

  it('全勤奖配置为 0 时不产生全勤奖项', () => {
    const result = calculatePayroll(
      { name: '无奖', basicSalary: 5000 },
      { ...zeroSnapshot, scheduledDays: 22, workDays: 22 },
      zeroCfg,
    );
    expect(result.items.find((i) => i.code === 'bonus')).toBeUndefined();
  });

  it('加班倍率边界：倍率 5 时按 5 倍计，倍率 0 时不产生加班费项', () => {
    const base = { name: '倍率', basicSalary: 8700 };
    const snap: AttendanceSnapshot = {
      ...zeroSnapshot,
      scheduledDays: 21,
      workDays: 21,
      overtimeHours: { weekday: 8, weekend: 0, holiday: 0 },
    };
    // 小时基数 = 8700 / 21.75 / 8 = 50；8h × 5 = 2000
    const max = calculatePayroll(base, snap, {
      fullAttendanceBonus: 0,
      mealAllowancePerDay: 0,
      overtimeRates: { weekday: 5, weekend: 5, holiday: 5 },
    });
    expect(max.items.find((i) => i.code === 'overtime')?.amount).toBe(2000);

    const zero = calculatePayroll(base, snap, {
      fullAttendanceBonus: 0,
      mealAllowancePerDay: 0,
      overtimeRates: { weekday: 0, weekend: 0, holiday: 0 },
    });
    expect(zero.items.find((i) => i.code === 'overtime')).toBeUndefined();
  });

  it('加班小时为 0 时不产生加班费项（即便倍率 > 0）', () => {
    const result = calculatePayroll(
      { name: '无加班', basicSalary: 8700 },
      { ...zeroSnapshot, scheduledDays: 21, workDays: 21 },
      { fullAttendanceBonus: 0, mealAllowancePerDay: 0, overtimeRates: { weekday: 5, weekend: 5, holiday: 5 } },
    );
    expect(result.items.find((i) => i.code === 'overtime')).toBeUndefined();
  });

  it('绩效等级边界：大小写不匹配 / 空串 / 非字符串 / 未知等级均不发绩效奖', () => {
    expect(performanceBonusForRating(800, 's')).toBe(0);
    expect(performanceBonusForRating(800, '')).toBe(0);
    expect(performanceBonusForRating(800, '   ')).toBe(0);
    expect(performanceBonusForRating(800, 'SS')).toBe(0);
    expect(performanceBonusForRating(800, 1)).toBe(0);
    expect(performanceBonusForRating(800, undefined)).toBe(0);
    expect(performanceBonusForRating(800, { toString: () => 'S' })).toBe(0);
  });

  it('绩效奖金分精度：0.01 × 0.4 归 0；999.99 × 0.7 四舍五入到 699.99', () => {
    expect(performanceBonusForRating(0.01, 'D')).toBe(0);
    expect(performanceBonusForRating(999.99, 'C')).toBe(699.99);
  });

  it('加班费分精度：基本工资 10000 元平日加班 1 小时 = 86.21', () => {
    const result = calculatePayroll(
      { name: '精度', basicSalary: 10000 },
      { ...zeroSnapshot, scheduledDays: 22, workDays: 22, overtimeHours: { weekday: 1, weekend: 0, holiday: 0 } },
      zeroCfg,
    );
    // 10000 / 21.75 / 8 = 57.471264...；× 1.5 = 86.2068... → 86.21
    expect(result.items.find((i) => i.code === 'overtime')?.amount).toBe(86.21);
  });

  it('NaN / Infinity 输入不污染明细与合计，且不产生 0 元扣款/加班/奖金项', () => {
    const cfg: PayrollConfig = {
      fullAttendanceBonus: 200,
      mealAllowancePerDay: 10,
      lateDeductionPerTime: 50,
      earlyDeductionPerTime: 50,
      overtimeRates: { weekday: 1.5, weekend: 2, holiday: 3 },
    };
    const cases: Array<{ emp: { name: string; basicSalary: number }; snap: AttendanceSnapshot; cfg?: PayrollConfig }> = [
      { emp: { name: 'NaN薪', basicSalary: Number.NaN }, snap: { ...zeroSnapshot, scheduledDays: 22, workDays: 22 } },
      { emp: { name: 'Inf薪', basicSalary: Number.POSITIVE_INFINITY }, snap: { ...zeroSnapshot, scheduledDays: 22, workDays: 22 } },
      { emp: { name: 'NaN应出勤', basicSalary: 5000 }, snap: { ...zeroSnapshot, scheduledDays: Number.NaN, absentDays: 1 } },
      { emp: { name: 'Inf缺勤', basicSalary: 5000 }, snap: { ...zeroSnapshot, scheduledDays: 22, absentDays: Number.POSITIVE_INFINITY } },
      { emp: { name: 'Inf出勤', basicSalary: 5000 }, snap: { ...zeroSnapshot, scheduledDays: 22, workDays: Number.POSITIVE_INFINITY } },
      { emp: { name: 'Inf迟到', basicSalary: 5000 }, snap: { ...zeroSnapshot, scheduledDays: 22, workDays: 22, lateCount: Number.POSITIVE_INFINITY } },
      { emp: { name: 'NaN早退', basicSalary: 5000 }, snap: { ...zeroSnapshot, scheduledDays: 22, workDays: 22, earlyCount: Number.NaN } },
      {
        emp: { name: 'NaN加班', basicSalary: 8700 },
        snap: { ...zeroSnapshot, scheduledDays: 21, workDays: 21, overtimeHours: { weekday: Number.NaN, weekend: Number.POSITIVE_INFINITY, holiday: 0 } },
      },
      {
        emp: { name: 'NaN倍率', basicSalary: 8700 },
        snap: { ...zeroSnapshot, scheduledDays: 21, workDays: 21, overtimeHours: { weekday: 8, weekend: 0, holiday: 0 } },
        cfg: { ...cfg, overtimeRates: { weekday: Number.NaN, weekend: 2, holiday: 3 } },
      },
    ];

    for (const c of cases) {
      const result = calculatePayroll(c.emp, c.snap, c.cfg ?? cfg);
      expect(Number.isFinite(result.total)).toBe(true);
      for (const item of result.items) {
        expect(Number.isFinite(item.amount)).toBe(true);
        if (item.code !== 'base') {
          expect(item.amount).not.toBe(0);
        }
      }
    }
  });
});

describe('assertPayrollBalanced — 非有限值防护', () => {
  it('明细或合计含 NaN / Infinity 时抛对账失败，不得按 0 静默放过', () => {
    expect(() => assertPayrollBalanced([Number.NaN], 0)).toThrow(/算薪对账失败/);
    expect(() => assertPayrollBalanced([100], Number.NaN)).toThrow(/算薪对账失败/);
    expect(() => assertPayrollBalanced([Number.POSITIVE_INFINITY], 0)).toThrow(/算薪对账失败/);
    expect(() => assertPayrollBalanced([0], Number.NEGATIVE_INFINITY)).toThrow(/算薪对账失败/);
  });
});

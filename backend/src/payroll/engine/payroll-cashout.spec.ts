import { calculatePayroll } from './payroll-engine';

describe('payroll-engine · 调休折现（ADR-0044）', () => {
  const baseCfg = {
    fullAttendanceBonus: 0,
    mealAllowancePerDay: 0,
  };
  const baseEmp = { name: '张三', basicSalary: 21750 };

  it('离职调休折现金额 > 0 时生成独立薪资项 comp_time_cashout（调休折现）', () => {
    const result = calculatePayroll(
      baseEmp,
      {
        workDays: 10,
        scheduledDays: 22,
        absentDays: 0,
        lateCount: 0,
        earlyCount: 0,
        noLeave: true,
        overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
        compTimeCashout: 2000,
      },
      baseCfg,
    );

    const item = result.items.find((i) => i.code === 'comp_time_cashout');
    expect(item).toEqual({ code: 'comp_time_cashout', name: '调休折现', amount: 2000 });
    expect(result.total).toBe(23750);
  });

  it('无调休折现（0 / 缺省）时不产生该项', () => {
    const result = calculatePayroll(
      baseEmp,
      {
        workDays: 22,
        scheduledDays: 22,
        absentDays: 0,
        lateCount: 0,
        earlyCount: 0,
        noLeave: true,
        overtimeHours: { weekday: 0, weekend: 0, holiday: 0 },
        compTimeCashout: 0,
      },
      baseCfg,
    );
    expect(result.items.some((i) => i.code === 'comp_time_cashout')).toBe(false);
  });
});

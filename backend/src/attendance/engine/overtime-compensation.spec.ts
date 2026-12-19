import {
  calcCompTimeBalance,
  normalizeCompensation,
  splitOvertimeByCompensation,
  type OvertimeBucketRecord,
} from './overtime-compensation';

describe('补偿方式归一 normalizeCompensation', () => {
  it('显式 overtime_pay 保留', () => {
    expect(normalizeCompensation('overtime_pay')).toBe('overtime_pay');
  });

  it('未知/空值一律按转调休（多给假易核销，多给钱难追回）', () => {
    expect(normalizeCompensation(undefined)).toBe('comp_time');
    expect(normalizeCompensation(null)).toBe('comp_time');
    expect(normalizeCompensation('')).toBe('comp_time');
    expect(normalizeCompensation('bonus')).toBe('comp_time');
    // ADR-0043：保留待选是独立状态，不能被吞成转调休
    expect(normalizeCompensation('pending')).toBe('pending');
  });

  it('保留待选单独成桶，不计入转调休/转加班费（避免未决定就发钱或给假）', () => {
    const split = splitOvertimeByCompensation([
      { compensation: 'pending', hours: 3, dayType: 'weekday' },
      { compensation: 'pending', hours: 2, dayType: 'weekend' },
      { compensation: 'comp_time', hours: 1, dayType: 'weekday' },
      { compensation: 'overtime_pay', hours: 1.5, dayType: 'holiday' },
    ]);
    expect(split.pendingTotalHours).toBe(5);
    expect(split.pendingWeekdayHours).toBe(3);
    expect(split.pendingWeekendHours).toBe(2);
    expect(split.compTimeTotalHours).toBe(1);
    expect(split.overtimePayTotalHours).toBe(1.5);
    expect(
      split.compTimeTotalHours + split.overtimePayTotalHours + split.pendingTotalHours,
    ).toBe(7.5);
  });
});

describe('加班补偿分桶 splitOvertimeByCompensation', () => {
  const records: OvertimeBucketRecord[] = [
    { compensation: 'comp_time', hours: 2, dayType: 'weekday' },
    { compensation: 'comp_time', hours: 3.5, dayType: 'weekend' },
    { compensation: 'comp_time', hours: 1, dayType: 'holiday' },
    { compensation: 'overtime_pay', hours: 1.5, dayType: 'weekday' },
    { compensation: 'overtime_pay', hours: 4, dayType: 'weekend' },
    { compensation: 'overtime_pay', hours: 8, dayType: 'holiday' },
  ];

  it('按「补偿方式 × 日类型」交叉落桶', () => {
    const split = splitOvertimeByCompensation(records);
    expect(split).toMatchObject({
      compTimeWeekdayHours: 2,
      compTimeWeekendHours: 3.5,
      compTimeHolidayHours: 1,
      overtimePayWeekdayHours: 1.5,
      overtimePayWeekendHours: 4,
      overtimePayHolidayHours: 8,
    });
  });

  it('恒等式：转调休合计 + 转加班费合计 = 入参小时之和', () => {
    const split = splitOvertimeByCompensation(records);
    expect(split.compTimeTotalHours + split.overtimePayTotalHours).toBe(20);
  });

  it('多小数位累加不产生浮点尾巴', () => {
    const split = splitOvertimeByCompensation([
      { compensation: 'comp_time', hours: 0.1, dayType: 'weekday' },
      { compensation: 'comp_time', hours: 0.2, dayType: 'weekday' },
    ]);
    expect(split.compTimeWeekdayHours).toBe(0.3);
  });

  it('忽略 0/负数/NaN 小时（脏数据不放大成加班费）', () => {
    const split = splitOvertimeByCompensation([
      { compensation: 'comp_time', hours: 0, dayType: 'weekday' },
      { compensation: 'overtime_pay', hours: -2, dayType: 'weekday' },
      { compensation: 'overtime_pay', hours: Number.NaN, dayType: 'holiday' },
    ]);
    expect(split.compTimeTotalHours).toBe(0);
    expect(split.overtimePayTotalHours).toBe(0);
  });

  it('空入参返回全 0 分桶', () => {
    expect(splitOvertimeByCompensation([])).toMatchObject({
      compTimeTotalHours: 0,
      overtimePayTotalHours: 0,
    });
  });

  it('忽略 Infinity 小时与未知日类型，不产生 NaN/错桶', () => {
    const split = splitOvertimeByCompensation([
      { compensation: 'comp_time', hours: Number.POSITIVE_INFINITY, dayType: 'weekday' },
      { compensation: 'overtime_pay', hours: 2, dayType: 'unknown' as any },
      { compensation: 'pending', hours: 1, dayType: 'holiday' },
    ]);
    expect(split.compTimeTotalHours).toBe(0);
    expect(split.overtimePayTotalHours).toBe(0);
    expect(split.pendingTotalHours).toBe(1);
    expect(split.pendingHolidayHours).toBe(1);
  });

  it('100 笔 0.07 小时累加 = 7（无浮点尾巴）', () => {
    const split = splitOvertimeByCompensation(
      Array.from({ length: 100 }, () => ({
        compensation: 'comp_time',
        hours: 0.07,
        dayType: 'weekday' as const,
      })),
    );
    expect(split.compTimeWeekdayHours).toBe(7);
    expect(split.compTimeTotalHours).toBe(7);
  });

  it('补偿方式大小写不匹配按未知值归一为转调休', () => {
    expect(normalizeCompensation('OVERTIME_PAY')).toBe('comp_time');
  });
});

describe('调休余额推导 calcCompTimeBalance', () => {
  it('结余 = 已产生 − 已使用', () => {
    expect(calcCompTimeBalance(16, 4)).toEqual({ accruedHours: 16, usedHours: 4, balanceHours: 12 });
  });

  it('用超时为负值，不静默截断为 0（负余额必须被人事看见）', () => {
    expect(calcCompTimeBalance(2, 8).balanceHours).toBe(-6);
  });

  it('空值按 0，保留两位小数', () => {
    expect(calcCompTimeBalance(Number.NaN, 1.234)).toEqual({
      accruedHours: 0,
      usedHours: 1.23,
      balanceHours: -1.23,
    });
  });

  it('Infinity / -Infinity 输入收敛为 0，不返回 NaN 或 Infinity', () => {
    const result = calcCompTimeBalance(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
    expect(result).toEqual({ accruedHours: 0, usedHours: 0, balanceHours: 0 });
  });

  it('允许负结余，且小数保留两位', () => {
    expect(calcCompTimeBalance(0.125, 0)).toEqual({
      accruedHours: 0.13,
      usedHours: 0,
      balanceHours: 0.13,
    });
  });
});

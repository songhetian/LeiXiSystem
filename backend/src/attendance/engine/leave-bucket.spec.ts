import { bucketLeaveByType, monthBounds, prorateLeaveDays } from './leave-bucket';

describe('请假分桶 bucketLeaveByType', () => {
  const base = { vacationTypeId: 1, isPaid: false, unit: 'day' };

  it('同一类型多条合并成一行，分钟 = 天数 × 480', () => {
    const buckets = bucketLeaveByType([
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: 1 },
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: 0.5 },
    ]);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ vacationTypeCode: 'personal', days: 1.5, minutes: 720 });
  });

  it('无薪假计入 unpaidMinutes，有薪假不计入', () => {
    const buckets = bucketLeaveByType([
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: 1, isPaid: false },
      { ...base, vacationTypeCode: 'annual', vacationTypeName: '年假', days: 2, isPaid: true },
    ]);
    const personal = buckets.find((b) => b.vacationTypeCode === 'personal')!;
    const annual = buckets.find((b) => b.vacationTypeCode === 'annual')!;
    expect(personal.unpaidMinutes).toBe(480);
    expect(annual.unpaidMinutes).toBe(0);
  });

  it('按天倒序，天数相同按 code 升序，保证重复生成顺序稳定', () => {
    const buckets = bucketLeaveByType([
      { ...base, vacationTypeCode: 'b', vacationTypeName: 'B', days: 1 },
      { ...base, vacationTypeCode: 'a', vacationTypeName: 'A', days: 1 },
      { ...base, vacationTypeCode: 'c', vacationTypeName: 'C', days: 3 },
    ]);
    expect(buckets.map((b) => b.vacationTypeCode)).toEqual(['c', 'a', 'b']);
  });

  it('忽略 0 天与非法天数（避免生成空行）', () => {
    expect(
      bucketLeaveByType([
        { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: 0 },
        { ...base, vacationTypeCode: 'sick', vacationTypeName: '病假', days: Number.NaN },
      ]),
    ).toEqual([]);
  });

  it('类型 code 缺失时回落 unknown，名称回落 code', () => {
    const buckets = bucketLeaveByType([
      { ...base, vacationTypeCode: '', vacationTypeName: '', days: 1 },
    ]);
    expect(buckets[0]).toMatchObject({ vacationTypeCode: 'unknown', vacationTypeName: 'unknown' });
  });

  it('小时制的类型标记 unit=hour 供页面按小时展示', () => {
    const buckets = bucketLeaveByType([
      { ...base, vacationTypeCode: 'nursing', vacationTypeName: '哺乳假', days: 0.125, unit: 'hour' },
    ]);
    expect(buckets[0]).toMatchObject({ unit: 'hour', minutes: 60 });
  });

  it('同类型混含有薪/无薪记录时无薪分钟累加，负数/Infinity 忽略', () => {
    const buckets = bucketLeaveByType([
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: 1, isPaid: true },
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: 1, isPaid: false },
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: -2, isPaid: false },
      { ...base, vacationTypeCode: 'personal', vacationTypeName: '事假', days: Number.POSITIVE_INFINITY, isPaid: false },
    ]);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ days: 2, minutes: 960, unpaidMinutes: 480 });
  });

  it('月份边界：1 月 / 12 月 / 跨年 2 月', () => {
    expect(monthBounds('2026-01')).toEqual({ start: '2026-01-01', end: '2026-01-31' });
    expect(monthBounds('2026-12')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(monthBounds('2027-02')).toEqual({ start: '2027-02-01', end: '2027-02-28' });
  });
});

describe('月份边界 monthBounds', () => {
  it('普通月 30 天', () => {
    expect(monthBounds('2026-11')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
  });

  it('闰年 2 月 29 天', () => {
    expect(monthBounds('2024-02')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
  });

  it('平年 2 月 28 天', () => {
    expect(monthBounds('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });
});

describe('跨月请假裁剪 prorateLeaveDays', () => {
  it('整段落在月内时原样返回', () => {
    expect(prorateLeaveDays({ start: '2026-11-03', end: '2026-11-05', days: 3, month: '2026-11' })).toBe(3);
  });

  it('跨月按自然日占比裁剪（10-30~11-02 共 4 天，11 月占 2 天）', () => {
    expect(prorateLeaveDays({ start: '2026-10-30', end: '2026-11-02', days: 4, month: '2026-11' })).toBe(2);
  });

  it('完全不在本月返回 0', () => {
    expect(prorateLeaveDays({ start: '2026-10-01', end: '2026-10-05', days: 5, month: '2026-11' })).toBe(0);
  });

  it('起止颠倒或天数为 0 返回 0（脏数据不产生请假）', () => {
    expect(prorateLeaveDays({ start: '2026-11-05', end: '2026-11-01', days: 5, month: '2026-11' })).toBe(0);
    expect(prorateLeaveDays({ start: '2026-11-01', end: '2026-11-05', days: 0, month: '2026-11' })).toBe(0);
  });

  it('半天假也能正确裁剪到两位小数', () => {
    expect(prorateLeaveDays({ start: '2026-10-31', end: '2026-11-01', days: 1, month: '2026-11' })).toBe(0.5);
  });

  it('闰年 2 月与跨年裁剪：按自然日占比计算', () => {
    // 2024-02-27~2024-03-02 共 5 天（含 2/29），2 月占 3 天
    expect(
      prorateLeaveDays({ start: '2024-02-27', end: '2024-03-02', days: 5, month: '2024-02' }),
    ).toBe(3);
    // 2026-12-30~2027-01-02 共 4 天，2027-01 占 2 天
    expect(
      prorateLeaveDays({ start: '2026-12-30', end: '2027-01-02', days: 4, month: '2027-01' }),
    ).toBe(2);
  });

  it('单日请假与非法天数边界', () => {
    expect(prorateLeaveDays({ start: '2026-11-15', end: '2026-11-15', days: 1, month: '2026-11' })).toBe(1);
    expect(prorateLeaveDays({ start: '2026-11-15', end: '2026-11-15', days: Number.POSITIVE_INFINITY, month: '2026-11' })).toBe(0);
    expect(prorateLeaveDays({ start: '2026-11-15', end: '2026-11-15', days: -1, month: '2026-11' })).toBe(0);
  });
});

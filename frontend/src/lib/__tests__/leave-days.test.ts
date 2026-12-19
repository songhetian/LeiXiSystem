import { fullDayLeaveKeys, leaveDateKeys, toDateOnly } from '@/lib/leave-days';

describe('toDateOnly', () => {
  it('已归一化的 YYYY-MM-DD 原样返回', () => {
    expect(toDateOnly('2026-08-10')).toBe('2026-08-10');
  });
  it('ISO datetime 串裁剪为 YYYY-MM-DD', () => {
    expect(toDateOnly('2026-08-10T00:00:00.000Z')).toBe('2026-08-10');
  });
  it('空值/无法解析返回空串', () => {
    expect(toDateOnly(undefined)).toBe('');
    expect(toDateOnly('')).toBe('');
  });
});

describe('leaveDateKeys', () => {
  it('将纯 YYYY-MM-DD 起止日期展开为逐日 员工_日期 键', () => {
    expect(leaveDateKeys(7, '2026-08-10', '2026-08-12')).toEqual([
      '7_2026-08-10',
      '7_2026-08-11',
      '7_2026-08-12',
    ]);
  });

  it('兼容后端返回的 ISO datetime 串（请假显示不丢失）', () => {
    expect(leaveDateKeys(7, '2026-08-10T00:00:00.000Z', '2026-08-12T00:00:00.000Z')).toEqual([
      '7_2026-08-10',
      '7_2026-08-11',
      '7_2026-08-12',
    ]);
  });

  it('单日请假只生成一个键', () => {
    expect(leaveDateKeys(3, '2026-08-01', '2026-08-01')).toEqual(['3_2026-08-01']);
  });

  it('起始晚于结束或日期缺失返回空数组', () => {
    expect(leaveDateKeys(7, '2026-08-13', '2026-08-12')).toEqual([]);
    expect(leaveDateKeys(7, undefined, '2026-08-12')).toEqual([]);
    expect(leaveDateKeys(7, '2026-08-10', undefined)).toEqual([]);
  });

  it('跨月/跨年展开正确，非法日期串返回空数组', () => {
    expect(leaveDateKeys(1, '2026-12-30', '2027-01-02')).toEqual([
      '1_2026-12-30',
      '1_2026-12-31',
      '1_2027-01-01',
      '1_2027-01-02',
    ]);
    expect(leaveDateKeys(1, 'not-a-date', '2026-08-12')).toEqual([]);
    expect(toDateOnly('2026-13-45')).toBe('');
  });
});

describe('fullDayLeaveKeys — 只有整天假才禁止排班', () => {
  it('单日请 1 天：整天占用，禁止排班', () => {
    expect(
      fullDayLeaveKeys({ employeeId: 5, startDate: '2026-12-15', endDate: '2026-12-15', days: 1 }),
    ).toEqual(['5_2026-12-15']);
  });

  it('单日请半天（0.5 天）：不占用，仍然要能排班（下午照常上班）', () => {
    expect(
      fullDayLeaveKeys({ employeeId: 5, startDate: '2026-12-15', endDate: '2026-12-15', days: 0.5 }),
    ).toEqual([]);
  });

  it('连续 3 天请 3 天：三天都占用', () => {
    expect(
      fullDayLeaveKeys({ employeeId: 5, startDate: '2026-12-15', endDate: '2026-12-17', days: 3 }),
    ).toHaveLength(3);
  });

  it('3 天区间只请了 2.5 天：含半天，一律不占用（无法定位是哪半天）', () => {
    expect(
      fullDayLeaveKeys({ employeeId: 5, startDate: '2026-12-15', endDate: '2026-12-17', days: 2.5 }),
    ).toEqual([]);
  });

  it('days 缺失或非法：按不占用处理，不阻断排班', () => {
    expect(
      fullDayLeaveKeys({ employeeId: 5, startDate: '2026-12-15', endDate: '2026-12-15' }),
    ).toEqual([]);
    expect(
      fullDayLeaveKeys({ employeeId: 5, startDate: '2026-12-15', endDate: '2026-12-15', days: NaN }),
    ).toEqual([]);
  });
});

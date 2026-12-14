import { pruneOverrides, scheduleKeys, type ScheduleOverrides } from '../schedule-overrides';

const KEY_A = '1_2026-12-15';
const KEY_B = '2_2026-12-15';

describe('pruneOverrides — 刷新后按 key 裁剪乐观值', () => {
  it('服务端已返回我写入的这条 → 丢掉对应乐观值（以服务端为准）', () => {
    const overrides: ScheduleOverrides = { [KEY_A]: { id: 10, shiftId: 3 } };
    expect(pruneOverrides(overrides, new Set([KEY_A]))).toEqual({});
  });

  it('服务端还没返回我写入的这条 → 保留（否则格子会"闪回"成空）', () => {
    const overrides: ScheduleOverrides = { [KEY_B]: { id: 11, shiftId: 3 } };
    expect(pruneOverrides(overrides, new Set([KEY_A]))).toEqual(overrides);
  });

  it('一次刷新不能误伤另一条还没确认的写入（旧实现 setOverrides({}) 的缺陷）', () => {
    const overrides: ScheduleOverrides = {
      [KEY_A]: { id: 10, shiftId: 3 },
      [KEY_B]: { id: 11, shiftId: 4 },
    };
    // 这次响应只包含 A：A 确认，B 必须留下
    expect(pruneOverrides(overrides, new Set([KEY_A]))).toEqual({ [KEY_B]: overrides[KEY_B] });
  });

  it('我删除的这条服务端已经查不到 → 丢弃乐观值（删除已生效）', () => {
    const overrides: ScheduleOverrides = { [KEY_A]: null };
    expect(pruneOverrides(overrides, new Set())).toEqual({});
  });

  it('我删除的这条服务端仍在 → 保留 null，不能让格子"复活"', () => {
    const overrides: ScheduleOverrides = { [KEY_A]: null };
    expect(pruneOverrides(overrides, new Set([KEY_A]))).toEqual({ [KEY_A]: null });
  });

  it('空乐观值原样返回（不能凭空造出 key）', () => {
    expect(pruneOverrides({}, new Set([KEY_A]))).toEqual({});
  });
});

describe('scheduleKeys — 服务端排班转 (员工, 日期) 键', () => {
  const toDateKey = (s: string) => s.slice(0, 10);

  it('把 datetime 归一化成日历用的日期键（后端返回 T00:00:00.000Z）', () => {
    const keys = scheduleKeys(
      [{ employeeId: 7, workDate: '2026-12-15T00:00:00.000Z' }],
      toDateKey,
    );
    expect(keys.has('7_2026-12-15')).toBe(true);
  });

  it('跳过缺日期的脏行，不抛错', () => {
    const keys = scheduleKeys([{ employeeId: 7, workDate: '' }], toDateKey);
    expect(keys.size).toBe(0);
  });
});

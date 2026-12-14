import { resolveRotationShift } from './rotation';

describe('排班轮转 resolveRotationShift', () => {
  it('未配置轮转时返回 null，交给组默认班次', () => {
    expect(resolveRotationShift(null, 0)).toBeNull();
    expect(resolveRotationShift({ shiftIds: [] }, 0)).toBeNull();
  });

  it('按序列循环：周期缺省等于序列长度', () => {
    const plan = { shiftIds: [1, 2, 3] };
    expect([0, 1, 2, 3, 4, 5].map((i) => resolveRotationShift(plan, i))).toEqual([1, 2, 3, 1, 2, 3]);
  });

  it('自定义周期天数：周期大于序列长度时，超出部分沿用最后一个班次', () => {
    const plan = { shiftIds: [1, 2], cycleDays: 3 };
    expect([0, 1, 2, 3, 4, 5].map((i) => resolveRotationShift(plan, i))).toEqual([1, 2, 2, 1, 2, 2]);
  });

  it('周期小于序列长度时只取序列前 N 个', () => {
    const plan = { shiftIds: [1, 2, 3], cycleDays: 2 };
    expect([0, 1, 2, 3].map((i) => resolveRotationShift(plan, i))).toEqual([1, 2, 1, 2]);
  });

  it('过滤非法班次 id，避免把 0 / 小数 / 负数写进排班', () => {
    expect(resolveRotationShift({ shiftIds: [0, -1, 2.5, 7] }, 0)).toBe(7);
  });

  it('天数非法时按第 0 天处理，不抛异常', () => {
    expect(resolveRotationShift({ shiftIds: [5] }, Number.NaN)).toBe(5);
  });
});

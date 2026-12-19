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

  it('周期天数非法（0 / 负数 / NaN）时回退为序列长度', () => {
    const plan = { shiftIds: [1, 2, 3] };
    expect(resolveRotationShift({ ...plan, cycleDays: 0 }, 3)).toBe(1);
    expect(resolveRotationShift({ ...plan, cycleDays: -2 }, 3)).toBe(1);
    expect(resolveRotationShift({ ...plan, cycleDays: Number.NaN }, 3)).toBe(1);
  });

  it('周期天数带小数时向下取整', () => {
    const plan = { shiftIds: [1, 2, 3], cycleDays: 2.9 };
    expect([0, 1, 2, 3].map((i) => resolveRotationShift(plan, i))).toEqual([1, 2, 1, 2]);
  });

  it('负天数按第 0 天处理；小数天数向下取整', () => {
    expect(resolveRotationShift({ shiftIds: [1, 2, 3] }, -1)).toBe(1);
    expect(resolveRotationShift({ shiftIds: [1, 2, 3] }, 1.9)).toBe(2);
  });

  it('天数 Infinity / 极大值不抛异常（Infinity 返回 null，大数按周期循环）', () => {
    expect(resolveRotationShift({ shiftIds: [1, 2, 3] }, Number.POSITIVE_INFINITY)).toBeNull();
    expect(resolveRotationShift({ shiftIds: [1, 2, 3] }, 1_000_000)).toBe(2); // 1000000 % 3 = 1 → 第 2 个
  });

  it('序列全为非法 id 时返回 null；重复 id 保留', () => {
    expect(resolveRotationShift({ shiftIds: [0, -1, 2.5] }, 0)).toBeNull();
    expect(resolveRotationShift({ shiftIds: [7, 7, 8] }, 1)).toBe(7);
  });
});

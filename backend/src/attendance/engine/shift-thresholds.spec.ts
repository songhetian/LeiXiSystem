import {
  alignPunchMinute,
  applyGrace,
  resolveShiftThresholds,
  DEFAULT_GLOBAL_THRESHOLDS,
} from './shift-thresholds';

describe('resolveShiftThresholds', () => {
  it('useGlobalThreshold 缺省（=true）时取全局配置', () => {
    const r = resolveShiftThresholds(
      { lateThreshold: 5, earlyThreshold: 5 },
      { lateThreshold: 15, earlyThreshold: 10, earlyClockInMinutes: 90 },
    );
    expect(r).toEqual({ lateGrace: 15, earlyGrace: 10, earlyClockIn: 90 });
  });

  it('useGlobalThreshold=false 时取班次自身阈值', () => {
    const r = resolveShiftThresholds(
      { useGlobalThreshold: false, lateThreshold: 5, earlyThreshold: 8 },
      { lateThreshold: 15, earlyThreshold: 10, earlyClockInMinutes: 90 },
    );
    expect(r).toEqual({ lateGrace: 5, earlyGrace: 8, earlyClockIn: 90 });
  });

  it('全局未配置时回落到缺省（宽限 0、提前窗口 60）', () => {
    const r = resolveShiftThresholds({});
    expect(r).toEqual({
      lateGrace: DEFAULT_GLOBAL_THRESHOLDS.lateThreshold,
      earlyGrace: DEFAULT_GLOBAL_THRESHOLDS.earlyThreshold,
      earlyClockIn: DEFAULT_GLOBAL_THRESHOLDS.earlyClockInMinutes,
    });
    expect(r.lateGrace).toBe(0);
    expect(r.earlyGrace).toBe(0);
    expect(r.earlyClockIn).toBe(60);
  });

  it('负数与非法值归零，不把脏配置当宽限', () => {
    const r = resolveShiftThresholds(
      { useGlobalThreshold: false, lateThreshold: -10, earlyThreshold: NaN as unknown as number },
      { lateThreshold: -1, earlyThreshold: 0, earlyClockInMinutes: -5 },
    );
    expect(r).toEqual({ lateGrace: 0, earlyGrace: 0, earlyClockIn: 0 });
  });
});

describe('applyGrace', () => {
  it('宽限内免责 → 0', () => {
    expect(applyGrace(29, 30)).toBe(0);
    expect(applyGrace(30, 30)).toBe(0);
  });

  it('超出宽限按实际偏差全额计（不扣减宽限值）', () => {
    expect(applyGrace(31, 30)).toBe(31);
  });

  it('未迟到（0 或负偏差）恒为 0', () => {
    expect(applyGrace(0, 0)).toBe(0);
    expect(applyGrace(-15, 0)).toBe(0);
  });

  it('宽限为 0 时任何迟到都记（与旧口径一致）', () => {
    expect(applyGrace(1, 0)).toBe(1);
  });
});

describe('alignPunchMinute', () => {
  // 22:00 – 次日 06:00，提前到岗窗口 60 分钟
  const nightShift = { isNextDay: true, startMin: 22 * 60, endMin: 6 * 60 + 1440, earlyClockIn: 60 };

  it('跨天班次：提前到岗打卡仍在当天（不再被推到次日）', () => {
    // 21:00 打卡 = 开始前 60 分钟，属于允许的提前窗口
    expect(alignPunchMinute(21 * 60, nightShift)).toBe(21 * 60);
  });

  it('跨天班次：次日凌晨打卡归位到 +1440', () => {
    expect(alignPunchMinute(1 * 60, nightShift)).toBe(25 * 60);
    expect(alignPunchMinute(6 * 60, nightShift)).toBe(30 * 60);
  });

  it('跨天班次：次日凌晨加班到 07:00 仍归位（用于加班时长）', () => {
    expect(alignPunchMinute(7 * 60, nightShift)).toBe(31 * 60);
  });

  it('跨天班次：早于提前窗口超过一天的异常打卡不放大成加班', () => {
    // 20:00 打卡（开始前 120 分钟 > 窗口 60）位移后超出「下班 + 8 小时」，保留原值
    expect(alignPunchMinute(20 * 60, nightShift)).toBe(20 * 60);
  });

  it('非跨天班次不做位移', () => {
    const dayShift = { isNextDay: false, startMin: 9 * 60, endMin: 18 * 60, earlyClockIn: 60 };
    expect(alignPunchMinute(7 * 60, dayShift)).toBe(7 * 60);
    expect(alignPunchMinute(19 * 60, dayShift)).toBe(19 * 60);
  });
});

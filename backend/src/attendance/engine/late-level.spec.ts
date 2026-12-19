import {
  DEFAULT_LATE_LEVEL_THRESHOLDS,
  normalizeLateLevelThresholds,
  resolveLateLevel,
  resolveMissingPunch,
} from './late-level';

describe('迟到分级 resolveLateLevel', () => {
  it('未迟到返回 null（区分「不迟到」与普通迟到）', () => {
    expect(resolveLateLevel(0)).toBeNull();
    expect(resolveLateLevel(-5)).toBeNull();
    expect(resolveLateLevel(Number.NaN)).toBeNull();
  });

  it('默认阈值下 1~29 分钟为普通迟到', () => {
    expect(resolveLateLevel(1)).toBe('normal');
    expect(resolveLateLevel(29)).toBe('normal');
  });

  it('边界取「达到即算」：30 分钟为严重迟到，60 分钟为旷工迟到', () => {
    expect(resolveLateLevel(30)).toBe('serious');
    expect(resolveLateLevel(59)).toBe('serious');
    expect(resolveLateLevel(60)).toBe('absent_late');
    expect(resolveLateLevel(600)).toBe('absent_late');
  });

  it('自定义阈值生效', () => {
    expect(resolveLateLevel(10, { seriousLateMinutes: 10, absentLateMinutes: 20 })).toBe('serious');
    expect(resolveLateLevel(20, { seriousLateMinutes: 10, absentLateMinutes: 20 })).toBe(
      'absent_late',
    );
  });

  it('旷工阈值小于严重阈值时归一为相等，避免出现分级空档', () => {
    expect(normalizeLateLevelThresholds({ seriousLateMinutes: 30, absentLateMinutes: 10 })).toEqual({
      seriousLateMinutes: 30,
      absentLateMinutes: 30,
    });
    expect(normalizeLateLevelThresholds({})).toEqual(DEFAULT_LATE_LEVEL_THRESHOLDS);
  });

  it('非法阈值回退默认值，而不是算成 NaN 分级', () => {
    expect(
      normalizeLateLevelThresholds({ seriousLateMinutes: Number.NaN, absentLateMinutes: -1 }),
    ).toEqual(DEFAULT_LATE_LEVEL_THRESHOLDS);
  });
});

describe('缺卡方向 resolveMissingPunch', () => {
  const shift = { shiftStartMinute: 9 * 60, shiftEndMinute: 18 * 60 };

  it('0 次打卡不是缺卡，是缺勤', () => {
    expect(
      resolveMissingPunch({ punchCount: 0, firstMinute: null, lastMinute: null, ...shift }),
    ).toEqual({ missingIn: false, missingOut: false });
  });

  it('两次及以上打卡首末卡齐全，不算缺卡', () => {
    expect(
      resolveMissingPunch({ punchCount: 2, firstMinute: 540, lastMinute: 1080, ...shift }),
    ).toEqual({ missingIn: false, missingOut: false });
  });

  it('唯一一张卡落在班次中点之前 → 缺下班卡', () => {
    expect(resolveMissingPunch({ punchCount: 1, firstMinute: 540, lastMinute: 540, ...shift })).toEqual(
      { missingIn: false, missingOut: true },
    );
  });

  it('唯一一张卡落在班次中点之后 → 缺上班卡', () => {
    expect(resolveMissingPunch({ punchCount: 1, firstMinute: 1080, lastMinute: 1080, ...shift })).toEqual(
      { missingIn: true, missingOut: false },
    );
  });

  it('按中点比较而非班次端点：提前到岗的单卡仍算缺下班卡', () => {
    // 08:30 早于 09:00 上班时间，但早于中点 → 缺的是下班卡
    expect(resolveMissingPunch({ punchCount: 1, firstMinute: 510, lastMinute: null, ...shift })).toEqual(
      { missingIn: false, missingOut: true },
    );
  });

  it('跨天班次按归位后的分钟数比较中点', () => {
    expect(
      resolveMissingPunch({
        punchCount: 1,
        firstMinute: 23 * 60,
        lastMinute: 23 * 60,
        shiftStartMinute: 22 * 60,
        shiftEndMinute: 30 * 60,
      }),
    ).toEqual({ missingIn: false, missingOut: true });
  });

  it('缺卡分钟数缺失时保守返回不缺卡（不凭猜测生成异常）', () => {
    expect(
      resolveMissingPunch({ punchCount: 1, firstMinute: null, lastMinute: null, ...shift }),
    ).toEqual({ missingIn: false, missingOut: false });
  });

  it('唯一一张卡恰好落在班次中点：按中点之后处理（缺上班卡）', () => {
    expect(
      resolveMissingPunch({ punchCount: 1, firstMinute: 810, lastMinute: 810, ...shift }),
    ).toEqual({ missingIn: true, missingOut: false });
  });

  it('punchCount 为负数或 0 时不算缺卡；仅 lastMinute 有值也能判定', () => {
    expect(
      resolveMissingPunch({ punchCount: -1, firstMinute: 540, lastMinute: 540, ...shift }),
    ).toEqual({ missingIn: false, missingOut: false });
    expect(
      resolveMissingPunch({ punchCount: 1, firstMinute: null, lastMinute: 540, ...shift }),
    ).toEqual({ missingIn: false, missingOut: true });
  });
});

describe('迟到分级补充边界', () => {
  it('小数分钟向下取整后再判档：29.9 普通、59.9 严重、60.0 旷工迟到', () => {
    expect(resolveLateLevel(29.9)).toBe('normal');
    expect(resolveLateLevel(59.9)).toBe('serious');
    expect(resolveLateLevel(60)).toBe('absent_late');
    expect(resolveLateLevel(Number.POSITIVE_INFINITY)).toBeNull();
    expect(resolveLateLevel(Number.NEGATIVE_INFINITY)).toBeNull();
  });

  it('阈值 Infinity / 非数字回退默认值，不产生 NaN 分级', () => {
    expect(
      normalizeLateLevelThresholds({
        seriousLateMinutes: Number.POSITIVE_INFINITY,
        absentLateMinutes: Number.NEGATIVE_INFINITY,
      }),
    ).toEqual(DEFAULT_LATE_LEVEL_THRESHOLDS);
  });

  it('阈值 0 表示达到即算：任何迟到都落入最高档', () => {
    expect(resolveLateLevel(1, { seriousLateMinutes: 0, absentLateMinutes: 0 })).toBe('absent_late');
  });
});

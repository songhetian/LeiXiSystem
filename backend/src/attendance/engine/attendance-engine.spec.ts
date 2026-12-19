import { buildDaily, buildRestDayDaily } from './attendance-engine';

const shift = (overrides: Partial<{ start: string; end: string; isNextDay: boolean; restDuration?: number }> = {}) => ({
  start: '09:00',
  end: '18:00',
  isNextDay: false,
  ...overrides,
});

describe('buildDaily — 打卡判定边界', () => {
  it('0 次打卡返回缺勤且首末卡为空', () => {
    const result = buildDaily([], shift());
    expect(result).toMatchObject({
      punchCount: 0,
      firstPunch: null,
      lastPunch: null,
      firstMinute: null,
      lastMinute: null,
      lateMinutes: 0,
      earlyMinutes: 0,
      workMinutes: 0,
      status: 'absent',
    });
  });

  it('正常两次打卡：工作时长扣除班次休息时长', () => {
    const result = buildDaily(
      [{ time: '09:00' }, { time: '18:00' }],
      shift({ restDuration: 60 }),
    );
    expect(result.status).toBe('normal');
    expect(result.workMinutes).toBe(480);
    expect(result.punchCount).toBe(2);
  });

  it('休息时长超过首末卡跨度时工作时长归 0，不出现负数', () => {
    const result = buildDaily(
      [{ time: '09:00' }, { time: '09:30' }],
      shift({ restDuration: 120 }),
    );
    expect(result.workMinutes).toBe(0);
  });

  it('休息时长为 NaN 时按无休息处理（不产生 NaN，工作跨度 540 分钟）', () => {
    const result = buildDaily(
      [{ time: '09:00' }, { time: '18:00' }],
      shift({ restDuration: Number.NaN }),
    );
    expect(Number.isFinite(result.workMinutes)).toBe(true);
    expect(result.workMinutes).toBe(540);
  });

  it('恰好 4 次打卡不标记异常；超过 4 次（5 次）标记 abnormal', () => {
    const four = buildDaily(
      [{ time: '09:00' }, { time: '09:01' }, { time: '09:02' }, { time: '18:00' }],
      shift(),
    );
    expect(four.punchCount).toBe(4);
    expect(four.status).toBe('normal');

    const five = buildDaily(
      [
        { time: '09:00' },
        { time: '09:01' },
        { time: '09:02' },
        { time: '18:00' },
        { time: '18:01' },
      ],
      shift(),
    );
    expect(five.punchCount).toBe(5);
    expect(five.status).toBe('abnormal');
  });

  it('乱序打卡按时间排序后取首末卡', () => {
    const result = buildDaily(
      [{ time: '18:00' }, { time: '09:00' }],
      shift(),
    );
    expect(result.firstPunch).toBe('09:00');
    expect(result.lastPunch).toBe('18:00');
    expect(result.status).toBe('normal');
  });

  it('单次打卡在班次中点之前：只记卡，不误判迟到/早退', () => {
    const result = buildDaily([{ time: '09:00' }], shift());
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(0);
    expect(result.workMinutes).toBe(0);
    expect(result.status).toBe('normal');
  });

  it('单次打卡在班次中点之后：只判早退，不判迟到', () => {
    // 中点 13:30，14:00 的卡视为下班侧，早退 4 小时
    const result = buildDaily([{ time: '14:00' }], shift());
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(240);
    expect(result.status).toBe('early');
    expect(result.workMinutes).toBe(0);
  });

  it('单次打卡恰好落在班次中点：按下班侧处理（早退）', () => {
    const result = buildDaily([{ time: '13:30' }], shift());
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(270);
    expect(result.status).toBe('early');
  });

  it('迟到宽限边界：宽限内免责，超出 1 分钟按实际偏差全额计', () => {
    const grace = { lateGrace: 10 };
    const inGrace = buildDaily(
      [{ time: '09:10' }, { time: '18:00' }],
      shift(),
      grace,
    );
    expect(inGrace.lateMinutes).toBe(0);
    expect(inGrace.status).toBe('normal');

    const outGrace = buildDaily(
      [{ time: '09:11' }, { time: '18:00' }],
      shift(),
      grace,
    );
    expect(outGrace.lateMinutes).toBe(11);
    expect(outGrace.status).toBe('late');
  });

  it('早退宽限边界：宽限内免责，超出 1 分钟按实际偏差全额计', () => {
    const grace = { earlyGrace: 10 };
    const inGrace = buildDaily(
      [{ time: '09:00' }, { time: '17:50' }],
      shift(),
      grace,
    );
    expect(inGrace.earlyMinutes).toBe(0);
    expect(inGrace.status).toBe('normal');

    const outGrace = buildDaily(
      [{ time: '09:00' }, { time: '17:49' }],
      shift(),
      grace,
    );
    expect(outGrace.earlyMinutes).toBe(11);
    expect(outGrace.status).toBe('early');
  });

  it('同时迟到与早退标记 late_early，扣款口径仍为实际偏差全额', () => {
    const result = buildDaily(
      [{ time: '09:20' }, { time: '17:30' }],
      shift(),
    );
    expect(result.lateMinutes).toBe(20);
    expect(result.earlyMinutes).toBe(30);
    expect(result.status).toBe('late_early');
  });

  it('跨天班次（22:00–次日 06:00）：次日凌晨打卡归位到 +1440，不误判迟到/早退', () => {
    const result = buildDaily(
      [{ time: '22:00' }, { time: '06:00' }],
      { start: '22:00', end: '06:00', isNextDay: true },
    );
    expect(result.punchCount).toBe(2);
    expect(result.firstMinute).toBe(22 * 60);
    expect(result.lastMinute).toBe(6 * 60 + 1440);
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(0);
    expect(result.workMinutes).toBe(480);
    expect(result.status).toBe('normal');
  });

  it('跨天班次提前到岗（21:00，窗口 60 分钟）仍归当天，不推到次日', () => {
    const result = buildDaily(
      [{ time: '21:00' }, { time: '06:00' }],
      { start: '22:00', end: '06:00', isNextDay: true },
      { earlyClockIn: 60 },
    );
    expect(result.firstMinute).toBe(21 * 60);
    expect(result.lastMinute).toBe(6 * 60 + 1440);
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(0);
    expect(result.status).toBe('normal');
  });

  it('跨天班次凌晨打卡晚于结束时刻：按归位后的时间轴判早退', () => {
    const result = buildDaily(
      [{ time: '22:00' }, { time: '05:30' }],
      { start: '22:00', end: '06:00', isNextDay: true },
    );
    expect(result.earlyMinutes).toBe(30);
    expect(result.status).toBe('early');
  });

  it('跨天班次首末卡超出 4 次同样标记异常', () => {
    const result = buildDaily(
      [
        { time: '22:00' },
        { time: '23:00' },
        { time: '00:00' },
        { time: '01:00' },
        { time: '06:00' },
      ],
      { start: '22:00', end: '06:00', isNextDay: true },
    );
    expect(result.punchCount).toBe(5);
    expect(result.status).toBe('abnormal');
  });
});

describe('buildRestDayDaily — 休息日到岗记录', () => {
  it('0 次打卡返回缺勤', () => {
    expect(buildRestDayDaily([])).toMatchObject({
      punchCount: 0,
      status: 'absent',
      workMinutes: 0,
    });
  });

  it('休息日到岗只记录首末卡与跨度，不判迟到/早退', () => {
    const result = buildRestDayDaily([{ time: '15:00' }, { time: '10:00' }]);
    expect(result.firstPunch).toBe('10:00');
    expect(result.lastPunch).toBe('15:00');
    expect(result.workMinutes).toBe(300);
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(0);
    expect(result.status).toBe('normal');
  });

  it('休息日仅一次打卡工作时长为 0', () => {
    const result = buildRestDayDaily([{ time: '10:00' }]);
    expect(result.punchCount).toBe(1);
    expect(result.workMinutes).toBe(0);
    expect(result.status).toBe('normal');
  });

  it('休息日多次（>4）打卡仍只记录事实，不标记异常状态', () => {
    const result = buildRestDayDaily([
      { time: '09:00' },
      { time: '10:00' },
      { time: '11:00' },
      { time: '12:00' },
      { time: '13:00' },
    ]);
    expect(result.punchCount).toBe(5);
    expect(result.status).toBe('normal');
    expect(result.workMinutes).toBe(240);
  });
});

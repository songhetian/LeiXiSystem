// S07 · 考勤规则引擎 单元测试（TDD RED 先行，移植 prototypes/engine-demo.mjs 7 用例）
// 引擎是纯函数、零框架依赖，可独立跑单测
import { describe, it, expect } from '@jest/globals';
import { buildDaily, type Shift, type PunchLog } from '../src/attendance/engine/attendance-engine';

describe('S07 · 考勤规则引擎（纯函数）', () => {
  const dayShift: Shift = { start: '08:00', end: '17:00', isNextDay: false };

  it('正常班次 → status=normal, late=0, early=0', () => {
    const r = buildDaily(
      [{ time: '08:00' }, { time: '17:00' }],
      dayShift,
    );
    expect(r.status).toBe('normal');
    expect(r.lateMinutes).toBe(0);
    expect(r.earlyMinutes).toBe(0);
    expect(r.punchCount).toBe(2);
    expect(r.firstPunch).toBe('08:00');
    expect(r.lastPunch).toBe('17:00');
  });

  it('迟到30分钟 → lateMinutes=30, status=late', () => {
    const r = buildDaily(
      [{ time: '08:30' }, { time: '17:00' }],
      dayShift,
    );
    expect(r.lateMinutes).toBe(30);
    expect(r.status).toBe('late');
  });

  it('早退30分钟 → earlyMinutes=30, status=early', () => {
    const r = buildDaily(
      [{ time: '08:00' }, { time: '16:30' }],
      dayShift,
    );
    expect(r.earlyMinutes).toBe(30);
    expect(r.status).toBe('early');
  });

  it('超出下班时间打卡 → 仍判 normal（引擎不再产出加班时长，ADR-0041）', () => {
    const r = buildDaily(
      [{ time: '08:00' }, { time: '18:00' }],
      dayShift,
    );
    expect(r.status).toBe('normal');
    expect(r.workMinutes).toBe(600);
  });

  it('迟到+早退 → status=late_early', () => {
    const r = buildDaily(
      [{ time: '08:15' }, { time: '16:45' }],
      dayShift,
    );
    expect(r.lateMinutes).toBe(15);
    expect(r.earlyMinutes).toBe(15);
    expect(r.status).toBe('late_early');
  });

  it('5次打卡 → status=abnormal（>4次标记异常）', () => {
    const r = buildDaily(
      [
        { time: '08:00' },
        { time: '10:00' },
        { time: '12:00' },
        { time: '14:00' },
        { time: '17:00' },
      ],
      dayShift,
    );
    expect(r.status).toBe('abnormal');
    expect(r.punchCount).toBe(5);
  });

  it('无打卡 → status=absent, punchCount=0', () => {
    const r = buildDaily([], dayShift);
    expect(r.status).toBe('absent');
    expect(r.punchCount).toBe(0);
  });

  describe('单次打卡（缺卡）不再误判成严重早退/迟到', () => {
    it('只打上班卡（08:00）→ 缺下班卡方向，不凭空算出 540 分钟早退', () => {
      const r = buildDaily([{ time: '08:00' }], dayShift);
      expect(r.lateMinutes).toBe(0);
      expect(r.earlyMinutes).toBe(0);
      expect(r.workMinutes).toBe(0);
      expect(r.status).toBe('normal');
    });

    it('只打上班卡但迟到（08:30）→ 记迟到 30 分钟，不记早退', () => {
      const r = buildDaily([{ time: '08:30' }], dayShift);
      expect(r.lateMinutes).toBe(30);
      expect(r.earlyMinutes).toBe(0);
      expect(r.status).toBe('late');
    });

    it('只打下班卡且早走（16:30）→ 记早退 30 分钟，不记迟到', () => {
      const r = buildDaily([{ time: '16:30' }], dayShift);
      expect(r.lateMinutes).toBe(0);
      expect(r.earlyMinutes).toBe(30);
      expect(r.status).toBe('early');
    });

    it('跨天班次只打上班卡（22:00）→ 正常，不按次日 06:00 算出早退', () => {
      const r = buildDaily([{ time: '22:00' }], { start: '22:00', end: '06:00', isNextDay: true });
      expect(r.lateMinutes).toBe(0);
      expect(r.earlyMinutes).toBe(0);
      expect(r.status).toBe('normal');
    });
  });

  describe('跨天班次（夜班）', () => {
    const nightShift: Shift = { start: '22:00', end: '06:00', isNextDay: true };

    it('跨天正常班次 → status=normal, 凌晨下班卡正确', () => {
      const r = buildDaily(
        [{ time: '22:00' }, { time: '06:00' }],
        nightShift,
      );
      expect(r.status).toBe('normal');
      expect(r.firstPunch).toBe('22:00');
      expect(r.lastPunch).toBe('06:00');
    });

    it('跨天班次延后 10 分钟下班 → 仍判 normal（不产出加班时长）', () => {
      const r = buildDaily(
        [{ time: '22:00' }, { time: '06:10' }],
        nightShift,
      );
      expect(r.status).toBe('normal');
      expect(r.earlyMinutes).toBe(0);
    });

    it('跨天班次迟到20分钟（晚上22:20才到）→ lateMinutes=20', () => {
      const r = buildDaily(
        [{ time: '22:20' }, { time: '06:00' }],
        nightShift,
      );
      expect(r.lateMinutes).toBe(20);
      expect(r.status).toBe('late');
    });

    it('跨天班次早退15分钟（凌晨05:45走）→ earlyMinutes=15', () => {
      const r = buildDaily(
        [{ time: '22:00' }, { time: '05:45' }],
        nightShift,
      );
      expect(r.earlyMinutes).toBe(15);
      expect(r.status).toBe('early');
    });
  });
});

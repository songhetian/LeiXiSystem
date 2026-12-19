// 休息日 / 法定节假日无排班到岗的日报基础事实（ADR-0041 后不再计加班）
// 加班时长统一由已批加班申请确定（见 attendance-overtime-daily.unit.test.ts 与月报用例）。
import { describe, it, expect } from '@jest/globals';
import { buildRestDayDaily } from '../src/attendance/engine/attendance-engine';

describe('休息日 / 法定节假日无排班到岗（日报只记出勤事实）', () => {
  it('记录首末卡与工作时长，无迟到早退判定', () => {
    const r = buildRestDayDaily([{ time: '09:03' }, { time: '17:33' }]);
    expect(r.punchCount).toBe(2);
    expect(r.lateMinutes).toBe(0);
    expect(r.earlyMinutes).toBe(0);
    expect(r.workMinutes).toBe(510); // 9:03 → 17:33
    expect(r.firstPunch).toBe('09:03');
    expect(r.lastPunch).toBe('17:33');
  });

  it('只有一次打卡 → 工作时长记 0', () => {
    const r = buildRestDayDaily([{ time: '09:03' }]);
    expect(r.punchCount).toBe(1);
    expect(r.workMinutes).toBe(0);
  });

  it('无打卡 → 缺勤', () => {
    const r = buildRestDayDaily([]);
    expect(r.punchCount).toBe(0);
    expect(r.status).toBe('absent');
  });
});

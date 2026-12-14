import {
  crossDayOverlapMessage,
  isCrossDayOverlap,
  shiftEndMinute,
  shiftStartMinute,
  timeToMinute,
  type ShiftWindow,
} from './schedule-conflict';

const shift = (partial: Partial<ShiftWindow>): ShiftWindow => ({
  id: 1,
  name: '班次',
  startTime: '09:00',
  endTime: '18:00',
  isNextDay: false,
  isRest: false,
  ...partial,
});

describe('timeToMinute', () => {
  it('正常的 HH:mm 解析为分钟数', () => {
    expect(timeToMinute('09:00')).toBe(540);
    expect(timeToMinute('18:30')).toBe(1110);
  });

  it('非法输入返回 null 而不是抛异常', () => {
    expect(timeToMinute('')).toBeNull();
    expect(timeToMinute(null)).toBeNull();
    expect(timeToMinute('9点')).toBeNull();
    expect(timeToMinute('25:00')).toBeNull();
    expect(timeToMinute('09:70')).toBeNull();
  });
});

describe('shiftEndMinute', () => {
  it('普通班次结束分钟数不含跨天位移', () => {
    expect(shiftStartMinute(shift({ startTime: '09:00' }))).toBe(540);
    expect(shiftEndMinute(shift({ startTime: '09:00', endTime: '18:00' }))).toBe(1080);
  });

  it('跨天班次结束分钟数 +1440', () => {
    expect(shiftEndMinute(shift({ startTime: '22:00', endTime: '06:00', isNextDay: true }))).toBe(
      6 * 60 + 1440,
    );
  });

  it('结束早于开始但未勾跨天（历史脏数据）也按跨天处理', () => {
    expect(shiftEndMinute(shift({ startTime: '22:00', endTime: '06:00', isNextDay: false }))).toBe(
      6 * 60 + 1440,
    );
  });
});

describe('isCrossDayOverlap（跨天班次压到第二天）', () => {
  it('前一天夜班下班 06:00 晚于当天 05:00 上班 → 重叠', () => {
    const prev = shift({ name: '夜班', startTime: '22:00', endTime: '06:00', isNextDay: true });
    const current = shift({ name: '早班', startTime: '05:00', endTime: '13:00' });
    expect(isCrossDayOverlap(prev, current)).toBe(true);
  });

  it('首尾相接（前一天 06:00 下班、当天 06:00 上班）不算重叠', () => {
    const prev = shift({ name: '夜班', startTime: '22:00', endTime: '06:00', isNextDay: true });
    const current = shift({ name: '早班', startTime: '06:00', endTime: '14:00' });
    expect(isCrossDayOverlap(prev, current)).toBe(false);
  });

  it('前一天不是跨天班次时永不相交（即便当天很早上班）', () => {
    const prev = shift({ name: '白班', startTime: '09:00', endTime: '18:00' });
    const current = shift({ name: '早班', startTime: '00:30', endTime: '08:00' });
    expect(isCrossDayOverlap(prev, current)).toBe(false);
  });

  it('休息班次不参与重叠判定（前一天休息班次 / 当天休息班次）', () => {
    const night = shift({ name: '夜班', startTime: '22:00', endTime: '06:00', isNextDay: true });
    const rest = shift({ name: '休息', startTime: '00:00', endTime: '00:00', isRest: true });
    expect(isCrossDayOverlap(rest, night)).toBe(false);
    expect(isCrossDayOverlap(night, rest)).toBe(false);
  });

  it('深夜班次（20:00–次日 04:00）压到当天 03:00 早班 → 重叠', () => {
    const prev = shift({ name: '深夜班', startTime: '20:00', endTime: '04:00', isNextDay: true });
    const current = shift({ name: '凌晨班', startTime: '03:00', endTime: '11:00' });
    expect(isCrossDayOverlap(prev, current)).toBe(true);
  });
});

describe('crossDayOverlapMessage', () => {
  it('文案含两个班次名与跨天标记，便于定位', () => {
    const message = crossDayOverlapMessage(
      shift({ name: '夜班', startTime: '22:00', endTime: '06:00', isNextDay: true }),
      shift({ name: '早班', startTime: '05:00', endTime: '13:00' }),
    );
    expect(message).toContain('夜班');
    expect(message).toContain('22:00-次日06:00');
    expect(message).toContain('早班');
    expect(message).toContain('05:00');
  });
});

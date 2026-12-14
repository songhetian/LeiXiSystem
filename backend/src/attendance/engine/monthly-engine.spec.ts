import { buildMonthly, type DailyRecord } from './monthly-engine';

function daily(overrides: Partial<DailyRecord> = {}): DailyRecord {
  return {
    workDate: '2026-11-02',
    status: 'normal',
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeWeekdayMinutes: 0,
    overtimeWeekendMinutes: 0,
    overtimeHolidayMinutes: 0,
    leaveMinutes: 0,
    unpaidLeaveMinutes: 0,
    ...overrides,
  };
}

describe('月报聚合 buildMonthly（钉钉口径补充字段）', () => {
  it('休息天数只统计 weekend / holiday 状态', () => {
    const result = buildMonthly([
      daily(),
      daily({ status: 'weekend' }),
      daily({ status: 'holiday' }),
      daily({ status: 'leave', leaveMinutes: 480 }),
    ]);
    expect(result.restDays).toBe(2);
    expect(result.workDays).toBe(1);
  });

  it('工作时长按日报 workMinutes 累加', () => {
    const result = buildMonthly([daily({ workMinutes: 480 }), daily({ workMinutes: 510 })]);
    expect(result.workMinutes).toBe(990);
  });

  it('严重迟到是迟到的子集，不叠加计数', () => {
    const result = buildMonthly([
      daily({ status: 'late', lateMinutes: 5, lateLevel: 'normal' }),
      daily({ status: 'late', lateMinutes: 35, lateLevel: 'serious' }),
    ]);
    expect(result.lateCount).toBe(2);
    expect(result.seriousLateCount).toBe(1);
    expect(result.seriousLateMinutes).toBe(35);
    expect(result.totalLateMinutes).toBe(40);
  });

  it('旷工迟到同时计入严重迟到分项（保证两列相加对得上总数）', () => {
    const result = buildMonthly([daily({ status: 'late', lateMinutes: 90, lateLevel: 'absent_late' })]);
    expect(result.lateCount).toBe(1);
    expect(result.absentLateCount).toBe(1);
    expect(result.seriousLateCount).toBe(1);
    expect(result.seriousLateMinutes).toBe(90);
  });

  it('未落库分级的旧数据默认按普通迟到（不因缺字段而漏算）', () => {
    const result = buildMonthly([daily({ status: 'late', lateMinutes: 45 })]);
    expect(result.seriousLateCount).toBe(0);
    expect(result.lateCount).toBe(1);
  });

  it('上班/下班缺卡分别计数', () => {
    const result = buildMonthly([
      daily({ missingIn: true }),
      daily({ missingOut: true }),
      daily({ missingOut: true }),
    ]);
    expect(result.missingInCount).toBe(1);
    expect(result.missingOutCount).toBe(2);
  });

  it('加班三桶之和恒等于总加班小时', () => {
    const result = buildMonthly([
      daily({ overtimeWeekdayMinutes: 60, overtimeWeekendMinutes: 120, overtimeHolidayMinutes: 30 }),
    ]);
    expect(result.overtimeHours).toBe(3.5);
    expect(result.overtimeWeekdayHours + result.overtimeWeekendHours + result.overtimeHolidayHours).toBe(
      3.5,
    );
  });

  it('应出勤天数含请假与旷工，不含休息日/节假日', () => {
    const result = buildMonthly([
      daily({ status: 'normal' }),
      daily({ status: 'leave', leaveMinutes: 480 }),
      daily({ status: 'absent' }),
      daily({ status: 'weekend' }),
      daily({ status: 'holiday' }),
    ]);
    // 应出勤 = 正常 + 请假 + 旷工 = 3；出勤 = 1
    expect(result.shouldWorkDays).toBe(3);
    expect(result.workDays).toBe(1);
    expect(result.attendanceRate).toBe(33.33);
  });

  it('出勤率在无应出勤时取 0（不冒充 100%）', () => {
    const result = buildMonthly([daily({ status: 'weekend' }), daily({ status: 'holiday' })]);
    expect(result.shouldWorkDays).toBe(0);
    expect(result.attendanceRate).toBe(0);
  });

  it('满勤时出勤率为 100', () => {
    const result = buildMonthly([daily(), daily(), daily()]);
    expect(result.attendanceRate).toBe(100);
  });

  it('迟到累计折算旷工：每 N 次折 1 天，向下取整且不并入 absentDays', () => {
    const dailies = [
      daily({ status: 'late', lateMinutes: 5 }),
      daily({ status: 'late', lateMinutes: 5 }),
      daily({ status: 'late', lateMinutes: 5 }),
      daily({ status: 'absent' }),
    ];

    const off = buildMonthly(dailies);
    expect(off.lateToAbsentDays).toBe(0);

    const on = buildMonthly(dailies, { lateToAbsentCount: 2 });
    expect(on.lateToAbsentDays).toBe(1);
    expect(on.absentDays).toBe(1); // 真实旷工不被折算污染
    expect(on.lateCount).toBe(3);
  });

  it('折算阈值为 0 / 非法时不折算', () => {
    const dailies = [daily({ status: 'late', lateMinutes: 5 })];
    expect(buildMonthly(dailies, { lateToAbsentCount: 0 }).lateToAbsentDays).toBe(0);
    expect(buildMonthly(dailies, { lateToAbsentCount: -3 }).lateToAbsentDays).toBe(0);
  });
});

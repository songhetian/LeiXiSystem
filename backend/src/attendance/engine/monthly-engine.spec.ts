import { buildMonthly, type DailyRecord } from './monthly-engine';

function daily(overrides: Partial<DailyRecord> = {}): DailyRecord {
  return {
    workDate: '2026-11-02',
    status: 'normal',
    lateMinutes: 0,
    earlyMinutes: 0,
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

  it('加班小时来自已批申请（options.overtimeHours），三桶之和恒等于总加班小时', () => {
    const result = buildMonthly([daily()], {
      overtimeHours: { weekday: 1, weekend: 2, holiday: 0.5 },
    });
    expect(result.overtimeHours).toBe(3.5);
    expect(result.overtimeWeekdayHours).toBe(1);
    expect(result.overtimeWeekendHours).toBe(2);
    expect(result.overtimeHolidayHours).toBe(0.5);
    expect(result.overtimeWeekdayHours + result.overtimeWeekendHours + result.overtimeHolidayHours).toBe(
      3.5,
    );
  });

  it('未传加班申请小时时加班为 0（日报不再推算加班）', () => {
    const result = buildMonthly([daily({ status: 'weekend' })]);
    expect(result.overtimeHours).toBe(0);
    expect(result.overtimeWeekdayHours).toBe(0);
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
    expect(buildMonthly(dailies, { lateToAbsentCount: Number.NaN }).lateToAbsentDays).toBe(0);
    expect(buildMonthly(dailies, { lateToAbsentCount: Number.POSITIVE_INFINITY }).lateToAbsentDays).toBe(0);
  });

  it('迟到累计折算边界：不足 N 次不折算，正好 N 次折 1 天，N=1 时每次折 1 天', () => {
    const lates = (n: number) =>
      Array.from({ length: n }, () => daily({ status: 'late', lateMinutes: 5 }));
    expect(buildMonthly(lates(7), { lateToAbsentCount: 4 }).lateToAbsentDays).toBe(1);
    expect(buildMonthly(lates(8), { lateToAbsentCount: 4 }).lateToAbsentDays).toBe(2);
    expect(buildMonthly(lates(7), { lateToAbsentCount: 1 }).lateToAbsentDays).toBe(7);
    expect(buildMonthly(lates(3), { lateToAbsentCount: 4 }).lateToAbsentDays).toBe(0);
  });

  it('31 天月 / 闰年 2 月 29 日 / 366 天全年均可完整聚合', () => {
    const month31 = Array.from({ length: 31 }, () => daily({ workMinutes: 480 }));
    const r31 = buildMonthly(month31);
    expect(r31.workDays).toBe(31);
    expect(r31.shouldWorkDays).toBe(31);
    expect(r31.attendanceRate).toBe(100);
    expect(r31.workMinutes).toBe(31 * 480);

    const leapFeb = [
      daily({ workDate: '2024-02-28' }),
      daily({ workDate: '2024-02-29' }),
    ];
    expect(buildMonthly(leapFeb).shouldWorkDays).toBe(2);

    const year366 = Array.from({ length: 366 }, () => daily());
    const r366 = buildMonthly(year366);
    expect(r366.workDays).toBe(366);
    expect(r366.shouldWorkDays).toBe(366);
    expect(r366.attendanceRate).toBe(100);
  });

  it('跨年日期（12-31 与次年 01-01）一并聚合，不因跨年丢天', () => {
    const result = buildMonthly([
      daily({ workDate: '2026-12-31' }),
      daily({ workDate: '2027-01-01', status: 'late', lateMinutes: 12 }),
    ]);
    expect(result.workDays).toBe(2);
    expect(result.shouldWorkDays).toBe(2);
    expect(result.lateCount).toBe(1);
    expect(result.totalLateMinutes).toBe(12);
  });

  it('出勤状态边界：abnormal / half_absent / makeup 计入出勤，leave / absent 不计入但计入应出勤', () => {
    const result = buildMonthly([
      daily({ status: 'abnormal' }),
      daily({ status: 'half_absent' }),
      daily({ status: 'makeup' }),
      daily({ status: 'leave', leaveMinutes: 480 }),
      daily({ status: 'absent' }),
      daily({ status: 'weekend' }),
      daily({ status: 'holiday' }),
    ]);
    expect(result.workDays).toBe(3);
    expect(result.shouldWorkDays).toBe(5);
    expect(result.absentDays).toBe(1);
    expect(result.restDays).toBe(2);
    expect(result.leaveMinutes).toBe(480);
  });

  it('工作时长负值归 0、小数向下取整，缺失字段按 0', () => {
    const result = buildMonthly([
      daily({ workMinutes: -30 }),
      daily({ workMinutes: 90.9 }),
      { workDate: '2026-11-03', status: 'normal', lateMinutes: 0, earlyMinutes: 0, leaveMinutes: 0, unpaidLeaveMinutes: 0 },
    ]);
    expect(result.workMinutes).toBe(90);
  });

  it('NaN / Infinity 分钟与加班小时不污染月报（全部收敛为有限数）', () => {
    const result = buildMonthly(
      [
        daily({
          status: 'late',
          lateMinutes: Number.NaN,
          earlyMinutes: Number.POSITIVE_INFINITY,
          leaveMinutes: Number.NaN,
          unpaidLeaveMinutes: Number.POSITIVE_INFINITY,
          workMinutes: Number.NaN,
        }),
        daily({
          status: 'early',
          lateMinutes: Number.NEGATIVE_INFINITY,
          earlyMinutes: Number.NaN,
          leaveMinutes: Number.POSITIVE_INFINITY,
          unpaidLeaveMinutes: Number.NaN,
          workMinutes: Number.POSITIVE_INFINITY,
        }),
      ],
      {
        overtimeHours: {
          weekday: Number.NaN,
          weekend: Number.POSITIVE_INFINITY,
          holiday: Number.NEGATIVE_INFINITY,
        },
      },
    );

    const numericKeys: Array<keyof typeof result> = [
      'workDays',
      'shouldWorkDays',
      'attendanceRate',
      'restDays',
      'workMinutes',
      'lateCount',
      'seriousLateCount',
      'seriousLateMinutes',
      'absentLateCount',
      'earlyCount',
      'totalLateMinutes',
      'totalEarlyMinutes',
      'absentDays',
      'lateToAbsentDays',
      'missingInCount',
      'missingOutCount',
      'leaveMinutes',
      'unpaidLeaveMinutes',
      'overtimeHours',
      'overtimeWeekdayHours',
      'overtimeWeekendHours',
      'overtimeHolidayHours',
    ];
    for (const key of numericKeys) {
      expect(Number.isFinite(result[key] as number)).toBe(true);
    }
    expect(result.totalLateMinutes).toBe(0);
    expect(result.totalEarlyMinutes).toBe(0);
    expect(result.leaveMinutes).toBe(0);
    expect(result.unpaidLeaveMinutes).toBe(0);
    expect(result.workMinutes).toBe(0);
    expect(result.overtimeHours).toBe(0);
  });

  it('加班三桶含多小数累加时总加班恒等于三桶之和', () => {
    const result = buildMonthly([daily()], {
      overtimeHours: { weekday: 0.1, weekend: 0.2, holiday: 0.30000000000000004 },
    });
    expect(result.overtimeHours).toBe(0.6);
    expect(
      result.overtimeWeekdayHours + result.overtimeWeekendHours + result.overtimeHolidayHours,
    ).toBeCloseTo(result.overtimeHours, 10);
  });
});

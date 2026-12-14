// S25 · 请假按假期类型分桶（domain 纯函数，零框架依赖）
//
// 依据钉钉《考勤报表》：请假一栏下面按假期类型各列一组（事假/调休/病假/年假/…），
// 每类同时给「小时」与「天」。本系统原月报只有一个 leaveMinutes 汇总，于是：
//   - 有薪年假与无薪事假在月报里长得一样，算薪只能拿 unpaidLeaveMinutes 硬蒙；
//   - 页面无法回答「这个月请假都请到哪去了」；
//   - 调休额度消耗无从核对（见 overtime-compensation.ts 的余额推导）。
//
// 单位口径：LeaveRecord.days 一律存「天当量」（半天 = 0.5，1 小时假 = 1/8 天），
// 假期类型的 unit 只决定**展示**成小时还是天，不改变存储含义，
// 否则同一条记录会因单位不同而算出两种天数。

/** 8 小时 = 1 天：与月报 leaveMinutes 折算、S06 调休换算保持一致 */
export const MINUTES_PER_WORK_DAY = 480;

export interface LeaveBucketInput {
  vacationTypeId: number | null;
  vacationTypeCode: string;
  vacationTypeName: string;
  /** 假期计量单位：day / hour（仅影响展示） */
  unit: string;
  /** 有薪假不取消全勤奖，也不计入 unpaidMinutes */
  isPaid: boolean;
  /** 落在统计月内的请假天数（已按月裁剪） */
  days: number;
}

export interface LeaveBucket {
  vacationTypeId: number | null;
  vacationTypeCode: string;
  vacationTypeName: string;
  minutes: number;
  days: number;
  unit: string;
  unpaidMinutes: number;
}

function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * 按假期类型累加，输出可直接落库的明细行。
 *
 * 同一类型多条记录合并成一行（月报里一类假期只有一格），
 * 空类型名回落成 code，避免页面上出现无标签的「未知」行。
 */
export function bucketLeaveByType(records: readonly LeaveBucketInput[]): LeaveBucket[] {
  const map = new Map<string, LeaveBucket>();

  for (const record of records) {
    const days = Number(record.days ?? 0);
    if (!Number.isFinite(days) || days <= 0) continue;
    const code = record.vacationTypeCode || 'unknown';
    const minutes = Math.round(days * MINUTES_PER_WORK_DAY);
    const existing = map.get(code);
    if (existing) {
      existing.days = round2(existing.days + days);
      existing.minutes += minutes;
      if (!record.isPaid) existing.unpaidMinutes += minutes;
      continue;
    }
    map.set(code, {
      vacationTypeId: record.vacationTypeId ?? null,
      vacationTypeCode: code,
      vacationTypeName: record.vacationTypeName || code,
      minutes,
      days: round2(days),
      unit: record.unit === 'hour' ? 'hour' : 'day',
      unpaidMinutes: record.isPaid ? 0 : minutes,
    });
  }

  // 稳定排序：按天数倒序，天数相同的按 code 升序，保证同一份数据重复生成顺序一致
  return [...map.values()].sort(
    (a, b) => b.days - a.days || a.vacationTypeCode.localeCompare(b.vacationTypeCode),
  );
}

/** 两个 YYYY-MM-DD（UTC 业务日）之间相差的自然日数，含首尾 */
function inclusiveDays(from: string, to: string): number {
  const a = Date.UTC(
    Number(from.slice(0, 4)),
    Number(from.slice(5, 7)) - 1,
    Number(from.slice(8, 10)),
  );
  const b = Date.UTC(
    Number(to.slice(0, 4)),
    Number(to.slice(5, 7)) - 1,
    Number(to.slice(8, 10)),
  );
  return Math.floor((b - a) / 86_400_000) + 1;
}

/** 某月的首末日（YYYY-MM-DD） */
export function monthBounds(month: string): { start: string; end: string } {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, '0')}` };
}

export interface LeaveRangeInput {
  start: string;
  end: string;
  days: number;
  month: string;
}

/**
 * 跨月请假按自然日占比裁剪到统计月。
 *
 * 为什么要裁剪：请假单记的是「整段请假共 X 天」，而月报要的是「本月占几天」。
 * 一个月 20 天的请假若整段算给首月，次月的月报就会算 0 天请假并照发全勤奖。
 * 用自然日占比而不是按工作日精算，是因为工作日占比依赖排班，
 * 而已有日报里的 leaveDays 才是工作日口径的真相 —— 本函数只用于
 * 「按类型分桶」这类需要事前拆分的展示统计，不参与扣款。
 */
export function prorateLeaveDays(input: LeaveRangeInput): number {
  const total = inclusiveDays(input.start, input.end);
  if (total <= 0) return 0;
  const { start: monthStart, end: monthEnd } = monthBounds(input.month);
  const overlapStart = input.start > monthStart ? input.start : monthStart;
  const overlapEnd = input.end < monthEnd ? input.end : monthEnd;
  if (overlapStart > overlapEnd) return 0;
  const overlap = inclusiveDays(overlapStart, overlapEnd);
  const days = Number(input.days ?? 0);
  if (!Number.isFinite(days) || days <= 0) return 0;
  return round2((days * overlap) / total);
}

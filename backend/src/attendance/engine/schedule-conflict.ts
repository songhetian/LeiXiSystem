// S25 · 排班时间冲突（domain 纯函数，零框架依赖）
//
// 背景：排班唯一键是 (employeeId, workDate)，只能约束「同一天不能排两次」，
// 管不住「跨天班次压到第二天」。夜班 22:00–06:00 排在周一后，再排周二 05:00 的早班，
// 两条记录都合法入库，员工在 05:00 同时「属于」周一的下班前时段与周二的上班时段：
// 打卡归位、加班拆分、日报首末卡全部打架，而考勤页面上看不出任何异常。
// 平台口径（钉钉/飞书考勤）在排班保存时即拦截「班次时间重叠」，
// 这里把判定收敛为纯函数，单条创建、批量排班、编辑三条入口共用同一份规则。

/** 班次时间窗口（Shift 表与引擎共用字段） */
export interface ShiftWindow {
  id: number;
  name: string;
  /** 'HH:mm' */
  startTime: string;
  /** 'HH:mm' */
  endTime: string;
  /** 结束时刻落到次日 */
  isNextDay: boolean;
  /** 休息班次不占用工作时间，不参与重叠判定 */
  isRest?: boolean;
}

/** 单次批量排班的最大条数（一次最大 500 条，超出应拆分请求） */
export const MAX_SCHEDULE_BATCH_ITEMS = 500;

/** 单次批量排班的最大日期跨度（天）：防止误传「十年」级日期区间把事务拖死 */
export const MAX_SCHEDULE_BATCH_SPAN_DAYS = 366;

const DAY_MINUTES = 1440;

/** 'HH:mm' → 分钟数；非法格式返回 null（不抛异常，由调用方决定兜底） */
export function timeToMinute(value: string | null | undefined): number | null {
  if (!value) return null;
  const matched = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!matched) return null;
  const hour = Number(matched[1]);
  const minute = Number(matched[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 班次开始分钟数（当天 0 点为原点） */
export function shiftStartMinute(shift: ShiftWindow): number {
  return timeToMinute(shift.startTime) ?? 0;
}

/**
 * 班次结束分钟数：跨天或「结束早于开始」时 +1440。
 * 数据里 endTime <= startTime 但 isNextDay=false 的情况（历史脏数据/漏勾）也按跨天处理，
 * 否则下班时刻变成一个更早的时间点，重叠判定会把夜班当成 0 长度。
 */
export function shiftEndMinute(shift: ShiftWindow): number {
  const start = shiftStartMinute(shift);
  const end = timeToMinute(shift.endTime) ?? start;
  if (shift.isNextDay || end <= start) return end + DAY_MINUTES;
  return end;
}

/**
 * 前一天班次与当天班次是否时间重叠。
 *
 * 以前一天 0 点为时间轴原点：当天班次上班时刻 = 1440 + startMin，
 * 前一天班次的结束时刻 = endMin（跨天已 +1440）。
 * 只有跨天班次才可能越过 1440，故「前一天不是跨天班次」时恒不重叠。
 * 首尾相接（前一天 06:00 下班、当天 06:00 上班）不算重叠 —— 连续排班是合法诉求。
 */
export function isCrossDayOverlap(prev: ShiftWindow, current: ShiftWindow): boolean {
  if (prev.isRest || current.isRest) return false;
  const currentStart = DAY_MINUTES + shiftStartMinute(current);
  return shiftEndMinute(prev) > currentStart;
}

/** 冲突提示文案（带上两个班次名与时间，便于管理员直接定位） */
export function crossDayOverlapMessage(prev: ShiftWindow, current: ShiftWindow): string {
  const prevEnd = prev.isNextDay ? `次日${prev.endTime}` : prev.endTime;
  return `与前一天班次「${prev.name}」（${prev.startTime}-${prevEnd}）时间重叠，当天班次「${current.name}」${current.startTime} 上班，请先调整前一天排班`;
}

/** 日期键 YYYY-MM-DD（workDate 是 @db.Date，按 UTC 取日期部分与库中一致） */
export function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 前一天（workDate 为 UTC 午夜，减 86400000 即前一业务日） */
export function previousDate(date: Date): Date {
  return new Date(date.getTime() - 24 * 60 * 60 * 1000);
}

/** 两个日期相差的天数（绝对值） */
export function spanDays(a: Date, b: Date): number {
  return Math.abs(Math.round((a.getTime() - b.getTime()) / (24 * 60 * 60 * 1000)));
}

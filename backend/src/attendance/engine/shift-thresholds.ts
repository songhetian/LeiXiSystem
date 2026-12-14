// S25 · 班次口径：迟到/早退宽限与打卡分钟归位（domain 纯函数，零框架依赖）
//
// 为什么需要这个模块：阈值（lateThreshold / earlyThreshold / useGlobalThreshold）与
// 提前打卡窗口（earlyClockInMinutes）此前**只在打卡链路**（punch.service）消费，
// 日报重算（attendance-daily.service → buildDaily）完全没有阈值概念。于是同一行
// 会因「谁最后写」得出两种结果：打卡时判 normal（在宽限内），次日 02:00 全量重算
// 又被改成 late。口径漂移比阈值本身更伤数据可信度，故阈值解析与归位规则集中在此，
// 打卡与重算两条路径共用同一份判定。

/** 班次侧阈值来源（Shift 表的三个字段） */
export interface ShiftThresholdSource {
  useGlobalThreshold?: boolean;
  lateThreshold?: number;
  earlyThreshold?: number;
}

/** 全局阈值（SystemSetting group='attendance' 的三个键） */
export interface GlobalThresholds {
  /** 迟到宽限分钟数：打卡晚于班次开始但不超过该值，不计迟到 */
  lateThreshold: number;
  /** 早退宽限分钟数：离岗早于班次结束但不超过该值，不计早退 */
  earlyThreshold: number;
  /** 允许提前到岗打卡的窗口（分钟），也决定打卡归位时「当天」的下界 */
  earlyClockInMinutes: number;
}

/** 解析后的生效阈值 */
export interface ResolvedThresholds {
  lateGrace: number;
  earlyGrace: number;
  earlyClockIn: number;
}

/**
 * 缺省值：宽限默认 **0**（钉钉默认不宽限），与旧实现「迟到 1 分钟即记迟到」保持一致，
 * 避免上线即改变全公司历史口径；管理员显式配置后才会生效。
 */
export const DEFAULT_GLOBAL_THRESHOLDS: Readonly<GlobalThresholds> = {
  lateThreshold: 0,
  earlyThreshold: 0,
  earlyClockInMinutes: 60,
};

/** 非负整数归一（DB 里是 Int，但 settings 存的是字符串，需防 NaN/负数） */
function nonNegative(value: number | undefined, fallback = 0): number {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) {
    return fallback;
  }
  return Math.max(0, Math.floor(Number(value)));
}

/**
 * 生效阈值 = 班次声明 useGlobalThreshold 时取全局，否则取班次自身的阈值。
 * `useGlobalThreshold` 缺省视为 true（与 Shift 表默认值一致）。
 */
export function resolveShiftThresholds(
  shift: ShiftThresholdSource,
  globals: Partial<GlobalThresholds> = {},
): ResolvedThresholds {
  const globalLate = nonNegative(globals.lateThreshold, DEFAULT_GLOBAL_THRESHOLDS.lateThreshold);
  const globalEarly = nonNegative(globals.earlyThreshold, DEFAULT_GLOBAL_THRESHOLDS.earlyThreshold);
  const globalEarlyClockIn = nonNegative(
    globals.earlyClockInMinutes,
    DEFAULT_GLOBAL_THRESHOLDS.earlyClockInMinutes,
  );
  const useGlobal = shift.useGlobalThreshold !== false;
  return {
    lateGrace: useGlobal ? globalLate : nonNegative(shift.lateThreshold),
    earlyGrace: useGlobal ? globalEarly : nonNegative(shift.earlyThreshold),
    earlyClockIn: globalEarlyClockIn,
  };
}

/**
 * 宽限判定：原始偏差在宽限内 → 0（免责）；超出宽限 → **按实际偏差全额计**。
 *
 * 与 punch.service 的 `now - shiftStart > threshold` 判定完全等价：
 * 那里判定超阈值后 lateMinutes 取的是全额偏差，不是「偏差 - 阈值」。
 * 若此处改成扣减宽限，同一行在打卡与重算两条路径上又会差出一个宽限值。
 */
export function applyGrace(rawMinutes: number, grace: number): number {
  if (!Number.isFinite(rawMinutes) || rawMinutes <= 0) return 0;
  return rawMinutes > nonNegative(grace) ? Math.floor(rawMinutes) : 0;
}

/** 加班侧允许的最大归位窗口：超出下班 8 小时的打卡不再往后推一天 */
const OVERTIME_ALIGN_WINDOW = 480;

export interface AlignContext {
  /** 是否跨天班次（结束时间落到次日） */
  isNextDay: boolean;
  /** 班次开始分钟数（0–1439） */
  startMin: number;
  /** 班次结束分钟数（跨天已 +1440） */
  endMin: number;
  /** 提前到岗窗口（分钟）：早于「开始 - 窗口」的打卡不再是当天上班卡 */
  earlyClockIn: number;
}

/**
 * 把「当天 0–1439 的打卡分钟」归位到班次时间轴。
 *
 * 旧实现是 `isNextDay && m < startMin ? m + 1440`：跨天班次（22:00–06:00）里
 * 员工 21:00 提前到岗打卡，m=1260 < 1320 被推到次日 21:00，首卡瞬间变成末卡，
 * 当天直接算出 17 小时加班。正确口径是：只有真正落在**次日凌晨**的打卡才 +1440，
 * 「开始前 earlyClockIn 分钟内」的打卡仍属当天。
 *
 * 非跨天班次不做位移，保持原样（当天的卡就按当天小时数理解）。
 */
export function alignPunchMinute(minute: number, ctx: AlignContext): number {
  const raw = ((Math.floor(minute) % 1440) + 1440) % 1440;
  if (!ctx.isNextDay) return raw;

  const lowerBound = ctx.startMin - nonNegative(ctx.earlyClockIn);
  if (raw >= lowerBound) return raw;

  const shifted = raw + 1440;
  // 位移后仍在下班 + 8 小时内 → 认定为次日凌晨的卡；否则保留原值（异常数据不放大成加班）
  return shifted <= ctx.endMin + OVERTIME_ALIGN_WINDOW ? shifted : raw;
}

// S25 · 迟到分级与缺卡方向（domain 纯函数，零框架依赖）
//
// 依据公司真实导出的钉钉《考勤报表 2026-11》：
//   钉钉把迟到拆成三列 —— 迟到 / 严重迟到 / 旷工迟到，并把「缺卡」拆成
//   上班缺卡 / 下班缺卡。本系统原先只有一个迟到分钟数和一个 missing_punch 异常，
//   于是月报回答不了「这个人这个月是偶尔迟到还是长期旷工迟到」，
//   也算不出「上班缺卡还是下班缺卡」（补卡时的方向判定同样无从下手）。
//
// 口径：严重/旷工迟到是「迟到」的子集，不叠加计数 ——
//   算薪迟到扣款仍按全部迟到天数计，分级只用于展示与单独追责。

/** 迟到分级：normal 普通 / serious 严重 / absent_late 旷工迟到 */
export type LateLevel = 'normal' | 'serious' | 'absent_late';

export interface LateLevelThresholds {
  /** 达到该分钟数即为严重迟到 */
  seriousLateMinutes: number;
  /** 达到该分钟数即为旷工迟到（按旷工半天处理） */
  absentLateMinutes: number;
}

/**
 * 缺省阈值与钉钉默认一致：迟到 30 分钟以上算严重迟到，60 分钟以上算旷工迟到。
 * 注意这两个值**不参与**迟到判定本身（迟到判定仍只看宽限 lateThreshold），
 * 只影响分级展示与分项统计，因此改动它们不会改变任何人的迟到次数。
 */
export const DEFAULT_LATE_LEVEL_THRESHOLDS: Readonly<LateLevelThresholds> = {
  seriousLateMinutes: 30,
  absentLateMinutes: 60,
};

function nonNegative(value: number | undefined, fallback: number): number {
  // 负数不是「0 分钟阈值」，而是配置非法：回退默认值，避免旷工阈值被算成 0
  // 从而把每一次 1 分钟迟到都判成旷工迟到。
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return fallback;
  const n = Math.floor(Number(value));
  return n < 0 ? fallback : n;
}

/** 归一阈值：旷工阈值必须 ≥ 严重阈值，否则分级会出现空档 */
export function normalizeLateLevelThresholds(
  input: Partial<LateLevelThresholds> = {},
): LateLevelThresholds {
  const serious = nonNegative(
    input.seriousLateMinutes,
    DEFAULT_LATE_LEVEL_THRESHOLDS.seriousLateMinutes,
  );
  const absent = nonNegative(
    input.absentLateMinutes,
    DEFAULT_LATE_LEVEL_THRESHOLDS.absentLateMinutes,
  );
  return {
    seriousLateMinutes: serious,
    absentLateMinutes: Math.max(serious, absent),
  };
}

/**
 * 迟到分钟 → 分级。未迟到返回 null（调用方据此区分「不迟到」与「普通迟到」）。
 * 边界取「达到即算」：正好 30 分钟 → 严重迟到，正好 60 分钟 → 旷工迟到。
 */
export function resolveLateLevel(
  lateMinutes: number,
  thresholds: Partial<LateLevelThresholds> = {},
): LateLevel | null {
  if (!Number.isFinite(lateMinutes) || lateMinutes <= 0) return null;
  const t = normalizeLateLevelThresholds(thresholds);
  const minutes = Math.floor(lateMinutes);
  if (minutes >= t.absentLateMinutes) return 'absent_late';
  if (minutes >= t.seriousLateMinutes) return 'serious';
  return 'normal';
}

export interface MissingPunchInput {
  /** 当天有效打卡次数 */
  punchCount: number;
  /** 首次打卡（归位后的分钟数），无卡为 null */
  firstMinute: number | null;
  /** 末次打卡（归位后的分钟数），无卡为 null */
  lastMinute: number | null;
  /** 班次开始分钟数（跨天已 +1440） */
  shiftStartMinute: number;
  /** 班次结束分钟数（跨天已 +1440） */
  shiftEndMinute: number;
}

export interface MissingPunchResult {
  missingIn: boolean;
  missingOut: boolean;
}

/**
 * 缺卡方向判定。
 *
 * - 0 次打卡：不是缺卡，是缺勤（全天无出勤），交给 absent 口径处理；
 * - 2 次及以上：首末卡都齐，不算缺卡（>4 次属异常打卡，走 abnormal）；
 * - 恰好 1 次：落在班次中点之前 → 缺下班卡；之后 → 缺上班卡。
 *   用中点而非「开始/结束」比较，是因为提前到岗与延后离岗都很常见，
 *   只有「班次中段唯一的一张卡」才能可靠指向缺的是哪一头。
 */
export function resolveMissingPunch(input: MissingPunchInput): MissingPunchResult {
  const none: MissingPunchResult = { missingIn: false, missingOut: false };
  const count = Number(input.punchCount ?? 0);
  if (count <= 0 || count >= 2) return none;

  const single = input.firstMinute ?? input.lastMinute;
  if (single === null || single === undefined || !Number.isFinite(single)) return none;

  const mid = (input.shiftStartMinute + input.shiftEndMinute) / 2;
  return single < mid
    ? { missingIn: false, missingOut: true }
    : { missingIn: true, missingOut: false };
}

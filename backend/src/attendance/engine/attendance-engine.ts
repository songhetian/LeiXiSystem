// S07 · 考勤规则引擎（domain 纯函数，零框架依赖）
// 依据：CONTEXT.md 业务规则、spec 2.2、prototypes/engine-demo.mjs 验证结论
// 规则 C1：跨天班次按班次归属日归集
// 规则 C3：首次=上班卡、最后一次=下班卡；>4 次标记异常
// 规则 C5（2026-12-17，ADR-0041）：引擎不再产出加班时长 —— 加班以已批加班申请的起止时间为准
// 规则 C6（S25）：迟到/早退先过宽限判定，打卡归位遵循提前到岗窗口（见 shift-thresholds.ts）

import { alignPunchMinute, applyGrace } from './shift-thresholds';

export interface Shift {
  start: string;
  end: string;
  isNextDay: boolean;
  /** 班次休息时长（分钟）：算「工作时长」时要扣掉，避免把午休算成工作时间 */
  restDuration?: number;
}

export interface PunchLog {
  time: string;
}

/**
 * 判定口径参数（缺省即旧口径，向后兼容）。
 * 阈值来源见 shift-thresholds.ts —— 打卡链路与重算链路必须用同一份解析结果，
 * 否则「打卡判 normal、重算判 late」的漂移会再次出现。
 */
export interface BuildDailyOptions {
  /** 迟到宽限分钟数：宽限内免责，超出按实际偏差全额计 */
  lateGrace?: number;
  /** 早退宽限分钟数，规则同上 */
  earlyGrace?: number;
  /** 提前到岗窗口：早于「开始 - 窗口」的打卡不归到当天上班卡 */
  earlyClockIn?: number;
}

export interface DailyResult {
  punchCount: number;
  firstPunch: string | null;
  lastPunch: string | null;
  /** 首/末卡在班次时间轴上的分钟数（跨天已 +1440），供缺卡方向判定使用 */
  firstMinute: number | null;
  lastMinute: number | null;
  lateMinutes: number;
  earlyMinutes: number;
  /** 实际工作时长（分钟）= 首末卡跨度 − 班次休息时长，负值归 0 */
  workMinutes: number;
  status: 'normal' | 'late' | 'early' | 'late_early' | 'abnormal' | 'absent';
}

function toMin(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function toHM(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function buildDaily(
  punchLogs: PunchLog[],
  shift: Shift,
  options: BuildDailyOptions = {},
): DailyResult {
  if (!punchLogs.length) {
    return {
      punchCount: 0,
      firstPunch: null,
      lastPunch: null,
      firstMinute: null,
      lastMinute: null,
      lateMinutes: 0,
      earlyMinutes: 0,
      workMinutes: 0,
      status: 'absent',
    };
  }

  const startMin = toMin(shift.start);
  const rawEndMin = toMin(shift.end);
  const endMin = shift.isNextDay && rawEndMin < startMin ? rawEndMin + 1440 : rawEndMin;

  const times = punchLogs
    .map((p) => ({
      ...p,
      min: alignPunchMinute(toMin(p.time), {
        isNextDay: shift.isNextDay,
        startMin,
        endMin,
        earlyClockIn: options.earlyClockIn ?? 0,
      }),
    }))
    .sort((a, b) => a.min - b.min);

  const first = times[0];
  const last = times[times.length - 1];

  // 单次打卡无法同时证明到岗与离岗：按班次中点判定缺的是哪一头（与 resolveMissingPunch 同口径），
  // 只对「有卡的那一侧」做迟到/早退判定。此前把唯一一张卡同时当首末卡，
  // 09:00 上班卡会被算出 540 分钟早退（18:00 - 09:00），把缺卡日误判成严重早退。
  const midMin = (startMin + endMin) / 2;
  const isSinglePunch = times.length === 1;
  const singleIsClockInSide = isSinglePunch && first.min < midMin;
  const lateRaw =
    isSinglePunch && !singleIsClockInSide ? 0 : first.min > startMin ? first.min - startMin : 0;
  const earlyRaw =
    isSinglePunch && singleIsClockInSide ? 0 : last.min < endMin ? endMin - last.min : 0;
  // 宽限只作用于迟到/早退的**判定**
  const lateMinutes = applyGrace(lateRaw, options.lateGrace ?? 0);
  const earlyMinutes = applyGrace(earlyRaw, options.earlyGrace ?? 0);
  // 工作时长扣掉班次休息时长；只打一次卡时跨度为 0，工作时长也是 0（无下班卡无法证明干了多久）
  const restRaw = Math.floor(Number(shift.restDuration ?? 0));
  const restDuration = Number.isFinite(restRaw) ? Math.max(0, restRaw) : 0;
  const workMinutes = Math.max(0, last.min - first.min - restDuration);

  let status: DailyResult['status'] = 'normal';
  if (times.length > 4) {
    status = 'abnormal';
  } else if (lateMinutes > 0 && earlyMinutes > 0) {
    status = 'late_early';
  } else if (lateMinutes > 0) {
    status = 'late';
  } else if (earlyMinutes > 0) {
    status = 'early';
  }

  return {
    punchCount: times.length,
    firstPunch: toHM(first.min),
    lastPunch: toHM(last.min),
    firstMinute: first.min,
    lastMinute: last.min,
    lateMinutes,
    earlyMinutes,
    workMinutes,
    status,
  };
}

/**
 * 休息日 / 法定节假日**没有排班**时的到岗记录。
 *
 * 日报原本只按排班循环生成，因此「周末/节假日到岗但没排班」根本不会产生日报，
 * 出勤事实丢失。此函数为这类日子提供基础结果：
 *  - 没有班次可比对，故不判定迟到/早退；
 *  - 只记录首末卡与工作时长（首末卡跨度）；加班不再从打卡推算（ADR-0041）。
 */
export function buildRestDayDaily(punchLogs: PunchLog[]): DailyResult {
  if (!punchLogs.length) {
    return {
      punchCount: 0,
      firstPunch: null,
      lastPunch: null,
      firstMinute: null,
      lastMinute: null,
      lateMinutes: 0,
      earlyMinutes: 0,
      workMinutes: 0,
      status: 'absent',
    };
  }

  const times = punchLogs
    .map((p) => ({ ...p, min: toMin(p.time) }))
    .sort((a, b) => a.min - b.min);

  const first = times[0];
  const last = times[times.length - 1];

  return {
    punchCount: times.length,
    firstPunch: toHM(first.min),
    lastPunch: toHM(last.min),
    firstMinute: first.min,
    lastMinute: last.min,
    lateMinutes: 0,
    earlyMinutes: 0,
    workMinutes: last.min > first.min ? last.min - first.min : 0,
    status: 'normal',
  };
}

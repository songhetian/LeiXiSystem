import type { GeoResult } from '@/lib/geolocation';

/** 后端业务码 2020：打卡位置异常且未填原因，需要补说明后重试 */
export const LOCATION_NOTE_REQUIRED = 2020;

export interface PunchTodayLike {
  punchPolicy?: 'office' | 'home' | 'any';
  locations?: Array<unknown>;
  remoteWork?: unknown;
}

/**
 * 是否需要请求 GPS：位置策略为 office 且配置了打卡点，或处于居家/异地办公授权期间。
 * 与打卡页保持同一判定，首页一键打卡不能绕过围栏/授权规则。
 */
export function needsGeoForPunch(data?: PunchTodayLike | null): boolean {
  if (!data) return false;
  return (
    data.remoteWork != null ||
    (data.punchPolicy === 'office' && (data.locations?.length ?? 0) > 0)
  );
}

export function isLocationNoteRequired(e: unknown): boolean {
  return (e as { code?: number } | null)?.code === LOCATION_NOTE_REQUIRED;
}

/**
 * 组装打卡入参：有可信坐标就带上，拿不到就整包省略走内网兜底
 * （缺坐标不是错误，后端会用 IP 判定并标记「网络校验」）。
 */
export function buildPunchPayload(params: {
  needsLocation: boolean;
  geo: GeoResult | null;
  geoAddress?: string | null;
  note?: string;
}) {
  const { needsLocation, geo, geoAddress, note } = params;
  return {
    ...(needsLocation && geo?.ok
      ? {
          latitude: geo.position.latitude,
          longitude: geo.position.longitude,
          accuracy: Math.round(geo.position.accuracy),
          ...(geoAddress ? { address: geoAddress } : {}),
        }
      : {}),
    ...(note ? { locationNote: note } : {}),
  };
}

/** 打卡成功文案：迟到/早退 + 位置异常待审提示，与打卡页口径一致 */
export function punchSuccessMessage(
  kind: 'in' | 'out',
  data: {
    status?: string;
    earlyMinutes?: number;
    location?: { needsReview?: boolean } | null;
  },
): string {
  const suffix = data.location?.needsReview ? '，因打卡位置异常待人事确认' : '';
  if (kind === 'in') {
    return data.status === 'late' ? `打卡成功，但您迟到了${suffix}` : `打卡成功${suffix}`;
  }
  const early = data.earlyMinutes && data.earlyMinutes > 0;
  return early ? `打卡成功，但您早退了${suffix}` : `打卡成功${suffix}`;
}

/** 后端返回「围栏外需外勤审批」类错误时，首页直接给出外勤申请入口 */
export function isFieldWorkError(message: string): boolean {
  return message.includes('外勤');
}

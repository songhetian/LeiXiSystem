/**
 * 浏览器定位封装（ADR-0027）。
 *
 * `navigator.geolocation.getCurrentPosition` 是回调式 API，且失败原因分得很细
 * （用户拒绝 / 信号不可用 / 超时 / 不支持），打卡页需要把这些原因翻译成员工
 * 看得懂的一句话，并允许「按公司网络校验」继续打卡 —— 所以这里统一收敛成
 * `GeoResult`，调用方只关心「有没有坐标 + 该显示什么文案」。
 */

export interface GeoPosition {
  latitude: number;
  longitude: number;
  /** 定位精度半径（米），后端据此判断坐标是否可信 */
  accuracy: number;
}

export type GeoFailureReason =
  | 'unsupported'
  | 'insecure'
  | 'denied'
  | 'unavailable'
  | 'timeout';

export type GeoResult =
  | { ok: true; position: GeoPosition }
  | { ok: false; reason: GeoFailureReason; message: string };

/** 失败原因 → 给员工看的文案：都要说清「接下来会发生什么」 */
export const GEO_FAILURE_MESSAGES: Record<GeoFailureReason, string> = {
  unsupported: '当前设备不支持定位（台式机通常没有 GPS），本次打卡将按公司网络校验',
  insecure: '当前页面不是 HTTPS，浏览器已禁用定位，本次打卡将按公司网络校验',
  denied: '你已拒绝定位权限，本次打卡将按公司网络校验',
  unavailable: '无法获取定位（台式机可能未开启系统定位或信号弱），本次打卡将按公司网络校验',
  timeout: '定位超时（台式机可能未开启系统定位），本次打卡将按公司网络校验',
};

/** 默认等待时间：超过这个时间再等下去，员工只会觉得按钮坏了 */
export const GEO_TIMEOUT_MS = 8000;

export function geoFailure(reason: GeoFailureReason): GeoResult {
  return { ok: false, reason, message: GEO_FAILURE_MESSAGES[reason] };
}

/** GeolocationPositionError.code → 失败原因（1 拒绝 / 2 不可用 / 3 超时） */
export function geoFailureFromCode(code: number): GeoFailureReason {
  if (code === 1) return 'denied';
  if (code === 3) return 'timeout';
  return 'unavailable';
}

/** 取当前坐标；任何失败都 resolve（不 reject），由调用方决定是否降级 */
export function getCurrentPosition(timeoutMs: number = GEO_TIMEOUT_MS): Promise<GeoResult> {
  if (typeof window === 'undefined' || !window.navigator?.geolocation) {
    return Promise.resolve(geoFailure('unsupported'));
  }
  // 非安全上下文（内网 http://）下 Chrome 会静默拒绝定位，提示比「无法获取定位」更准确。
  // 只在明确为 false 时判定：jsdom / 旧浏览器没有该字段，不应误伤。
  if (window.isSecureContext === false) {
    return Promise.resolve(geoFailure('insecure'));
  }

  return new Promise<GeoResult>((resolve) => {
    let settled = false;
    const finish = (result: GeoResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    // 部分浏览器在高精度定位下会长时间不回调，这里自己兜一层超时
    const timer = setTimeout(() => finish(geoFailure('timeout')), timeoutMs + 500);

    window.navigator.geolocation.getCurrentPosition(
      (pos) => {
        finish({
          ok: true,
          position: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          },
        });
      },
      (err) => finish(geoFailure(geoFailureFromCode(err?.code))),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}

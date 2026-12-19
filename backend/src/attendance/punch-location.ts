/**
 * 打卡位置判定（ADR-0027）——纯函数，不碰 Prisma / Date，便于单测穷举。
 *
 * 判定优先级：
 * 1. 未配置任何有效打卡点 → 视为未启用围栏，直接通过（否则系统会变成谁都打不了卡）。
 * 2. 人员 punchPolicy = home / any → 免位置校验（居家办公、外勤）。
 * 3. 有可信坐标（有经纬度且 accuracy 不超过 MAX_ACCURACY_METERS）→ 按球面距离分三档。
 * 4. 坐标缺失或不可信 → 内网 IP 命中公司网段即通过并标记「网络校验」，
 *    否则记为「定位不可用」待审，要求员工填写说明。
 *
 * 位置结论只做取证与待审标记，**不参与迟到/早退/扣款口径**。
 */

/** 人员级打卡位置策略：office 需在围栏内 / home 居家免检 / any 外勤免检 */
export type PunchPolicy = 'office' | 'home' | 'any';

/**
 * 位置结论：
 * - normal      围栏内正常
 * - network     定位不可用，但内网 IP 命中公司网段（兜底通过）
 * - suspicious  超出围栏但在容差内，待人工确认
 * - outside     明显超出围栏范围，待人工确认
 * - unavailable 定位不可用且不在公司网络，待人工确认
 * - home        居家/外勤免检
 */
export type PunchLocationStatus =
  | 'normal'
  | 'network'
  | 'suspicious'
  | 'outside'
  | 'unavailable'
  | 'home';

export interface PunchLocationInput {
  latitude?: number | null;
  longitude?: number | null;
  /** 浏览器 Geolocation 上报的精度半径（米） */
  accuracy?: number | null;
  /** 员工填写的位置异常说明 */
  note?: string | null;
  /** 打卡地址文本（前端逆地理/手填，用于报表导出） */
  address?: string | null;
}

/** 一个有效打卡点（数据库 Decimal 已转成 number） */
export interface PunchFence {
  id?: number;
  name?: string;
  latitude: number;
  longitude: number;
  radius: number;
  networkCidrs?: string | null;
}

export interface PunchLocationVerdict {
  status: PunchLocationStatus;
  /** 距最近打卡点的球面距离（米）；无坐标时为 null */
  distanceMeters: number | null;
  accuracy: number | null;
  /** 判定所用的最近打卡点 */
  fenceId: number | null;
  fenceName: string | null;
  ipMatched: boolean;
  /** 需要说明但没填 —— 服务层据此抛 400，要求员工补充原因 */
  needsNote: boolean;
  /** 是否落入待审队列（定位异常独立审核，不进迟到/扣款口径） */
  needsReview: boolean;
  /** 可直接展示给员工的结论文案 */
  message: string;
}

/** 超出围栏但仍给一次容差的三档阈值（米） */
export const SUSPICIOUS_BUFFER_METERS = 200;

/** accuracy 超过该值即视为「有坐标但不可信」，等同定位不可用 */
export const MAX_ACCURACY_METERS = 300;

const EARTH_RADIUS_METERS = 6_371_008.8;
const REVIEW_STATUSES: PunchLocationStatus[] = ['suspicious', 'outside', 'unavailable'];

/** 两点间球面距离（Haversine，米） */
export function haversineMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 拆分逗号/分号/空白分隔的网段配置，过滤空项 */
export function parseCidrs(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 归一化请求来源 IP：去掉 IPv6 映射前缀与端口，便于 IPv4 网段比对。
 * 例：`::ffff:192.168.1.7` → `192.168.1.7`，`10.0.0.5:54321` → `10.0.0.5`。
 */
export function normalizeIp(raw?: string | null): string | null {
  if (!raw) return null;
  let ip = raw.trim();
  if (!ip) return null;
  if (ip.includes(',')) ip = ip.split(',')[0].trim(); // x-forwarded-for 链
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end > 0) ip = ip.slice(1, end); // [::1]:443
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) {
    ip = ip.split(':')[0]; // 1.2.3.4:5678
  }
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  return ip || null;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value >>> 0;
}

/**
 * IPv4 CIDR 命中判定。只处理 IPv4（内网网段场景足够）；
 * IPv6 地址或非法 CIDR 一律不命中，交由坐标判定而不是误放行。
 */
export function ipInCidrs(ip?: string | null, cidrs?: string[] | null): boolean {
  const normalized = normalizeIp(ip);
  if (!normalized || !cidrs?.length) return false;
  const target = ipv4ToInt(normalized);
  if (target === null) return false;

  return cidrs.some((cidr) => {
    const [network, maskRaw] = cidr.split('/');
    const mask = maskRaw === undefined ? 32 : Number(maskRaw);
    if (!Number.isInteger(mask) || mask < 0 || mask > 32) return false;
    const base = ipv4ToInt(network);
    if (base === null) return false;
    const shift = 32 - mask;
    // 用无符号右移构造掩码，避免 1<<32 的符号位问题
    const maskBits = mask === 0 ? 0 : (0xffffffff << shift) >>> 0;
    return ((target & maskBits) >>> 0) === ((base & maskBits) >>> 0);
  });
}

/**
 * 主判定入口。
 *
 * @param params.policy       人员位置策略，缺省按 office（需围栏校验）
 * @param params.fences       启用中的打卡点
 * @param params.location     前端上报的定位（全部可选）
 * @param params.clientIp     请求来源 IP
 * @param params.note         员工填写的说明
 */
export function evaluatePunchLocation(params: {
  policy?: string | null;
  fences?: PunchFence[] | null;
  location?: PunchLocationInput | null;
  clientIp?: string | null;
  note?: string | null;
}): PunchLocationVerdict {
  const fences = (params.fences ?? []).filter(
    (f) => Number.isFinite(f.latitude) && Number.isFinite(f.longitude),
  );
  const policy = normalizePolicy(params.policy);
  const accuracy =
    typeof params.location?.accuracy === 'number' && Number.isFinite(params.location.accuracy)
      ? Math.max(0, Math.round(params.location.accuracy))
      : null;
  const note = (params.note ?? params.location?.note ?? '').trim();
  const cidrs = fences.flatMap((f) => parseCidrs(f.networkCidrs));
  const ipMatched = ipInCidrs(params.clientIp, cidrs);

  const base = {
    distanceMeters: null as number | null,
    accuracy,
    fenceId: null as number | null,
    fenceName: null as string | null,
    ipMatched,
    needsNote: false,
    needsReview: false,
  };

  // 未配置打卡点 → 围栏未启用，不能因为「没配置」把所有人挡在门外
  if (!fences.length) {
    return { ...base, status: 'normal', message: '未启用打卡位置校验' };
  }

  // 居家办公 / 外勤：照常打卡，但不校验位置
  if (policy === 'home' || policy === 'any') {
    return {
      ...base,
      status: 'home',
      message: policy === 'home' ? '居家办公打卡，免位置校验' : '外勤打卡，免位置校验',
    };
  }

  const latitude = params.location?.latitude;
  const longitude = params.location?.longitude;
  const hasCoordinate =
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !(latitude === 0 && longitude === 0); // 0,0 是浏览器拿不到定位时的占位值

  // 定位不可用：没坐标，或精度差到无法判断
  if (!hasCoordinate || (accuracy !== null && accuracy > MAX_ACCURACY_METERS)) {
    if (ipMatched) {
      return {
        ...base,
        status: 'network',
        message: '定位不可用，已通过公司网络校验',
      };
    }
    return {
      ...base,
      status: 'unavailable',
      needsNote: !note,
      needsReview: true,
      message: '无法获取有效定位，且未在公司网络内，请说明原因',
    };
  }

  const nearest = fences.reduce((best, fence) => {
    const distance = haversineMeters(
      { latitude: latitude as number, longitude: longitude as number },
      { latitude: fence.latitude, longitude: fence.longitude },
    );
    return !best || distance < best.distance ? { fence, distance } : best;
  }, null as { fence: PunchFence; distance: number } | null);

  // fences 已过滤非有限值，nearest 必不为空；防御性兜底保持返回结构稳定
  if (!nearest) {
    return {
      ...base,
      status: 'unavailable',
      needsNote: !note,
      needsReview: true,
      message: '无法获取有效定位，请说明原因',
    };
  }

  const distanceMeters = Math.round(nearest.distance);
  const matched = {
    ...base,
    distanceMeters,
    fenceId: nearest.fence.id ?? null,
    fenceName: nearest.fence.name ?? null,
  };
  const radius = nearest.fence.radius > 0 ? nearest.fence.radius : 100;

  if (distanceMeters <= radius) {
    return { ...matched, status: 'normal', message: `定位校验通过（距打卡点约 ${distanceMeters} 米）` };
  }

  if (distanceMeters <= radius + SUSPICIOUS_BUFFER_METERS) {
    return {
      ...matched,
      status: 'suspicious',
      needsNote: !note,
      needsReview: true,
      message: `距打卡点约 ${distanceMeters} 米，超出允许范围但仍在容差内，本次打卡待人工确认`,
    };
  }

  return {
    ...matched,
    status: 'outside',
    needsNote: !note,
    needsReview: true,
    message: `距打卡点约 ${distanceMeters} 米，已明显超出允许范围，本次打卡待人工确认`,
  };
}

function normalizePolicy(raw?: string | null): PunchPolicy {
  return raw === 'home' || raw === 'any' ? raw : 'office';
}

/** 该结论是否需要进入定位异常审核队列 */
export function needsLocationReview(status: PunchLocationStatus): boolean {
  return REVIEW_STATUSES.includes(status);
}

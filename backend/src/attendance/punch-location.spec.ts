import {
  evaluatePunchLocation,
  haversineMeters,
  ipInCidrs,
  needsLocationReview,
  normalizeIp,
  parseCidrs,
  MAX_ACCURACY_METERS,
  SUSPICIOUS_BUFFER_METERS,
} from './punch-location';

// 公司基准点（纬度 1 度 ≈ 111.32 km，用纬度差构造可控距离）
const OFFICE = { id: 1, name: '总部', latitude: 30.0, longitude: 120.0, radius: 100 };
/** 步行到基准点正北方向 ${meters} 米处的坐标 */
const northOfOffice = (meters: number) => ({
  latitude: OFFICE.latitude + meters / 111_320,
  longitude: OFFICE.longitude,
});

describe('haversineMeters', () => {
  it('同一点距离为 0', () => {
    expect(haversineMeters(OFFICE, OFFICE)).toBe(0);
  });

  it('纬度差 1 度约 111 公里', () => {
    const d = haversineMeters(OFFICE, northOfOffice(111_320));
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_700);
  });

  it('经度差在小纬度下小于纬度差（球面特性）', () => {
    const dLon = haversineMeters(OFFICE, { latitude: 30, longitude: 121 });
    const dLat = haversineMeters(OFFICE, { latitude: 31, longitude: 120 });
    expect(dLon).toBeLessThan(dLat);
  });
});

describe('normalizeIp / parseCidrs / ipInCidrs', () => {
  it('去掉 IPv4 映射前缀与端口', () => {
    expect(normalizeIp('::ffff:192.168.1.7')).toBe('192.168.1.7');
    expect(normalizeIp('10.0.0.5:54321')).toBe('10.0.0.5');
    expect(normalizeIp('192.168.1.7, 10.0.0.1')).toBe('192.168.1.7');
    expect(normalizeIp('')).toBeNull();
    expect(normalizeIp(null)).toBeNull();
  });

  it('拆分网段配置，容忍逗号/分号/空白与空项', () => {
    expect(parseCidrs('192.168.1.0/24, 10.0.0.0/8;172.16.0.0/12')).toEqual([
      '192.168.1.0/24',
      '10.0.0.0/8',
      '172.16.0.0/12',
    ]);
    expect(parseCidrs(null)).toEqual([]);
    expect(parseCidrs(' , ')).toEqual([]);
  });

  it('命中与不命中公司网段', () => {
    const cidrs = ['192.168.1.0/24', '10.0.0.0/8'];
    expect(ipInCidrs('192.168.1.7', cidrs)).toBe(true);
    expect(ipInCidrs('::ffff:192.168.1.7', cidrs)).toBe(true);
    expect(ipInCidrs('10.20.30.40', cidrs)).toBe(true);
    expect(ipInCidrs('192.168.2.7', cidrs)).toBe(false);
    expect(ipInCidrs('11.0.0.1', cidrs)).toBe(false);
  });

  it('单个 IP 不写掩码时按 /32 精确匹配', () => {
    expect(ipInCidrs('192.168.1.7', ['192.168.1.7'])).toBe(true);
    expect(ipInCidrs('192.168.1.8', ['192.168.1.7'])).toBe(false);
  });

  it('/0 与非法网段不误放行、不抛错', () => {
    expect(ipInCidrs('8.8.8.8', ['0.0.0.0/0'])).toBe(true);
    expect(ipInCidrs('1.2.3.4', ['192.168.1.0/99'])).toBe(false);
    expect(ipInCidrs('1.2.3.4', ['not-a-cidr'])).toBe(false);
    // IPv6 来源与 IPv6 网段一律不命中，交由坐标判定
    expect(ipInCidrs('::1', ['::1/128'])).toBe(false);
    expect(ipInCidrs(null, ['10.0.0.0/8'])).toBe(false);
  });
});

describe('evaluatePunchLocation', () => {
  const officeFence = { ...OFFICE, networkCidrs: '192.168.1.0/24,10.0.0.0/8' };

  it('未配置打卡点时视为未启用围栏，直接通过', () => {
    const verdict = evaluatePunchLocation({ policy: 'office', fences: [], clientIp: '8.8.8.8' });
    expect(verdict.status).toBe('normal');
    expect(verdict.needsReview).toBe(false);
  });

  it('人员策略为 home / any 时免位置校验', () => {
    const home = evaluatePunchLocation({ policy: 'home', fences: [officeFence], clientIp: '8.8.8.8' });
    expect(home.status).toBe('home');
    expect(home.needsReview).toBe(false);
    expect(home.needsNote).toBe(false);

    const any = evaluatePunchLocation({ policy: 'any', fences: [officeFence] });
    expect(any.status).toBe('home');
    expect(any.message).toContain('外勤');
  });

  it('围栏内打卡判 normal，并记录距离', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: northOfOffice(50),
    });
    expect(verdict.status).toBe('normal');
    expect(verdict.distanceMeters).toBe(50);
    expect(verdict.fenceId).toBe(1);
    expect(verdict.needsReview).toBe(false);
  });

  it('半径边界（恰好等于 radius）仍算正常', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: northOfOffice(OFFICE.radius),
    });
    expect(verdict.status).toBe('normal');
  });

  it('超出半径但在容差内判 suspicious 待审', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: northOfOffice(OFFICE.radius + 100),
    });
    expect(verdict.status).toBe('suspicious');
    expect(verdict.needsReview).toBe(true);
    expect(verdict.needsNote).toBe(true);
  });

  it('容差边界（radius + 200）仍是可疑，再远判 outside', () => {
    const edge = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: northOfOffice(OFFICE.radius + SUSPICIOUS_BUFFER_METERS),
    });
    expect(edge.status).toBe('suspicious');

    const far = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: northOfOffice(OFFICE.radius + SUSPICIOUS_BUFFER_METERS + 50),
    });
    expect(far.status).toBe('outside');
    expect(far.needsReview).toBe(true);
  });

  it('定位精度过差（accuracy > 300）等同定位不可用', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: { ...northOfOffice(10), accuracy: MAX_ACCURACY_METERS + 1 },
      clientIp: '192.168.1.20',
    });
    // 坐标再好也不可信，但内网命中 → 网络校验通过
    expect(verdict.status).toBe('network');
    expect(verdict.distanceMeters).toBeNull();
    expect(verdict.needsReview).toBe(false);
  });

  it('定位不可用但内网 IP 命中 → network（兜底通过，不进待审）', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: null,
      clientIp: '::ffff:10.1.2.3',
    });
    expect(verdict.status).toBe('network');
    expect(verdict.ipMatched).toBe(true);
    expect(verdict.needsReview).toBe(false);
    expect(verdict.message).toContain('公司网络');
  });

  it('定位不可用且不在公司网络 → unavailable 待审且要求填写原因', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: null,
      clientIp: '8.8.8.8',
    });
    expect(verdict.status).toBe('unavailable');
    expect(verdict.needsReview).toBe(true);
    expect(verdict.needsNote).toBe(true);
  });

  it('已经填写说明时不再要求补充说明', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: { ...northOfOffice(2_000), accuracy: 20 },
      note: '外出拜访客户，已报备',
    });
    expect(verdict.status).toBe('outside');
    expect(verdict.needsReview).toBe(true);
    expect(verdict.needsNote).toBe(false);
  });

  it('浏览器 0,0 占位坐标视为定位不可用', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: { latitude: 0, longitude: 0, accuracy: 10 },
      clientIp: '8.8.8.8',
    });
    expect(verdict.status).toBe('unavailable');
    expect(verdict.distanceMeters).toBeNull();
  });

  it('多个打卡点时取最近的一个', () => {
    const branch = { id: 2, name: '分部', latitude: 30.02, longitude: 120.02, radius: 100 };
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence, branch],
      location: { latitude: 30.0201, longitude: 120.0201, accuracy: 10 },
    });
    expect(verdict.fenceId).toBe(2);
    expect(verdict.fenceName).toBe('分部');
    expect(verdict.status).toBe('normal');
  });

  it('非法经纬度按定位不可用处理，不抛错', () => {
    const verdict = evaluatePunchLocation({
      policy: 'office',
      fences: [officeFence],
      location: { latitude: 120, longitude: 999 },
      clientIp: '8.8.8.8',
    });
    expect(verdict.status).toBe('unavailable');
  });

  it('未知策略按 office 处理（不因脏数据放行）', () => {
    const verdict = evaluatePunchLocation({
      policy: 'whatever',
      fences: [officeFence],
      location: { ...northOfOffice(5_000), accuracy: 10 },
    });
    expect(verdict.status).toBe('outside');
  });
});

describe('needsLocationReview', () => {
  it('只有可疑/超范围/不可用进待审队列', () => {
    expect(needsLocationReview('suspicious')).toBe(true);
    expect(needsLocationReview('outside')).toBe(true);
    expect(needsLocationReview('unavailable')).toBe(true);
    expect(needsLocationReview('normal')).toBe(false);
    expect(needsLocationReview('network')).toBe(false);
    expect(needsLocationReview('home')).toBe(false);
  });
});

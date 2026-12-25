import { Injectable, Logger } from '@nestjs/common';
import { gcj02ToWgs84, wgs84ToGcj02 } from '../common/coord.util';

export interface PlaceSearchResult {
  name: string;
  address: string;
  city: string;
  district: string;
  /** 统一返回 WGS-84 坐标，前端/围栏直接使用，避免 GCJ-02 偏移 */
  latitude: number;
  longitude: number;
}

/**
 * 高德地图 Web 服务封装：
 * - reverse：WGS-84 坐标 → 文字地址（打卡留证），调用前转 GCJ-02；
 * - searchPlaces：关键词搜索地点（管理端打卡点选点），结果转回 WGS-84。
 * 通过环境变量 AMAP_WEB_API_KEY 配置高德 Web 服务 Key；未配置或调用失败时降级返回空，
 * 不阻塞打卡主流程（打卡仍会记录经纬度）。
 */
@Injectable()
export class GeocodeService {
  private static readonly logger = new Logger(GeocodeService.name);
  /** 同坐标短期缓存（约 11m 网格、10 分钟），减少打卡高峰重复调用地图配额 */
  private static readonly CACHE_TTL_MS = 10 * 60 * 1000;
  private static readonly CACHE_MAX_SIZE = 500;
  private readonly cache = new Map<string, { address: string; expiresAt: number }>();

  async reverse(latitude: number, longitude: number): Promise<string | null> {
    const key = (process.env.AMAP_WEB_API_KEY || '').trim();
    if (!key) return null;
    const cacheKey = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.address;

    // 高德使用 GCJ-02，浏览器定位是 WGS-84，调用前需转换，否则地址可能偏一条街
    const gcj = wgs84ToGcj02(latitude, longitude);
    const url =
      `https://restapi.amap.com/v3/geocode/regeo?key=${encodeURIComponent(key)}` +
      `&location=${gcj.longitude.toFixed(6)},${gcj.latitude.toFixed(6)}&extensions=base&output=JSON`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      const json: any = await res.json();
      if (json?.status !== '1') return null;
      const address = json?.regeocode?.formatted_address;
      const result = typeof address === 'string' && address.trim() ? address.trim() : null;
      if (result) {
        if (this.cache.size >= GeocodeService.CACHE_MAX_SIZE) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey) this.cache.delete(oldestKey);
        }
        this.cache.set(cacheKey, {
          address: result,
          expiresAt: Date.now() + GeocodeService.CACHE_TTL_MS,
        });
      }
      return result;
    } catch (e) {
      GeocodeService.logger.warn(
        `逆地理编码失败: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 关键词搜索地点（高德 POI 搜索），返回 WGS-84 坐标 */
  async searchPlaces(keyword: string, city?: string): Promise<PlaceSearchResult[]> {
    const key = (process.env.AMAP_WEB_API_KEY || '').trim();
    const kw = keyword.trim();
    if (!key || !kw) return [];
    const params = new URLSearchParams({
      key,
      keywords: kw,
      offset: '10',
      page: '1',
      extensions: 'base',
      output: 'JSON',
    });
    if (city?.trim()) params.set('city', city.trim());
    const url = `https://restapi.amap.com/v3/place/text?${params.toString()}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return [];
      const json: any = await res.json();
      if (json?.status !== '1' || !Array.isArray(json.pois)) return [];
      const results: PlaceSearchResult[] = [];
      for (const poi of json.pois) {
        const loc = typeof poi?.location === 'string' ? poi.location.split(',') : [];
        const lng = Number(loc[0]);
        const lat = Number(loc[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        const wgs = gcj02ToWgs84(lat, lng);
        results.push({
          name: String(poi.name ?? '').trim(),
          address: typeof poi.address === 'string' ? poi.address.trim() : '',
          city: typeof poi.cityname === 'string' ? poi.cityname.trim() : '',
          district: typeof poi.adname === 'string' ? poi.adname.trim() : '',
          latitude: Number(wgs.latitude.toFixed(6)),
          longitude: Number(wgs.longitude.toFixed(6)),
        });
      }
      return results.filter((r) => r.name);
    } catch (e) {
      GeocodeService.logger.warn(
        `地点搜索失败: ${e instanceof Error ? e.message : String(e)}`,
      );
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { gcj02ToWgs84, wgs84ToGcj02 } from '@/lib/coord';

declare global {
  interface Window {
    AMap?: any;
    _AMapSecurityConfig?: { securityJsCode?: string };
  }
}

let scriptPromise: Promise<any> | null = null;

function loadAMap(key: string, securityJsCode?: string): Promise<any> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.AMap) return Promise.resolve(window.AMap);
  if (!scriptPromise) {
    if (securityJsCode) window._AMapSecurityConfig = { securityJsCode };
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}`;
      script.async = true;
      script.onload = () => (window.AMap ? resolve(window.AMap) : reject(new Error('AMap load failed')));
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error('AMap script error'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

interface LocationMapPickerProps {
  latitude?: number;
  longitude?: number;
  radius: number;
  onChange: (latitude: number, longitude: number) => void;
  height?: number;
}

/**
 * 高德地图选点：点击地图或拖动标记选择打卡点圆心（统一转回 WGS-84 存储），
 * 圆圈实时展示打卡半径。未配置 NEXT_PUBLIC_AMAP_JS_KEY 时降级为提示，不影响搜索/手填坐标。
 */
export default function LocationMapPicker({
  latitude,
  longitude,
  radius,
  onChange,
  height = 220,
}: LocationMapPickerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const circleRef = useRef<any>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const key = (process.env.NEXT_PUBLIC_AMAP_JS_KEY || '').trim();
  const securityJsCode = (process.env.NEXT_PUBLIC_AMAP_SECURITY_JS_CODE || '').trim();
  const hasCoords =
    typeof latitude === 'number' &&
    Number.isFinite(latitude) &&
    typeof longitude === 'number' &&
    Number.isFinite(longitude);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(key ? 'loading' : 'error');

  useEffect(() => {
    if (!key || !containerRef.current) return;
    let cancelled = false;
    setStatus('loading');
    loadAMap(key, securityJsCode || undefined)
      .then((AMap) => {
        if (cancelled || !containerRef.current) return;
        const map = new AMap.Map(containerRef.current, {
          zoom: 16,
          center: [116.397428, 39.90923],
        });
        map.on('click', (e: any) => {
          const lng = e.lnglat.getLng();
          const lat = e.lnglat.getLat();
          const wgs = gcj02ToWgs84(lat, lng);
          onChangeRef.current(Number(wgs.latitude.toFixed(6)), Number(wgs.longitude.toFixed(6)));
        });
        mapRef.current = map;
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
      mapRef.current?.destroy?.();
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
    };
  }, [key, securityJsCode]);

  useEffect(() => {
    if (status !== 'ready' || !hasCoords) return;
    const AMap = window.AMap;
    const map = mapRef.current;
    if (!AMap || !map) return;
    const gcj = wgs84ToGcj02(latitude as number, longitude as number);
    const pos = [gcj.longitude, gcj.latitude];
    const circleRadius = radius > 0 ? radius : 100;
    if (!markerRef.current) {
      const marker = new AMap.Marker({ position: pos, draggable: true, cursor: 'move' });
      marker.on('dragend', (e: any) => {
        const p = e.lnglat ?? marker.getPosition();
        const wgs = gcj02ToWgs84(p.getLat(), p.getLng());
        onChangeRef.current(Number(wgs.latitude.toFixed(6)), Number(wgs.longitude.toFixed(6)));
      });
      marker.setMap(map);
      markerRef.current = marker;
    } else {
      markerRef.current.setPosition(pos);
    }
    if (!circleRef.current) {
      const rawPrimary =
        typeof window !== 'undefined'
          ? getComputedStyle(document.documentElement).getPropertyValue('--primary-6').trim()
          : '';
      const primaryColor = rawPrimary
        ? rawPrimary.startsWith('#') || rawPrimary.startsWith('rgb')
          ? rawPrimary
          : `rgb(${rawPrimary})`
        : 'rgb(22, 93, 255)';
      const circle = new AMap.Circle({
        center: pos,
        radius: circleRadius,
        strokeColor: primaryColor,
        strokeOpacity: 0.8,
        strokeWeight: 1,
        fillColor: primaryColor,
        fillOpacity: 0.15,
      });
      circle.setMap(map);
      circleRef.current = circle;
    } else {
      circleRef.current.setCenter?.(pos);
      circleRef.current.setRadius?.(circleRadius);
    }
    map.setCenter?.(pos);
  }, [status, hasCoords, latitude, longitude, radius]);

  if (!key) {
    return (
      <div className="rounded border border-dashed p-3 text-xs text-text-3">
        未配置 NEXT_PUBLIC_AMAP_JS_KEY，暂不显示地图；可使用上方地点搜索或手动填写经纬度。
      </div>
    );
  }

  return (
    <div className="relative rounded overflow-hidden border" style={{ height }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-text-3 bg-white/70">
          地图加载中...
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-text-3 bg-white/80">
          地图加载失败，可继续使用地点搜索或手动填写经纬度
        </div>
      )}
    </div>
  );
}

import { gcj02ToWgs84, wgs84ToGcj02 } from './coord.util';

describe('coord.util 坐标系转换', () => {
  it('WGS-84 → GCJ-02 在北京区域产生数百米级偏移', () => {
    const gcj = wgs84ToGcj02(39.90923, 116.397428);
    expect(gcj.latitude).toBeCloseTo(39.9107, 2);
    expect(gcj.longitude).toBeCloseTo(116.4037, 2);
  });

  it('GCJ-02 → WGS-84 可近似还原原始坐标', () => {
    const gcj = wgs84ToGcj02(31.2304, 121.4737);
    const back = gcj02ToWgs84(gcj.latitude, gcj.longitude);
    expect(back.latitude).toBeCloseTo(31.2304, 4);
    expect(back.longitude).toBeCloseTo(121.4737, 4);
  });

  it('境外坐标不做偏移', () => {
    expect(wgs84ToGcj02(40.7128, -74.006)).toEqual({ latitude: 40.7128, longitude: -74.006 });
    expect(gcj02ToWgs84(51.5074, -0.1278)).toEqual({ latitude: 51.5074, longitude: -0.1278 });
  });
});

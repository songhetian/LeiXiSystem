import { gcj02ToWgs84, wgs84ToGcj02 } from '../coord';

describe('coord 坐标系转换', () => {
  it('WGS-84 与 GCJ-02 互转可近似还原', () => {
    const gcj = wgs84ToGcj02(39.90923, 116.397428);
    expect(gcj.latitude).toBeCloseTo(39.9107, 2);
    expect(gcj.longitude).toBeCloseTo(116.4037, 2);
    const back = gcj02ToWgs84(gcj.latitude, gcj.longitude);
    expect(back.latitude).toBeCloseTo(39.90923, 4);
    expect(back.longitude).toBeCloseTo(116.397428, 4);
  });
});

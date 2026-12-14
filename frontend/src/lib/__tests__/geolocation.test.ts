import {
  GEO_FAILURE_MESSAGES,
  GEO_TIMEOUT_MS,
  geoFailureFromCode,
  getCurrentPosition,
} from '@/lib/geolocation';

type SuccessCb = (pos: GeolocationPosition) => void;
type ErrorCb = (err: GeolocationPositionError) => void;

function mockGeolocation(impl: (success: SuccessCb, error: ErrorCb) => void) {
  Object.defineProperty(window.navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: jest.fn(
        (success: SuccessCb, error: ErrorCb, _opts?: PositionOptions) => impl(success, error),
      ),
    },
  });
}

function position(latitude: number, longitude: number, accuracy: number) {
  return { coords: { latitude, longitude, accuracy } } as unknown as GeolocationPosition;
}

describe('geolocation · 打卡定位封装', () => {
  afterEach(() => {
    jest.useRealTimers();
    // 还原成「浏览器没有定位能力」，避免用例之间互相污染
    Object.defineProperty(window.navigator, 'geolocation', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  });

  it('拿到坐标时返回经纬度与精度', async () => {
    mockGeolocation((success) => success(position(30.123, 120.456, 18)));

    const result = await getCurrentPosition();

    expect(result).toEqual({
      ok: true,
      position: { latitude: 30.123, longitude: 120.456, accuracy: 18 },
    });
  });

  it('请求高精度定位并设置超时', async () => {
    mockGeolocation((success) => success(position(30, 120, 10)));

    await getCurrentPosition();

    expect(window.navigator.geolocation.getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.objectContaining({ enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS }),
    );
  });

  it('浏览器不支持定位时给出 unsupported 文案', async () => {
    const result = await getCurrentPosition();

    expect(result).toEqual({
      ok: false,
      reason: 'unsupported',
      message: GEO_FAILURE_MESSAGES.unsupported,
    });
  });

  it('非 HTTPS 页面提示 insecure（内网 http 下浏览器会静默禁用定位）', async () => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    mockGeolocation((success) => success(position(30, 120, 10)));

    const result = await getCurrentPosition();

    expect(result).toMatchObject({ ok: false, reason: 'insecure' });
  });

  it('用户拒绝授权 → denied 文案说明将走网络校验', async () => {
    mockGeolocation((_success, error) =>
      error({ code: 1, message: 'denied' } as GeolocationPositionError),
    );

    const result = await getCurrentPosition();

    expect(result).toMatchObject({ ok: false, reason: 'denied' });
    expect((result as { message: string }).message).toContain('公司网络校验');
  });

  it('定位不可用 / 超时分别映射到不同原因', () => {
    expect(geoFailureFromCode(2)).toBe('unavailable');
    expect(geoFailureFromCode(3)).toBe('timeout');
    expect(geoFailureFromCode(1)).toBe('denied');
    // 未知码按不可用处理，不误判成「用户拒绝」
    expect(geoFailureFromCode(99)).toBe('unavailable');
  });

  it('浏览器一直不回调时自身兜底超时，不让按钮永远转圈', async () => {
    jest.useFakeTimers();
    mockGeolocation(() => {
      /* 永不回调 */
    });

    const promise = getCurrentPosition(1_000);
    jest.advanceTimersByTime(2_000);

    await expect(promise).resolves.toMatchObject({ ok: false, reason: 'timeout' });
  });
});

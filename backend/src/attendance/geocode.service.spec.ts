import { GeocodeService } from './geocode.service';

describe('GeocodeService 逆地理编码', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    process.env = { ...originalEnv };
    delete process.env.AMAP_WEB_API_KEY;
  });

  afterAll(() => {
    process.env = originalEnv;
    (global as any).fetch = originalFetch;
  });

  it('未配置 AMAP_WEB_API_KEY 时返回 null 且不发请求', async () => {
    const service = new GeocodeService();
    await expect(service.reverse(39.9, 116.4)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('配置 Key 时调用高德逆地理编码并返回格式化地址', async () => {
    process.env.AMAP_WEB_API_KEY = 'test-key';
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: '1',
        regeocode: { formatted_address: '北京市朝阳区建国路 1 号' },
      }),
    });
    const service = new GeocodeService();

    await expect(service.reverse(39.9, 116.4)).resolves.toBe('北京市朝阳区建国路 1 号');
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('key=test-key');
    // 浏览器 WGS-84 坐标需转成高德 GCJ-02 后再请求
    expect(url).toMatch(/location=116\.4\d+,39\.9\d+/);
  });

  it('searchPlaces：关键词搜索地点并把高德 GCJ-02 坐标转回 WGS-84', async () => {
    process.env.AMAP_WEB_API_KEY = 'test-key';
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: '1',
        pois: [
          {
            name: '雷犀科技总部',
            address: '张江路 1 号',
            cityname: '上海市',
            adname: '浦东新区',
            location: '121.478000,31.235000',
          },
        ],
      }),
    });
    const service = new GeocodeService();

    const results = await service.searchPlaces('雷犀科技', '上海');
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual(
      expect.objectContaining({
        name: '雷犀科技总部',
        address: '张江路 1 号',
        city: '上海市',
        district: '浦东新区',
      }),
    );
    // 转回 WGS-84 后与高德 GCJ-02 坐标存在百米级偏移
    expect(results[0].longitude).not.toBe(121.478);
    expect(results[0].latitude).not.toBe(31.235);
    expect(Math.abs(results[0].longitude - 121.478)).toBeLessThan(0.01);
    expect(Math.abs(results[0].latitude - 31.235)).toBeLessThan(0.01);
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('keywords=%E9%9B%B7%E7%8A%80%E7%A7%91%E6%8A%80');
    expect(url).toContain('city=%E4%B8%8A%E6%B5%B7');
  });

  it('searchPlaces：未配置 Key 或关键词为空时返回空数组', async () => {
    const service = new GeocodeService();
    await expect(service.searchPlaces('公司')).resolves.toEqual([]);
    process.env.AMAP_WEB_API_KEY = 'test-key';
    await expect(service.searchPlaces('   ')).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('相同网格坐标在缓存期内复用上次结果，不重复请求高德', async () => {
    process.env.AMAP_WEB_API_KEY = 'test-key';
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: '1',
        regeocode: { formatted_address: '上海市浦东新区张江路 1 号' },
      }),
    });
    const service = new GeocodeService();

    await expect(service.reverse(31.2304, 121.4737)).resolves.toBe('上海市浦东新区张江路 1 号');
    await expect(service.reverse(31.2304, 121.4737)).resolves.toBe('上海市浦东新区张江路 1 号');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('高德返回失败状态或请求异常时降级返回 null', async () => {
    process.env.AMAP_WEB_API_KEY = 'test-key';
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: '0', info: 'INVALID_USER_KEY' }),
    });
    const service = new GeocodeService();
    await expect(service.reverse(39.9, 116.4)).resolves.toBeNull();

    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await expect(service.reverse(39.9, 116.4)).resolves.toBeNull();
  });
});

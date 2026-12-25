import { HealthMonitorService } from './health-monitor.service';

describe('HealthMonitorService 健康检查自监控', () => {
  let prisma: any;
  let redis: any;
  let alertService: any;
  let service: HealthMonitorService;

  beforeEach(() => {
    prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '1': 1 }]) };
    redis = { isEnabled: true, ping: jest.fn().mockResolvedValue('PONG') };
    alertService = { notify: jest.fn().mockResolvedValue(true) };
    service = new HealthMonitorService(prisma, redis, alertService);
  });

  it('连续 3 次失败才发送一次告警，继续失败不重复刷屏', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error('db down'));

    await service.check();
    await service.check();
    expect(alertService.notify).not.toHaveBeenCalled();

    await service.check();
    expect(alertService.notify).toHaveBeenCalledTimes(1);
    expect(alertService.notify).toHaveBeenCalledWith(
      '[雷犀系统] 健康检查异常',
      expect.stringContaining('数据库连接失败'),
      'health-check',
    );

    await service.check();
    expect(alertService.notify).toHaveBeenCalledTimes(1);
  });

  it('Redis 异常同样计入健康检查失败', async () => {
    redis.ping.mockRejectedValue(new Error('redis down'));
    for (let i = 0; i < 3; i++) await service.check();
    expect(alertService.notify).toHaveBeenCalledWith(
      '[雷犀系统] 健康检查异常',
      expect.stringContaining('Redis 连接失败'),
      'health-check',
    );
  });

  it('告警后恢复正常时发送一次恢复通知，之后不再重复', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
    prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
    prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
    for (let i = 0; i < 3; i++) await service.check();
    expect(alertService.notify).toHaveBeenCalledTimes(1);

    await service.check();
    expect(alertService.notify).toHaveBeenCalledTimes(2);
    expect(alertService.notify).toHaveBeenLastCalledWith(
      '[雷犀系统] 健康检查已恢复',
      expect.stringContaining('数据库连接失败'),
      'health-recovered',
    );

    await service.check();
    expect(alertService.notify).toHaveBeenCalledTimes(2);
  });
});

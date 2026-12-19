import { ThrottlerStorageRedis } from './throttler-storage-redis.service';

function createMockRedis(enabled = true) {
  return {
    isEnabled: enabled,
    // 断连判断现在按 isAvailable()（只有连接就绪才发命令），测试替身需同步
    isAvailable: jest.fn().mockReturnValue(enabled),
    getClient: jest.fn().mockReturnValue({
      // increment 走单个 Lua 脚本（1 RTT）：返回 [totalHits, timeToExpire, isBlocked, timeToBlockExpire]
      eval: jest.fn().mockResolvedValue([1, 60000, 0, 0]),
      pipeline: jest.fn().mockReturnValue({
        zadd: jest.fn().mockReturnThis(),
        pexpire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      }),
      zrange: jest.fn().mockResolvedValue([]),
      del: jest.fn().mockResolvedValue(1),
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
    }),
  } as any;
}

describe('ThrottlerStorageRedis', () => {
  describe('内存模式（Redis 不可用）', () => {
    let storage: ThrottlerStorageRedis;

    beforeEach(() => {
      const redis = createMockRedis(false);
      storage = new ThrottlerStorageRedis(redis);
    });

    it('increment: 第一次调用返回 1 次命中，未被阻止', async () => {
      const result = await storage.increment('test-key', 60, 10, 0, 'default');
      expect(result.totalHits).toBe(1);
      expect(result.isBlocked).toBe(false);
      expect(result.timeToExpire).toBeGreaterThan(0);
    });

    it('increment: 未超过 limit 时不阻止', async () => {
      for (let i = 0; i < 5; i++) {
        const r = await storage.increment('key1', 60, 10, 0, 'default');
        expect(r.isBlocked).toBe(false);
      }
      const result = await storage.increment('key1', 60, 10, 0, 'default');
      expect(result.totalHits).toBe(6);
      expect(result.isBlocked).toBe(false);
    });

    it('increment: 超过 limit 时标记为阻止', async () => {
      for (let i = 0; i < 10; i++) {
        await storage.increment('key2', 60, 10, 0, 'default');
      }
      const result = await storage.increment('key2', 60, 10, 0, 'default');
      expect(result.totalHits).toBe(11);
      expect(result.isBlocked).toBe(true);
    });

    it('increment: 不同 key 互不影响', async () => {
      await storage.increment('a', 60, 10, 0, 'default');
      await storage.increment('a', 60, 10, 0, 'default');
      const resultB = await storage.increment('b', 60, 10, 0, 'default');
      expect(resultB.totalHits).toBe(1);
    });

    it('addRecord + getRecord 正常工作', async () => {
      await storage.addRecord('test', 60);
      const record = await storage.getRecord('test');
      expect(record.length).toBe(1);
    });

    it('reset 清空计数', async () => {
      await storage.increment('x', 60, 10, 0, 'default');
      await storage.increment('x', 60, 10, 0, 'default');
      await storage.reset('x');
      const record = await storage.getRecord('x');
      expect(record.length).toBe(0);
    });

    it('getRecord 空 key 返回空数组', async () => {
      const record = await storage.getRecord('nonexistent');
      expect(record).toEqual([]);
    });

    it('blockDuration > 0 时设置阻止时间', async () => {
      for (let i = 0; i < 10; i++) {
        await storage.increment('key3', 60, 10, 30, 'default');
      }
      const result = await storage.increment('key3', 60, 10, 30, 'default');
      expect(result.isBlocked).toBe(true);
      expect(result.timeToBlockExpire).toBe(30000);
    });
  });

  describe('Redis 模式', () => {
    it('increment 用单个 Lua 脚本完成滑动窗口计数（1 RTT），并解析返回值', async () => {
      const redis = createMockRedis(true);
      const client = redis.getClient();
      client.eval.mockResolvedValue([7, 42000, 0, 0]);

      const storage = new ThrottlerStorageRedis(redis as any);
      const result = await storage.increment('abc', 60, 10, 30, 'default');

      expect(result).toEqual({
        totalHits: 7,
        timeToExpire: 42000,
        isBlocked: false,
        timeToBlockExpire: 0,
      });
      // 一次往返完成：不再分步 get/pttl/pipeline/set
      expect(client.eval).toHaveBeenCalledTimes(1);
      expect(client.eval).toHaveBeenCalledWith(
        expect.stringContaining("redis.call('ZADD'"),
        2,
        'throttler:abc',
        'throttler:abc:blocked',
        expect.any(String),
        '60000',
        '10',
        '30000',
        expect.any(String),
      );
    });

    it('同毫秒并发请求的 zset member 唯一，不会被 ZADD 去重少计数', async () => {
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      const redis = createMockRedis(true);
      const client = redis.getClient();
      const storage = new ThrottlerStorageRedis(redis as any);

      await storage.increment('abc', 60, 10, 0, 'default');
      await storage.increment('abc', 60, 10, 0, 'default');

      const member1 = client.eval.mock.calls[0][8];
      const member2 = client.eval.mock.calls[1][8];
      expect(member1).not.toBe(member2);
      expect(member1.startsWith('1700000000000-')).toBe(true);
      nowSpy.mockRestore();
    });

    it('Lua 返回封禁标记时映射为 isBlocked + 剩余封禁时间', async () => {
      const redis = createMockRedis(true);
      redis.getClient().eval.mockResolvedValue([11, 60000, 1, 25000]);

      const storage = new ThrottlerStorageRedis(redis as any);
      const result = await storage.increment('abc', 60, 10, 30, 'default');

      expect(result.isBlocked).toBe(true);
      expect(result.timeToBlockExpire).toBe(25000);
    });

    it('Redis eval 抛错时降级到内存存储', async () => {
      const redis = createMockRedis(true);
      redis.getClient().eval.mockRejectedValue(new Error('Redis down'));

      const storage = new ThrottlerStorageRedis(redis as any);
      const result = await storage.increment('test', 60, 10, 0, 'default');
      expect(result.totalHits).toBe(1);
      expect(result.isBlocked).toBe(false);
    });

    it('Redis getClient 返回 null 时降级', async () => {
      const redis = createMockRedis(true);
      redis.getClient.mockReturnValue(null);

      const storage = new ThrottlerStorageRedis(redis as any);
      const result = await storage.increment('test', 60, 10, 0, 'default');
      expect(result.totalHits).toBe(1);
    });

    it('reset 删除的 key 与 increment 写入的 key 一致', async () => {
      const redis = createMockRedis(true);
      const client = redis.getClient();
      const storage = new ThrottlerStorageRedis(redis as any);

      await storage.increment('abc', 60, 10, 0, 'default');
      const writtenKey = client.eval.mock.calls[0][2];

      await storage.reset('abc');
      expect(client.del).toHaveBeenCalledWith(writtenKey, 'throttler:abc:blocked');
    });

    it('getRecord 读取的 key 与 increment 写入的 key 一致', async () => {
      const redis = createMockRedis(true);
      const client = redis.getClient();
      const storage = new ThrottlerStorageRedis(redis as any);

      await storage.increment('abc', 60, 10, 0, 'default');
      const writtenKey = client.eval.mock.calls[0][2];

      await storage.getRecord('abc');
      expect(client.zrange).toHaveBeenCalledWith(writtenKey, 0, '-1');
    });
  });
});

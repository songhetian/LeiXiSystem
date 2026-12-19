import { Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomBytes } from 'crypto';
import { RedisService } from './redis.service';
import { errorMessage } from '../error.util';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

interface MemoryRecord {
  hits: number[];
  blockedUntil: number;
}

const KEY_PREFIX = 'throttler:';

/**
 * 滑动窗口限流：查封禁 → 清理窗口外 → 记录本次命中 → 刷新窗口过期 → 计数 → 超限则写封禁。
 * 全部在 Redis 端原子完成，一次 RTT 返回 [totalHits, timeToExpireMs, isBlocked(0/1), timeToBlockExpireMs]。
 *
 * 之前拆成 get + pttl + pipeline(zrem/zadd/pexpire/zcard) + set 四次往返，
 * 且 member 用 `Date.now()` 字符串：同毫秒并发请求会被 ZADD 去重而少计数。
 * 现在 member 由调用方生成（毫秒时间戳 + 随机后缀）保证唯一。
 */
const INCREMENT_SCRIPT = `
local key = KEYS[1]
local blockKey = KEYS[2]
local now = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local blockMs = tonumber(ARGV[4])
local member = ARGV[5]

if redis.call('EXISTS', blockKey) == 1 then
  local blockTtl = redis.call('PTTL', blockKey)
  if blockTtl <= 0 then
    blockTtl = blockMs > 0 and blockMs or ttlMs
  end
  return { limit + 1, ttlMs, 1, blockTtl }
end

redis.call('ZREMRANGEBYSCORE', key, 0, now - ttlMs)
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, ttlMs)
local total = redis.call('ZCARD', key)

local isBlocked = 0
local blockTtl = 0
if total > limit then
  isBlocked = 1
  if blockMs > 0 then
    redis.call('SET', blockKey, '1', 'PX', blockMs)
    blockTtl = blockMs
  end
end

local pttl = redis.call('PTTL', key)
if not pttl or pttl < 0 then pttl = ttlMs end
return { total, pttl, isBlocked, blockTtl }
`;

@Injectable()
export class ThrottlerStorageRedis implements ThrottlerStorage {
  private readonly logger = new Logger(ThrottlerStorageRedis.name);
  private memoryStore = new Map<string, MemoryRecord>();

  constructor(private readonly redis: RedisService) {}

  /** 与 increment 同一套 key 规则，避免 getRecord/addRecord/reset 找不到 increment 写入的记录 */
  private recordKey(key: string): string {
    return KEY_PREFIX + key;
  }

  private blockKey(key: string): string {
    return `${KEY_PREFIX}${key}:blocked`;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!this.redis.isAvailable()) {
      return this.incrementMemory(key, ttl, limit, blockDuration);
    }

    try {
      const client = this.redis.getClient();
      if (!client) {
        return this.incrementMemory(key, ttl, limit, blockDuration);
      }

      const now = Date.now();
      const ttlMs = ttl * 1000;
      // member 必须唯一：同毫秒内多个并发请求若用同一个 member，ZADD 会去重导致少计数
      const member = `${now}-${randomBytes(4).toString('hex')}`;
      const raw = (await client.eval(
        INCREMENT_SCRIPT,
        2,
        this.recordKey(key),
        this.blockKey(key),
        String(now),
        String(ttlMs),
        String(limit),
        String(Math.max(0, blockDuration * 1000)),
        member,
      )) as unknown as [number, number, number, number] | null;

      if (!Array.isArray(raw)) {
        return this.incrementMemory(key, ttl, limit, blockDuration);
      }

      const [totalHits, timeToExpire, isBlocked, timeToBlockExpire] = raw;
      return {
        totalHits: Number(totalHits) || 0,
        timeToExpire: Math.max(0, Number(timeToExpire) || 0),
        isBlocked: Number(isBlocked) === 1,
        timeToBlockExpire: Math.max(0, Number(timeToBlockExpire) || 0),
      };
    } catch (err) {
      this.logger.warn(`限流 Redis 操作失败，降级到内存存储: ${errorMessage(err)}`);
      return this.incrementMemory(key, ttl, limit, blockDuration);
    }
  }

  async getRecord(key: string): Promise<number[]> {
    if (!this.redis.isAvailable()) {
      return this.getRecordMemory(key);
    }

    try {
      const client = this.redis.getClient();
      if (!client) {
        return this.getRecordMemory(key);
      }

      const keyStr = this.recordKey(key);
      const now = Date.now();

      // ioredis 6 的 zrange 重载把 stop 声明为 string | Buffer（接受 '-1' 这种索引写法）
      const scores = await client.zrange(keyStr, 0, '-1');
      const hits = scores.map(Number).filter((t) => t > now - 60000);
      return hits;
    } catch (err) {
      this.logger.warn(`限流 Redis 读取失败，降级到内存存储: ${errorMessage(err)}`);
      return this.getRecordMemory(key);
    }
  }

  async addRecord(key: string, ttl: number): Promise<void> {
    if (!this.redis.isAvailable()) {
      this.addRecordMemory(key, ttl);
      return;
    }

    try {
      const client = this.redis.getClient();
      if (!client) {
        this.addRecordMemory(key, ttl);
        return;
      }

      const keyStr = this.recordKey(key);
      const now = Date.now();
      const ttlMs = ttl * 1000;

      const pipeline = client.pipeline();
      pipeline.zadd(keyStr, now, `${now}-${randomBytes(4).toString('hex')}`);
      pipeline.pexpire(keyStr, ttlMs);
      await pipeline.exec();
    } catch (err) {
      this.logger.warn(`限流 Redis 写入失败，降级到内存存储: ${errorMessage(err)}`);
      this.addRecordMemory(key, ttl);
    }
  }

  async reset(key: string): Promise<void> {
    if (!this.redis.isAvailable()) {
      this.memoryStore.delete(key);
      return;
    }

    try {
      const client = this.redis.getClient();
      if (!client) {
        this.memoryStore.delete(key);
        return;
      }
      await client.del(this.recordKey(key), this.blockKey(key));
    } catch (err) {
      this.logger.warn(`限流 Redis 重置失败: ${errorMessage(err)}`);
      this.memoryStore.delete(key);
    }
  }

  private incrementMemory(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): ThrottlerStorageRecord {
    const now = Date.now();
    const ttlMs = ttl * 1000;
    const windowStart = now - ttlMs;

    let record = this.memoryStore.get(key);
    if (!record) {
      record = { hits: [], blockedUntil: 0 };
      this.memoryStore.set(key, record);
    }

    if (record.blockedUntil > now) {
      return {
        totalHits: limit + 1,
        timeToExpire: Math.max(0, ttlMs),
        isBlocked: true,
        timeToBlockExpire: record.blockedUntil - now,
      };
    }

    record.hits = record.hits.filter((t) => t > windowStart);
    record.hits.push(now);

    const totalHits = record.hits.length;
    const isBlocked = totalHits > limit;
    let timeToBlockExpire = 0;

    if (isBlocked && blockDuration > 0) {
      record.blockedUntil = now + blockDuration * 1000;
      timeToBlockExpire = blockDuration * 1000;
    }

    const oldest = record.hits[0];
    const timeToExpire = oldest ? Math.max(0, oldest + ttlMs - now) : ttlMs;

    return { totalHits, timeToExpire, isBlocked, timeToBlockExpire };
  }

  private getRecordMemory(key: string): number[] {
    const record = this.memoryStore.get(key);
    if (!record) return [];
    const now = Date.now();
    return record.hits.filter((t) => t > now - 60000);
  }

  private addRecordMemory(key: string, ttl: number): void {
    const now = Date.now();
    const ttlMs = ttl * 1000;
    const windowStart = now - ttlMs;

    let record = this.memoryStore.get(key);
    if (!record) {
      record = { hits: [], blockedUntil: 0 };
      this.memoryStore.set(key, record);
    }
    record.hits = record.hits.filter((t) => t > windowStart);
    record.hits.push(now);
  }
}

import { Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import Redis from 'ioredis';
import { errorMessage } from '../error.util';

const DEFAULT_KEY_PREFIX = 'leixi:';

/** 原子读删：读到值则删除并返回，读不到返回 nil。用 Lua 而非 GETDEL（6.2+ 才有） */
const GETDEL_SCRIPT = "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";

/** 原子自增 + 首次设置过期：避免 incr 与 expire 两步之间失败导致 key 永不过期（永久锁死） */
const INCR_WITH_TTL_SCRIPT = `
local v = redis.call('INCR', KEYS[1])
if v == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return v
`;

/**
 * Redis 封装（T22.1）。可选组件：REDIS_URL 缺失时降级为 no-op（isEnabled=false），
 * 不阻断应用启动，调用方据此走直通逻辑。
 *
 * 运行时容错：所有读写方法内部 try/catch，Redis 临时不可用时静默降级，
 * 不导致业务接口 500。
 *
 * Key 前缀：通过 REDIS_KEY_PREFIX 环境变量统一加前缀，避免多实例共享 Redis 时 key 冲突。
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  /** 连接健康度：仅在收到 ready 事件后为 true，任何连接异常立即回退 false */
  private healthy = false;
  readonly isEnabled: boolean = false;
  readonly keyPrefix: string;

  constructor() {
    const url = process.env.REDIS_URL;
    this.keyPrefix = process.env.REDIS_KEY_PREFIX || DEFAULT_KEY_PREFIX;
    if (url) {
      this.client = new Redis(url, {
        maxRetriesPerRequest: 2,
        lazyConnect: false,
        enableOfflineQueue: true,
        keyPrefix: this.keyPrefix,
        // 命令级硬超时（毫秒）。没有它时，Redis 不可用期间命令会留在离线队列里
        // 等待下一次重连：实测故障持续 >20s 后，get/set 可以挂住整个 HTTP 请求
        // 十几秒甚至更久（登录接口 45s 不返回）。maxRetriesPerRequest 只在连接
        // 已建立后按「重试次数」拒绝命令，管不住排队中的命令。
        // 2s 足以覆盖正常 Redis（毫秒级）与高负载下的偶发排队，又能给降级
        // 逻辑一个明确上界；连接不可用的常态由下面的「未就绪直接降级」兜住，
        // 不会每个请求都白等这 2s。
        commandTimeout: 2000,
      });
      this.isEnabled = true;
      this.client.on('ready', () => {
        this.healthy = true;
      });
      this.client.on('end', () => {
        this.healthy = false;
      });
      this.client.on('close', () => {
        this.healthy = false;
      });
      this.client.on('error', (err) => {
        this.healthy = false;
        this.logger.warn(`Redis 连接异常: ${err.message}`);
      });
    }
  }

  /**
   * Redis 是否「可用」：已配置且连接健康。
   * 与 isEnabled 的区别：isEnabled 只表示配置了 REDIS_URL，进程刚启动或连接断开时
   * 仍为 true。限流/鉴权/二级密码通行证等安全相关逻辑必须按可用性判断，
   * 否则会出现「配置了但连不上 → get 返回 null → 校验 fail-open」（S23 A2/A3）。
   */
  isAvailable(): boolean {
    return this.isEnabled && this.healthy;
  }

  /**
   * 连接未就绪（未配置 / 正在重连 / 已断开）时，所有读写一律直接走降级。
   *
   * 不能只靠 commandTimeout 兜底：一次登录会串行触发 get → set → del → multi，
   * 每个命令各等满超时，用户看到的是数秒级延迟。连接本就不可用时，排队等结果
   * 没有任何收益——这些调用点都有明确的降级分支。
   */
  getClient(): Redis {
    if (!this.client) throw new ServiceUnavailableException({ code: 5007, message: 'Redis 未启用（REDIS_URL 未配置）' });
    return this.client;
  }

  async ping(): Promise<string | null> {
    // 健康探针必须真的发一次 PING：不能用缓存的 healthy 直接返回 null，
    // 否则启动瞬间与「刚恢复」时都会误报 down。
    const client = this.client;
    if (!client) return null;
    try {
      return await client.ping();
    } catch (err) {
      this.logger.warn(`Redis ping 失败: ${errorMessage(err)}`);
      return null;
    }
  }

  async incr(key: string): Promise<number> {
    const client = this.client;
    if (!client || !this.healthy) return 0;
    try {
      return await client.incr(key);
    } catch (err) {
      this.logger.warn(`Redis incr 失败 [${key}]: ${errorMessage(err)}`);
      return 0;
    }
  }

  /**
   * 原子自增并在首次计数（值=1）时设置过期，单次 RTT。
   * 供登录失败限流这类「固定窗口计数」使用：旧的 incr + expire 两步写法在两次调用
   * 之间失败/超时时，key 会永久留存，账号被永久锁死。
   */
  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const client = this.client;
    if (!client || !this.healthy) return 0;
    try {
      const result = await client.eval(INCR_WITH_TTL_SCRIPT, 1, key, String(ttlSeconds));
      return Number(result) || 0;
    } catch (err) {
      this.logger.warn(`Redis incrWithTtl 失败 [${key}]: ${errorMessage(err)}`);
      return 0;
    }
  }

  /**
   * 批量读取多个 key（一次 RTT）。
   * 供鉴权守卫这类每次请求要查多个标记（黑名单 + 单设备会话）的热路径合并往返；
   * 连接不可用或命令失败时返回等长的 null 数组，调用方按「未命中」降级。
   */
  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    const client = this.client;
    if (!client || !this.healthy) return keys.map(() => null);
    try {
      const values = await client.mget(...keys);
      return values && values.length === keys.length ? values : keys.map(() => null);
    } catch (err) {
      this.logger.warn(`Redis mget 失败 [${keys.join(',')}]: ${errorMessage(err)}`);
      return keys.map(() => null);
    }
  }

  async expire(key: string, seconds: number): Promise<void> {
    const client = this.client;
    if (!client || !this.healthy) return;
    try {
      await client.expire(key, seconds);
    } catch (err) {
      this.logger.warn(`Redis expire 失败 [${key}]: ${errorMessage(err)}`);
    }
  }

  async get(key: string): Promise<string | null> {
    const client = this.client;
    if (!client || !this.healthy) return null;
    try {
      return await client.get(key);
    } catch (err) {
      this.logger.warn(`Redis get 失败 [${key}]: ${errorMessage(err)}`);
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const client = this.client;
    if (!client || !this.healthy) return;
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await client.set(key, value, 'EX', ttlSeconds);
      } else {
        await client.set(key, value);
      }
    } catch (err) {
      this.logger.warn(`Redis set 失败 [${key}]: ${errorMessage(err)}`);
    }
  }

  async del(key: string): Promise<void> {
    const client = this.client;
    if (!client || !this.healthy) return;
    try {
      await client.del(key);
    } catch (err) {
      this.logger.warn(`Redis del 失败 [${key}]: ${errorMessage(err)}`);
    }
  }

  /**
   * 原子读删：返回旧值并删除。
   * 供「续期 token 轮换」这类必须「只能被消费一次」的场景做占票闸门——
   * 先 get 后 del 的两步写法在并发下会让两个请求都读到归属、各自放行。
   * 用 Lua 脚本而非 GETDEL 命令：脚本自 Redis 2.6 起可用且执行原子，
   * 不受 GETDEL（6.2+）的版本门槛限制。
   *
   * 必须用 `client.eval` 而不是 `client.call('EVAL', ...)`：ioredis 的 keyPrefix
   * 只作用于命令表里的命令（call 不在表内），用 call 会把脚本里的 KEYS 当成裸 key，
   * 而 set/get 走的是带前缀的 key —— 读写错位，getdel 永远命中不到。
   * eval 会按 numkeys 识别 KEYS 并统一加前缀。
   * 连接不可用时返回 null（调用方自行降级，不 fail-open）。
   */
  async getdel(key: string): Promise<string | null> {
    const client = this.client;
    if (!client || !this.healthy) return null;
    try {
      const raw = (await client.eval(GETDEL_SCRIPT, 1, key)) as string | null;
      return raw ?? null;
    } catch (err) {
      this.logger.warn(`Redis getdel 失败 [${key}]: ${errorMessage(err)}`);
      return null;
    }
  }

  async onModuleDestroy() {
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        // ignore
      }
      this.client = null;
    }
  }
}

import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LocalFallbackStore } from '../common/local-fallback-store';
import { UnauthorizedException, ForbiddenException, BadRequestException, NotFoundException } from '@nestjs/common';
import { ERROR_CODES } from '../common/error-codes';
import { messageOf } from '../common/error-messages';
import * as bcrypt from 'bcryptjs';

// Mock PrismaService
function createMockPrisma() {
  return {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    employee: {
      findFirst: jest.fn(),
    },
  } as any;
}

// Mock JwtService
function createMockJwt() {
  return {
    signAsync: jest.fn(),
    verifyAsync: jest.fn(),
  } as any;
}

// Mock LoginRateLimitService
function createMockRateLimit() {
  return {
    assertNotBlocked: jest.fn().mockResolvedValue(undefined),
    registerFailure: jest.fn().mockResolvedValue(undefined),
    reset: jest.fn().mockResolvedValue(undefined),
  } as any;
}

// Mock RedisService
function createMockRedis() {
  return {
    isEnabled: true,
    // 与生产实现一致：业务侧按 isAvailable()（已配置且连接就绪）判断是否走 Redis
    isAvailable: jest.fn(() => true),
    get: jest.fn(),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    // GETDEL：原子读删（轮换占票闸门），默认「key 不存在」
    getdel: jest.fn().mockResolvedValue(null),
  } as any;
}

// Mock EventEmitter2
function createMockEventEmitter() {
  return {
    emit: jest.fn(),
  } as any;
}

// Mock SettingsService
function createMockSettingsService(level = 'medium') {
  return {
    get: jest.fn().mockResolvedValue({ key: 'password_strength_level', value: level }),
  };
}

function createMockPermCache() {
  return {
    getUserInfo: jest.fn(),
    invalidateUser: jest.fn(),
  };
}

describe('AuthService - 单设备登录 (Q16)', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let jwt: ReturnType<typeof createMockJwt>;
  let rateLimit: ReturnType<typeof createMockRateLimit>;
  let redis: ReturnType<typeof createMockRedis>;
  let eventEmitter: ReturnType<typeof createMockEventEmitter>;
  let settingsService: ReturnType<typeof createMockSettingsService>;

  const mockUser = {
    id: 1,
    username: 'admin',
    passwordHash: bcrypt.hashSync('123456', 10),
    name: '管理员',
    status: 'active',
    deletedAt: null,
    roles: [
      {
        role: {
          permissions: [
            { permission: { code: 'dashboard:view' } },
          ],
        },
      },
    ],
  };

  beforeEach(() => {
    prisma = createMockPrisma();
    jwt = createMockJwt();
    rateLimit = createMockRateLimit();
    redis = createMockRedis();
    eventEmitter = createMockEventEmitter();
    settingsService = createMockSettingsService('medium');
    const permCache = createMockPermCache();
    service = new AuthService(prisma, jwt, rateLimit, redis, eventEmitter, settingsService as any, permCache as any);
  });

  afterEach(() => jest.clearAllMocks());

  // ----------------------------------------------------------------
  // login — stores session token in Redis on successful login
  // ----------------------------------------------------------------
  it('stores session token in Redis on successful login', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('new-token-123');
    redis.get.mockResolvedValue(null); // No existing session

    const result = await service.login('admin', '123456');

    expect(result.accessToken).toBe('new-token-123');
    expect(redis.set).toHaveBeenCalledWith(
      'user:session:1',
      'new-token-123',
      expect.any(Number),
    );
  });

  it('login 支持使用员工随机工号登录（大小写不敏感）', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.employee.findFirst.mockResolvedValue({ employeeNo: 'KXQP4821', user: mockUser });
    jwt.signAsync.mockResolvedValue('emp-token');

    const result = await service.login('kxqp4821', '123456');

    expect(result.accessToken).toBe('emp-token');
    expect(prisma.employee.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { employeeNo: 'KXQP4821' } }),
    );
  });

  it('login 返回 mustChangePassword 标记，改密成功后清零', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...mockUser, mustChangePassword: true });
    jwt.signAsync.mockResolvedValue('token');
    const result = await service.login('admin', '123456');
    expect(result.user.mustChangePassword).toBe(true);

    prisma.user.findUnique.mockResolvedValue({ ...mockUser, mustChangePassword: true });
    prisma.user.update.mockResolvedValue({});
    await service.changePassword(1, '123456', 'NewPass123456');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { passwordHash: expect.any(String), mustChangePassword: false },
    });
  });

  // ----------------------------------------------------------------
  // login — emits auth.session_replaced when existing session found
  // ----------------------------------------------------------------
  it('多设备同时在线：再次登录不踢旧设备、不触发 session_replaced，写入独立会话 key', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('new-token-456');
    redis.get.mockResolvedValue('old-token-123'); // 旧设备会话仍在

    await service.login('admin', '123456');

    // 多设备模式：新登录不再广播被迫下线
    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'auth.session_replaced',
      expect.anything(),
    );
    // 新设备写入独立 sid 会话 key，旧设备 token 仍由自己的 key 校验
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^user:session:1:/),
      'new-token-456',
      expect.any(Number),
    );
    // 兼容旧 token / 既有调用方仍写一份全局 key
    expect(redis.set).toHaveBeenCalledWith(
      'user:session:1',
      'new-token-456',
      expect.any(Number),
    );
  });

  // ----------------------------------------------------------------
  // login — does not emit kicked_out when no existing session
  // ----------------------------------------------------------------
  it('does not emit auth.session_replaced when no existing session', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('first-token');
    redis.get.mockResolvedValue(null);

    await service.login('admin', '123456');

    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'auth.session_replaced',
      expect.anything(),
    );
  });

  // ----------------------------------------------------------------
  // login — works when Redis is disabled (no session storage)
  // ----------------------------------------------------------------
  it('works without Redis (Redis disabled, no session storage)', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('token-no-redis');
    redis.isAvailable.mockReturnValue(false);

    const result = await service.login('admin', '123456');

    expect(result.accessToken).toBe('token-no-redis');
    expect(redis.set).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ----------------------------------------------------------------
  // login — invalidates stale perm cache so admin gets fresh permissions
  // （避免 seed.ts 重建角色权限后，admin 还要重登一次才生效）
  // ----------------------------------------------------------------
  it('invalidates perm cache on login so role changes take effect immediately', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('fresh-token');
    redis.get.mockResolvedValue(null);

    const permCache = (service as any).permCache;
    await service.login('admin', '123456');

    expect(permCache.invalidateUser).toHaveBeenCalledWith(1);
  });

  // ----------------------------------------------------------------
  // login — same token re-login does not trigger kicked_out
  // ----------------------------------------------------------------
  it('does not emit kicked_out when re-login with the same token', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('same-token');
    redis.get.mockResolvedValue('same-token'); // Same token

    await service.login('admin', '123456');

    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'auth.session_replaced',
      expect.anything(),
    );
  });

  // ----------------------------------------------------------------
  // login — still rejects wrong password
  // ----------------------------------------------------------------
  it('rejects wrong password and does not store session', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);

    await expect(service.login('admin', 'wrong')).rejects.toThrow(
      UnauthorizedException,
    );

    expect(redis.set).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ----------------------------------------------------------------
  // login — 软删除账号不得登录（密码正确也不行）
  // ----------------------------------------------------------------
  it('软删除账号即使密码正确也不能登录', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...mockUser,
      deletedAt: new Date('2026-09-01'),
    });

    await expect(service.login('admin', '123456')).rejects.toThrow(
      ForbiddenException,
    );

    expect(redis.set).not.toHaveBeenCalled();
    expect(rateLimit.reset).not.toHaveBeenCalled();
  });

  // ----------------------------------------------------------------
  // login — 停用账号不得登录（密码正确也不行）
  // ----------------------------------------------------------------
  it('停用账号即使密码正确也不能登录', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...mockUser, status: 'disabled' });

    await expect(service.login('admin', '123456')).rejects.toThrow(
      ForbiddenException,
    );

    expect(redis.set).not.toHaveBeenCalled();
    expect(rateLimit.reset).not.toHaveBeenCalled();
  });
});

describe('AuthService - changePassword 密码强度校验', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let jwt: ReturnType<typeof createMockJwt>;
  let rateLimit: ReturnType<typeof createMockRateLimit>;
  let redis: ReturnType<typeof createMockRedis>;
  let eventEmitter: ReturnType<typeof createMockEventEmitter>;
  let settingsService: ReturnType<typeof createMockSettingsService>;

  const mockUser = {
    id: 1,
    username: 'admin',
    passwordHash: bcrypt.hashSync('oldPass123', 10),
    name: '管理员',
    roles: [],
  };

  beforeEach(() => {
    prisma = createMockPrisma();
    jwt = createMockJwt();
    rateLimit = createMockRateLimit();
    redis = createMockRedis();
    eventEmitter = createMockEventEmitter();
    settingsService = createMockSettingsService('medium');
    const permCache = createMockPermCache();
    service = new AuthService(prisma, jwt, rateLimit, redis, eventEmitter, settingsService as any, permCache as any);
  });

  afterEach(() => jest.clearAllMocks());

  it('原密码错误时抛出 ForbiddenException', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    await expect(
      service.changePassword(1, 'wrongPass', 'newPass123'),
    ).rejects.toThrow(ForbiddenException);
  });

  /**
   * 「原密码错误」曾复用 5003（=无权限访问该数据）。前端 axios 拦截器
   * （frontend/src/lib/request.ts L58）对 5003 特意**不弹全局 toast**，
   * 而修改密码页（profile/page.tsx）的 catch 又把它当校验错误吞掉，
   * 于是原密码填错时用户得不到任何反馈（静默失败）。
   */
  it('原密码错误应返回专属码 5016「原密码错误」，而非被前端静默的 5003', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);

    const err = await service.changePassword(1, 'wrongPass', 'newPass123').catch((e) => e);
    const payload = (err as any)?.getResponse?.() ?? (err as any)?.response ?? err;

    expect(payload.code).toBe(ERROR_CODES.AUTH_OLD_PASSWORD_WRONG);
    expect(messageOf(payload.code)).toBe('原密码错误');
    expect(payload.code).not.toBe(ERROR_CODES.DATA_NO_PERMISSION);
  });

  it('新密码太短（<8位）时失败', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    await expect(
      service.changePassword(1, 'oldPass123', 'abc1234'),
    ).rejects.toThrow(BadRequestException);
  });

  it('新密码只有字母没有数字时失败', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    await expect(
      service.changePassword(1, 'oldPass123', 'abcdefgh'),
    ).rejects.toThrow(BadRequestException);
  });

  it('新密码只有数字没有字母时失败', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    await expect(
      service.changePassword(1, 'oldPass123', '12345678'),
    ).rejects.toThrow(BadRequestException);
  });

  it('新密码符合要求时成功', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    prisma.user.update.mockResolvedValue({ id: 1 });
    const result = await service.changePassword(1, 'oldPass123', 'newPass123');
    expect(result).toBe(true);
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it('新密码与用户名相同时失败', async () => {
    const userWithLongName = {
      ...mockUser,
      username: 'testuser123',
    };
    prisma.user.findUnique.mockResolvedValue(userWithLongName);
    await expect(
      service.changePassword(1, 'oldPass123', 'testuser123'),
    ).rejects.toThrow(BadRequestException);
  });

  it('新密码是常见弱密码时失败', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    await expect(
      service.changePassword(1, 'oldPass123', 'password1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('弱等级下，6位密码可以通过', async () => {
    settingsService.get.mockResolvedValue({ key: 'password_strength_level', value: 'weak' });
    prisma.user.findUnique.mockResolvedValue(mockUser);
    prisma.user.update.mockResolvedValue({ id: 1 });
    const result = await service.changePassword(1, 'oldPass123', '123456');
    expect(result).toBe(true);
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it('强等级下，需要大小写字母+数字+特殊字符', async () => {
    settingsService.get.mockResolvedValue({ key: 'password_strength_level', value: 'strong' });
    prisma.user.findUnique.mockResolvedValue(mockUser);
    await expect(
      service.changePassword(1, 'oldPass123', 'abcd123456'),
    ).rejects.toThrow(BadRequestException);
  });

  it('强等级下，满足条件的密码可以通过', async () => {
    settingsService.get.mockResolvedValue({ key: 'password_strength_level', value: 'strong' });
    prisma.user.findUnique.mockResolvedValue(mockUser);
    prisma.user.update.mockResolvedValue({ id: 1 });
    const result = await service.changePassword(1, 'oldPass123', 'Abcd1234!@');
    expect(result).toBe(true);
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it('修改密码后将会话置为撤销哨兵值，使已签发的 token 立即失效', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    prisma.user.update.mockResolvedValue({ id: 1 });
    await service.changePassword(1, 'oldPass123', 'newPass123');
    // 不能仅删除 key：JwtAuthGuard 对「无会话记录」采取 fail-open（Redis 重启不误踢全员），
    // 必须写入一个与任何真实 JWT 都不相等的非空哨兵值，旧 token 才会在守卫处被拒。
    const stored = (redis.set as jest.Mock).mock.calls.find(
      (c) => c[0] === 'user:session:1',
    )?.[1];
    expect(stored).toEqual(expect.any(String));
    expect(stored).not.toBe('');
  });

  it('改密后重新登录不会误报「被迫下线」', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...mockUser,
      roles: [],
      status: 'active',
      deletedAt: null,
    });
    jwt.signAsync.mockResolvedValue('brand-new-token');
    // 会话被改密置为撤销哨兵；用户自己重新登录不应收到「其他设备登录」提示
    redis.get.mockResolvedValue('__revoked__');

    await service.login('admin', 'oldPass123');

    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'auth.session_replaced',
      expect.anything(),
    );
    expect(redis.set).toHaveBeenCalledWith(
      'user:session:1',
      'brand-new-token',
      expect.any(Number),
    );
  });
});

/**
 * 「记住我 30 天免登录」：前端不存密码，续期能力由服务端续期 token 承担。
 * access token Cookie 仍只有 2 小时，过期后由 /auth/refresh 静默换发。
 */
describe('AuthService - 记住我（续期 token）', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let jwt: ReturnType<typeof createMockJwt>;
  let redis: ReturnType<typeof createMockRedis>;
  let eventEmitter: ReturnType<typeof createMockEventEmitter>;

  const mockUser = {
    id: 1,
    username: 'admin',
    passwordHash: bcrypt.hashSync('123456', 10),
    realName: '管理员',
    status: 'active',
    deletedAt: null,
    roles: [{ role: { permissions: [{ permission: { code: 'dashboard:view' } }] } }],
  };

  beforeEach(() => {
    prisma = createMockPrisma();
    jwt = createMockJwt();
    redis = createMockRedis();
    eventEmitter = createMockEventEmitter();
    service = new AuthService(
      prisma,
      jwt,
      createMockRateLimit(),
      redis,
      eventEmitter,
      createMockSettingsService('medium') as any,
      createMockPermCache() as any,
    );
  });

  afterEach(() => jest.clearAllMocks());

  it('勾选记住我：登录会签发续期 token，并按 30 天 TTL 落 Redis', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('access-token-1');
    redis.get.mockResolvedValue(null);

    const result = await service.login('admin', '123456', undefined, true);

    expect(result.refreshToken).toEqual(expect.any(String));
    expect(result.refreshToken!.length).toBeGreaterThanOrEqual(64);
    expect(redis.set).toHaveBeenCalledWith(
      `auth:refresh:${result.refreshToken}`,
      '1',
      30 * 24 * 60 * 60,
    );
  });

  it('未勾选记住我：不签发续期 token（仍是 2 小时后重新登录）', async () => {
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('access-token-2');
    redis.get.mockResolvedValue(null);

    const result = await service.login('admin', '123456');

    expect(result.refreshToken).toBeUndefined();
    expect(
      (redis.set as jest.Mock).mock.calls.some(
        (c) =>
          String(c[0]).startsWith('auth:refresh:') &&
          !String(c[0]).startsWith('auth:refresh:devices:'),
      ),
    ).toBe(false);
    // 未勾选记住我的登录也记录设备会话，便于设备清单查看/下线
    expect(
      (redis.set as jest.Mock).mock.calls.some((c) =>
        String(c[0]).startsWith('auth:refresh:devices:'),
      ),
    ).toBe(true);
  });

  it('有效续期 token：换发新 access token，旧续期 token 立即作废（轮换）', async () => {
    redis.getdel.mockResolvedValue('1');
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('access-token-new');

    const result = await service.refresh('old-refresh');

    expect(result.accessToken).toBe('access-token-new');
    expect(redis.del).toHaveBeenCalledWith('auth:refresh:old-refresh');
    // 新 access token 覆盖会话 key：旧 token 在守卫处以「会话不一致」被拒
    expect(redis.set).toHaveBeenCalledWith(
      'user:session:1',
      'access-token-new',
      expect.any(Number),
    );
    expect(result.refreshToken).not.toBe('old-refresh');
  });

  it('续期不是「被顶下线」：不广播 auth.session_replaced', async () => {
    redis.getdel.mockResolvedValue('1');
    // 设备清单读到脏数据 → 按「无设备」处理
    redis.get.mockResolvedValue('old-access-token');
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('access-token-new');

    await service.refresh('r1');

    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'auth.session_replaced',
      expect.anything(),
    );
  });

  it('续期 token 不存在/已吊销 → 401 AUTH_TOKEN_INVALID', async () => {
    redis.getdel.mockResolvedValue(null);

    const err = await service.refresh('nope').catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.getResponse().code).toBe(ERROR_CODES.AUTH_TOKEN_INVALID);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('账号已停用 → 403 并吊销续期 token（不能反复续期）', async () => {
    redis.getdel.mockResolvedValue('1');
    prisma.user.findUnique.mockResolvedValue({ ...mockUser, status: 'disabled' });

    const err = await service.refresh('r2').catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse().code).toBe(ERROR_CODES.AUTH_ACCOUNT_DISABLED);
    expect(redis.del).toHaveBeenCalledWith('auth:refresh:r2');
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('并发续期：旧 token 原子占票，只能被消费一次（第二个请求 401，不放大凭据）', async () => {
    // 模拟竞态：两个请求在任一方删除前都读得到 owner（get 恒返回 '1'），
    // 但 GETDEL 闸门只放行第一个
    redis.get.mockResolvedValue('1');
    let claimed = 0;
    redis.getdel.mockImplementation(() => Promise.resolve(++claimed === 1 ? '1' : null));
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('access-token-new');

    const first = await service.refresh('old-refresh');
    expect(first.refreshToken).not.toBe('old-refresh');

    const second = await service.refresh('old-refresh').catch((e) => e);
    expect(second).toBeInstanceOf(UnauthorizedException);
    expect(second.getResponse().code).toBe(ERROR_CODES.AUTH_TOKEN_INVALID);
    // 只签发了一次：失败的续期请求没有产生任何新凭据
    expect(jwt.signAsync).toHaveBeenCalledTimes(1);
  });

  it('Redis 不可用：本地镜像同样只能占票一次（降级不 fail-open）', async () => {
    redis.isAvailable.mockReturnValue(false);
    const local = new LocalFallbackStore();
    local.set('auth:refresh:old-refresh', '1', 3600);
    const localService = new AuthService(
      prisma,
      jwt,
      createMockRateLimit(),
      redis,
      createMockEventEmitter(),
      createMockSettingsService('medium') as any,
      createMockPermCache() as any,
      local,
    );
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt.signAsync.mockResolvedValue('access-token-new');

    const first = await localService.refresh('old-refresh');
    expect(first.refreshToken).not.toBe('old-refresh');

    const second = await localService.refresh('old-refresh').catch((e) => e);
    expect(second).toBeInstanceOf(UnauthorizedException);
    expect(jwt.signAsync).toHaveBeenCalledTimes(1);
  });

  it('登出吊销续期 token：删除对应 Redis key', async () => {
    await service.revokeRefreshToken('to-revoke');
    expect(redis.del).toHaveBeenCalledWith('auth:refresh:to-revoke');
  });
});

/**
 * 登录设备管理：每个「记住我」的续期 token 都对应一台设备，
 * 用户需要能看见「哪些浏览器还登着」，并把不是自己的踢掉。
 */
describe('AuthService - 登录设备管理', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let jwt: ReturnType<typeof createMockJwt>;
  let redis: any;

  /** 带真实读写语义的 Redis 假实现：设备清单是「读-改-写」的 JSON 文档，纯 jest.fn 测不出来 */
  function createMemoryRedis() {
    const map = new Map<string, string>();
    return {
      isEnabled: true,
      isAvailable: jest.fn(() => true),
      get: jest.fn((k: string) => Promise.resolve(map.has(k) ? map.get(k)! : null)),
      set: jest.fn((k: string, v: string) => {
        map.set(k, v);
        return Promise.resolve();
      }),
      del: jest.fn((k: string) => {
        map.delete(k);
        return Promise.resolve();
      }),
      // GETDEL：返回旧值并删除（原子）
      getdel: jest.fn((k: string) => {
        const v = map.has(k) ? map.get(k)! : null;
        map.delete(k);
        return Promise.resolve(v);
      }),
    };
  }

  const mockUser = {
    id: 1,
    username: 'admin',
    passwordHash: bcrypt.hashSync('123456', 10),
    realName: '管理员',
    status: 'active',
    deletedAt: null,
    roles: [],
  };

  beforeEach(() => {
    prisma = createMockPrisma();
    prisma.user.findUnique.mockResolvedValue(mockUser);
    jwt = createMockJwt();
    jwt.signAsync.mockResolvedValue('access-token-x');
    redis = createMemoryRedis();
    service = new AuthService(
      prisma,
      jwt,
      createMockRateLimit(),
      redis,
      createMockEventEmitter(),
      createMockSettingsService('medium') as any,
      createMockPermCache() as any,
    );
  });

  afterEach(() => jest.clearAllMocks());

  it('设备清单返回可读设备名、IP 与时间，且不含 token 原文', async () => {
    const token = await service.issueRefreshToken(1, {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
      ip: '10.0.0.8',
    });

    const list = await service.listRefreshDevices(1, token);

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      device: 'Chrome · Windows',
      ip: '10.0.0.8',
      current: true,
    });
    expect(list[0].id).toHaveLength(16);
    expect(JSON.stringify(list)).not.toContain(token);
  });

  it('轮换续期后仍是同一台设备（登录时间不变，只刷新最近活跃）', async () => {
    const first = await service.issueRefreshToken(1, { ua: 'UA-Chrome', ip: '1.1.1.1' });
    const before = (await service.listRefreshDevices(1, first))[0];

    const result = await service.refresh(first, { ip: '2.2.2.2' });
    const list = await service.listRefreshDevices(1, result.refreshToken);

    expect(list).toHaveLength(1);
    expect(list[0].createdAt).toBe(before.createdAt);
    // 没带新 UA 时沿用旧设备信息，IP 用本次请求的
    expect(list[0].ip).toBe('2.2.2.2');
    expect(list[0].current).toBe(true);
  });

  it('下线指定设备：只移除那一条，当前设备仍在', async () => {
    const current = await service.issueRefreshToken(1, { ua: 'Mozilla/5.0 Chrome/120.0', ip: '1.1.1.1' });
    const other = await service.issueRefreshToken(1, { ua: 'Mozilla/5.0 Firefox/121.0', ip: '3.3.3.3' });
    const otherId = (await service.listRefreshDevices(1, current)).find((d) => !d.current)!.id;

    await service.revokeDevice(1, otherId, current);

    const list = await service.listRefreshDevices(1, current);
    expect(list).toHaveLength(1);
    expect(list[0].current).toBe(true);
    // 被下线设备的续期 token 必须真的失效，而不只是从清单里消失
    await expect(service.refresh(other)).rejects.toThrow(UnauthorizedException);
  });

  it('下线的设备 id 不存在 → 404 AUTH_DEVICE_NOT_FOUND', async () => {
    await service.issueRefreshToken(1, { ua: 'UA', ip: '1.1.1.1' });

    const err = await service.revokeDevice(1, 'deadbeefdeadbeef').catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(err.getResponse().code).toBe(ERROR_CODES.AUTH_DEVICE_NOT_FOUND);
  });

  it('不允许下线当前设备（避免「能用到 8 小时却无法续期」的中间态）', async () => {
    const current = await service.issueRefreshToken(1, { ua: 'UA', ip: '1.1.1.1' });
    const currentId = (await service.listRefreshDevices(1, current))[0].id;

    const err = await service.revokeDevice(1, currentId, current).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse().message).toContain('退出登录');
  });

  it('退出其他设备：保留当前设备并返回下线数量', async () => {
    const current = await service.issueRefreshToken(1, { ua: 'UA-A', ip: '1.1.1.1' });
    const second = await service.issueRefreshToken(1, { ua: 'UA-B', ip: '2.2.2.2' });
    const third = await service.issueRefreshToken(1, { ua: 'UA-C', ip: '3.3.3.3' });

    const count = await service.revokeOtherDevices(1, current);

    expect(count).toBe(2);
    const list = await service.listRefreshDevices(1, current);
    expect(list).toHaveLength(1);
    expect(list[0].current).toBe(true);
    await expect(service.refresh(second)).rejects.toThrow(UnauthorizedException);
    await expect(service.refresh(third)).rejects.toThrow(UnauthorizedException);
    // 当前设备仍可正常续期
    await expect(service.refresh(current)).resolves.toMatchObject({ accessToken: 'access-token-x' });
  });

  it('设备清单最多保留 20 台，超出时丢弃最早登录的', async () => {
    for (let i = 0; i < 23; i++) {
      await service.issueRefreshToken(1, { ua: `UA-${i}`, ip: `10.0.0.${i}` });
    }
    const list = await service.listRefreshDevices(1);
    expect(list).toHaveLength(20);
  });

  it('电脑和手机可同时在线：两次登录生成不同 sid，会话 key 各自独立', async () => {
    jwt.signAsync
      .mockResolvedValueOnce('pc-token')
      .mockResolvedValueOnce('phone-token');

    const pc = await service.login('admin', '123456', '1.1.1.1', true, 'PC-Chrome');
    const phone = await service.login('admin', '123456', '2.2.2.2', true, 'iPhone-Safari');

    const payloads = (jwt.signAsync as jest.Mock).mock.calls.map((c) => c[0]);
    expect(payloads[0].sid).toBeTruthy();
    expect(payloads[1].sid).toBeTruthy();
    expect(payloads[1].sid).not.toBe(payloads[0].sid);
    expect(redis.set).toHaveBeenCalledWith(
      `user:session:1:${payloads[0].sid}`,
      'pc-token',
      expect.any(Number),
    );
    expect(redis.set).toHaveBeenCalledWith(
      `user:session:1:${payloads[1].sid}`,
      'phone-token',
      expect.any(Number),
    );

    const list = await service.listRefreshDevices(1, phone.refreshToken!, payloads[1].sid);
    expect(list).toHaveLength(2);
    expect(list.filter((d) => d.current)).toHaveLength(1);
    expect(list.find((d) => d.current)?.device).toContain('iOS');
    // 多设备登录不再发被迫下线事件
    expect(service['eventEmitter'].emit).not.toHaveBeenCalledWith(
      'auth.session_replaced',
      expect.anything(),
    );
  });

  it('单独下线一台设备：删除该设备会话 key 并推送定向下线事件，当前设备保留', async () => {
    jwt.signAsync
      .mockResolvedValueOnce('pc-token')
      .mockResolvedValueOnce('phone-token');
    await service.login('admin', '123456', '1.1.1.1', true, 'PC');
    const phone = await service.login('admin', '123456', '2.2.2.2', true, 'iPhone');
    const payloads = (jwt.signAsync as jest.Mock).mock.calls.map((c) => c[0]);
    const pcSid = payloads[0].sid;
    const phoneSid = payloads[1].sid;
    const list = await service.listRefreshDevices(1, phone.refreshToken!, phoneSid);
    const pcId = list.find((d) => !d.current)!.id;

    await service.revokeDevice(1, pcId, phone.refreshToken!, phoneSid);

    expect(redis.del).toHaveBeenCalledWith(`user:session:1:${pcSid}`);
    expect(service['eventEmitter'].emit).toHaveBeenCalledWith(
      'auth.session_revoked',
      expect.objectContaining({ userId: 1, sids: [pcSid] }),
    );
    const remain = await service.listRefreshDevices(1, phone.refreshToken!, phoneSid);
    expect(remain).toHaveLength(1);
    expect(remain[0].current).toBe(true);
  });

  it('退出其他设备：按 sid 清理其他设备会话，当前设备仍可续期', async () => {
    jwt.signAsync
      .mockResolvedValueOnce('pc-token')
      .mockResolvedValueOnce('phone-token')
      .mockResolvedValueOnce('pad-token');
    const pc = await service.login('admin', '123456', '1.1.1.1', true, 'PC');
    const phone = await service.login('admin', '123456', '2.2.2.2', true, 'Phone');
    await service.login('admin', '123456', '3.3.3.3', true, 'Pad');
    const payloads = (jwt.signAsync as jest.Mock).mock.calls.map((c) => c[0]);
    const pcSid = payloads[0].sid;

    const count = await service.revokeOtherDevices(1, pc.refreshToken!, pcSid);

    expect(count).toBe(2);
    expect(redis.del).toHaveBeenCalledWith(`user:session:1:${payloads[1].sid}`);
    expect(redis.del).toHaveBeenCalledWith(`user:session:1:${payloads[2].sid}`);
    const remain = await service.listRefreshDevices(1, pc.refreshToken!, pcSid);
    expect(remain).toHaveLength(1);
    expect(remain[0].current).toBe(true);
    await expect(service.refresh(phone.refreshToken!)).rejects.toThrow(UnauthorizedException);
  });

  it('退出登录只注销当前设备会话，其他设备仍保留', async () => {
    jwt.signAsync
      .mockResolvedValueOnce('pc-token')
      .mockResolvedValueOnce('phone-token');
    const pc = await service.login('admin', '123456', '1.1.1.1', true, 'PC');
    const phone = await service.login('admin', '123456', '2.2.2.2', true, 'Phone');
    const payloads = (jwt.signAsync as jest.Mock).mock.calls.map((c) => c[0]);
    jwt.verifyAsync.mockResolvedValue({
      sub: 1,
      username: 'admin',
      jti: 'j-pc',
      sid: payloads[0].sid,
      sv: 0,
    });

    await service.logout(pc.accessToken);

    expect(redis.del).toHaveBeenCalledWith(`user:session:1:${payloads[0].sid}`);
    expect(await redis.get(`user:session:1:${payloads[1].sid}`)).toBe('phone-token');
    expect(await redis.get(`user:session:1:${payloads[0].sid}`)).toBeNull();
    expect(service['eventEmitter'].emit).toHaveBeenCalledWith('auth.logout', {
      userId: 1,
      sid: payloads[0].sid,
    });
    // 另一台设备仍可正常续期
    await expect(service.refresh(phone.refreshToken!)).resolves.toMatchObject({
      accessToken: 'access-token-x',
    });
  });

  it('改密后递增会话版本，全部设备的旧续期 token 都不能再换票', async () => {
    jwt.signAsync.mockResolvedValueOnce('pc-token');
    const pc = await service.login('admin', '123456', '1.1.1.1', true, 'PC');
    prisma.user.update.mockResolvedValue({});

    await service.changePassword(1, '123456', 'NewPass123456');

    expect(redis.set).toHaveBeenCalledWith(
      'auth:session-version:1',
      expect.any(String),
      expect.any(Number),
    );
    const err = await service.refresh(pc.refreshToken!).catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
  });
});

/**
 * 隐私二级密码：工资条等高敏数据的独立二次验证密码。
 * - 未设置（privacyPasswordHash = null）时工资条验证回退登录密码，兼容存量用户；
 * - 设置后仅认隐私密码；忘记时可用登录密码重置。
 */
describe('AuthService - 隐私二级密码', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let redis: ReturnType<typeof createMockRedis>;

  const LOGIN_HASH = bcrypt.hashSync('loginPass123', 10);
  const PRIVACY_HASH = bcrypt.hashSync('654321', 10);
  const mockUser = {
    id: 1,
    username: 'admin',
    passwordHash: LOGIN_HASH,
    privacyPasswordHash: null as string | null,
    status: 'active',
    deletedAt: null,
  };

  beforeEach(() => {
    prisma = createMockPrisma();
    redis = createMockRedis();
    const jwt = createMockJwt();
    const rateLimit = createMockRateLimit();
    const eventEmitter = createMockEventEmitter();
    const settingsService = createMockSettingsService('medium');
    const permCache = createMockPermCache();
    service = new AuthService(prisma, jwt, rateLimit, redis, eventEmitter, settingsService as any, permCache as any);
  });

  afterEach(() => jest.clearAllMocks());

  describe('getPrivacyPasswordStatus', () => {
    it('未设置：enabled = false', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: null });
      expect(await service.getPrivacyPasswordStatus(1)).toEqual({ enabled: false });
    });

    it('已设置：enabled = true', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });
      expect(await service.getPrivacyPasswordStatus(1)).toEqual({ enabled: true });
    });
  });

  describe('setPrivacyPassword — 首次设置', () => {
    it('无需旧密码即可设置，且存储的是 bcrypt 哈希而非明文', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: null });

      await service.setPrivacyPassword(1, '123456');

      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      const data = prisma.user.update.mock.calls[0][0].data;
      expect(data.privacyPasswordHash).not.toBe('123456');
      expect(bcrypt.compareSync('123456', data.privacyPasswordHash)).toBe(true);
    });
  });

  describe('setPrivacyPassword — 修改（已设置过）', () => {
    it('已设置但未提供旧密码：抛 400 专属码「请输入原二级密码」', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });

      const err = await service.setPrivacyPassword(1, '999888').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      // 全局过滤器按 code 取中央文案覆盖 message，共用 4000 会变成「参数校验失败」
      expect(err.getResponse().code).toBe(ERROR_CODES.AUTH_PRIVACY_OLD_PASSWORD_REQUIRED);
      expect(messageOf(err.getResponse().code)).toBe('请输入原二级密码');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('旧二级密码错误：抛 401 专属码，「原二级密码错误」', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });

      const err = await service.setPrivacyPassword(1, '999888', '000000').catch((e) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.getResponse().code).toBe(ERROR_CODES.AUTH_PRIVACY_PASSWORD_WRONG);
      expect(messageOf(err.getResponse().code)).toBe('原二级密码错误');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('旧二级密码正确：更新为新密码哈希', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });

      await service.setPrivacyPassword(1, '999888', '654321');

      const data = prisma.user.update.mock.calls[0][0].data;
      expect(bcrypt.compareSync('999888', data.privacyPasswordHash)).toBe(true);
      expect(bcrypt.compareSync('654321', data.privacyPasswordHash)).toBe(false);
    });

    it('不能用登录密码冒充旧二级密码通过修改校验', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });

      await expect(service.setPrivacyPassword(1, '999888', 'loginPass123')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('resetPrivacyPassword — 忘记二级密码时用登录密码重置', () => {
    it('登录密码错误：抛 401 专属码，「登录密码错误」', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });

      const err = await service.resetPrivacyPassword(1, 'wrongLogin', '123456').catch((e) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.getResponse().code).toBe(ERROR_CODES.AUTH_LOGIN_PASSWORD_WRONG);
      expect(messageOf(err.getResponse().code)).toBe('登录密码错误');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('登录密码正确：重置二级密码（无需旧二级密码）', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: PRIVACY_HASH });

      await service.resetPrivacyPassword(1, 'loginPass123', '123456');

      const data = prisma.user.update.mock.calls[0][0].data;
      expect(bcrypt.compareSync('123456', data.privacyPasswordHash)).toBe(true);
    });

    it('未设置过二级密码时也允许直接用登录密码设置', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, privacyPasswordHash: null });

      await service.resetPrivacyPassword(1, 'loginPass123', '123456');

      const data = prisma.user.update.mock.calls[0][0].data;
      expect(bcrypt.compareSync('123456', data.privacyPasswordHash)).toBe(true);
    });
  });
});

/**
 * S23 / A3 端到端链路（故障注入）：Redis 已配置但不可用，
 * 登出仍必须把 jti 写进进程内黑名单，且守卫读得到 → 旧 token 立即 401。
 */
describe('AuthService - Redis 故障时登出仍写本地黑名单', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let jwt: ReturnType<typeof createMockJwt>;
  let redis: any;
  let local: LocalFallbackStore;

  const payload = { sub: 1, username: 'admin', jti: 'j1' };
  const OLD_TOKEN = 'old-token';

  beforeEach(() => {
    prisma = createMockPrisma();
    jwt = createMockJwt();
    redis = {
      isEnabled: true,
      isAvailable: jest.fn().mockReturnValue(false),
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    local = new LocalFallbackStore();
    service = new AuthService(
      prisma,
      jwt,
      createMockRateLimit(),
      redis,
      createMockEventEmitter(),
      createMockSettingsService('medium') as any,
      createMockPermCache() as any,
      local,
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
    local.onModuleDestroy();
  });

  it('logout 双写黑名单：Redis 读不到时本地镜像让旧 token 立即失效', async () => {
    jwt.verifyAsync.mockResolvedValue({ ...payload, exp: Math.floor(Date.now() / 1000) + 600 });

    await service.logout(OLD_TOKEN);

    expect(local.get('auth:blacklist:j1')).toBe('1');
    // Redis 连接未就绪（isAvailable=false）时不白发命令，只写本地镜像兜底
    expect(redis.set).not.toHaveBeenCalled();

    // 同一台实例上的守卫：Redis 返回 null，只能靠本地镜像命中黑名单
    const guard = new JwtAuthGuard(jwt, redis, local);
    const req: any = { headers: { cookie: `access_token=${OLD_TOKEN}` } };
    const ctx: any = {
      switchToHttp: () => ({ getRequest: () => req }),
    };

    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });
});

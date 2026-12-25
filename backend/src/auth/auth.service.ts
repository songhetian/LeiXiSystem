import { Injectable, UnauthorizedException, ForbiddenException, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis/redis.service';
import { LocalFallbackStore } from '../common/local-fallback-store';
import { SettingsService } from '../settings/settings.service';
import { LoginRateLimitService } from './login-rate-limit.service';
import { validatePasswordStrength, PasswordStrengthLevel } from '../common/password-strength.util';
import { ERROR_CODES } from '../common/error-codes';
import { PermissionCacheService } from '../common/permission-cache.service';
import { payslipPrivacyKey } from '../common/privacy-key';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import type { User, UserRole, Role, RolePermission, Permission } from '@prisma/client';

const PASSWORD_STRENGTH_SETTING_KEY = 'password_strength_level';
const DEFAULT_PASSWORD_STRENGTH_LEVEL: PasswordStrengthLevel = 'medium';

type UserRoleWithRole = UserRole & {
  role: Role & {
    permissions: (RolePermission & { permission: Permission })[];
  };
};

type UserWithRoles = User & {
  roles: UserRoleWithRole[];
};

export interface PublicUser {
  id: number;
  username: string;
  name: string;
  permissions: string[];
  mustChangePassword: boolean;
}

export interface JwtPayload {
  sub: number;
  username: string;
  jti: string;
  /** 登录/续期时用户是否处于「必须修改初始密码」状态 */
  mustChangePassword?: boolean;
  exp?: number;
  iat?: number;
}

/**
 * JWT 默认过期时间（秒）。与 auth.module.ts 中 JwtModule.register 的 signOptions 对齐。
 * 用于 Redis session key 的 TTL，确保会话记录与 JWT 同步过期。
 */
const JWT_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;

/**
 * 「记住我」续期 token 有效期（30 天）。
 * 与 access token 的 2 小时 Cookie 相互独立：access token 过期后在后台静默续期，
 * 用户 30 天内再次打开系统不需要重新输入密码。
 */
export const REMEMBER_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * 会话撤销哨兵：改密后写入 `user:session:{userId}`，与任何真实 JWT 都不可能相等，
 * 使全部已签发 token 在 JwtAuthGuard 的会话校验处立即失效。
 * 不能直接删除该 key —— 守卫对「无会话记录」（Redis 重启等）采取 fail-open。
 */
const REVOKED_SESSION = '__revoked__';

/**
 * 单个用户最多保留的「已登录设备」条数。
 * 超过后丢弃最早登录的（登录时间最早的记录），避免长期使用后清单无限增长。
 */
const MAX_DEVICES_PER_USER = 20;

/** 「登录设备」存储结构：token 原文只在服务端，对外只暴露 deviceIdOf() 的短 id */
interface RefreshDevice {
  token: string;
  ua: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
}

/** 对外的设备 id：token 的 sha256 前 16 位（不可逆，前端拿不到 token 原文） */
function deviceIdOf(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * 把 User-Agent 压成人能读的设备名（「Chrome · Windows」）。
 * 只做粗粒度识别：这里的目标是让用户认出「这台是不是我」，不是做完整 UA 解析库。
 */
export function describeUserAgent(ua?: string): string {
  if (!ua) return '未知设备';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : /okhttp|Dart|axios|node-fetch/i.test(ua)
              ? '客户端程序'
              : '浏览器';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iOS/.test(ua)
      ? 'iOS'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '未知系统';
  return `${browser} · ${os}`;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly rateLimit: LoginRateLimitService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
    private readonly settingsService: SettingsService,
    private readonly permCache: PermissionCacheService,
    @Optional() private readonly local?: LocalFallbackStore,
  ) {}

  /**
   * 单设备登录 key：user:session:{userId}
   * 存储当前有效的 JWT token，TTL 与 JWT 过期时间一致。
   */
  private sessionKey(userId: number): string {
    return `user:session:${userId}`;
  }

  /** 「记住我」续期 token 的存储 key（value = userId），用于换票时反查归属 */
  private refreshKey(token: string): string {
    return `auth:refresh:${token}`;
  }

  /** 某个用户的「已登录设备」清单 key（value = JSON 数组，见 RefreshDevice） */
  private devicesKey(userId: number): string {
    return `auth:refresh:devices:${userId}`;
  }

  private async readDevices(userId: number): Promise<RefreshDevice[]> {
    const key = this.devicesKey(userId);
    const raw =
      (this.redis.isAvailable() ? await this.redis.get(key) : null) ??
      this.local?.get(key) ??
      null;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as RefreshDevice[]) : [];
    } catch {
      // 存储里的脏数据不该让登录/续期整体失败，按「无设备」处理即可
      return [];
    }
  }

  private async writeDevices(userId: number, list: RefreshDevice[]): Promise<void> {
    const key = this.devicesKey(userId);
    const raw = JSON.stringify(list);
    if (this.redis.isAvailable()) {
      await this.redis.set(key, raw, REMEMBER_TTL_SECONDS);
    }
    this.local?.set(key, raw, REMEMBER_TTL_SECONDS);
  }

  private async tokenOwner(token: string): Promise<number | null> {
    const key = this.refreshKey(token);
    const raw =
      (this.redis.isAvailable() ? await this.redis.get(key) : null) ??
      this.local?.get(key) ??
      null;
    return raw == null ? null : Number(raw);
  }

  /**
   * 原子占票：读到归属的同时立刻消费掉 token（读删一步）。
   * 续期轮换必须走这里而不是 tokenOwner——先读后删的两步写法在并发下
   * 会让两个请求都读到 owner、各自签发新 token，凭据被放大成两张。
   * Redis 不可用时退回本地镜像（get→del 之间无 await，单实例内原子）。
   */
  private async claimTokenOwner(token: string): Promise<number | null> {
    const key = this.refreshKey(token);
    const raw = await this.redis.getdel(key);
    if (raw != null) {
      // 双写口径：Redis 占到票，同步清掉本地镜像，避免降级读出幽灵归属
      this.local?.del(key);
      return Number(raw);
    }
    // Redis 没占到票：要么 token 真不存在，要么 Redis 不可用降级——查本地镜像
    const localRaw = this.local?.get(key) ?? null;
    if (localRaw == null) return null;
    this.local?.del(key);
    return Number(localRaw);
  }

  /**
   * 签发「记住我」续期 token（30 天）。
   * 双写口径与 session / 黑名单一致：Redis 为真源，进程内镜像兜底。
   * Redis 不可用时单实例仍能续期，多实例下退化为「续期失败需重新登录」——
   * 这属于可接受的降级，绝不 fail-open（不能因为存储不可用就把续期无条件放行）。
   *
   * @param meta     当前请求的 UA / IP，用于「登录设备」页展示
   * @param replaces 轮换时被替换掉的旧 token：沿用它的登录时间与设备信息
   */
  async issueRefreshToken(
    userId: number,
    meta?: { ua?: string; ip?: string },
    replaces?: string,
  ): Promise<string> {
    const now = Date.now();
    const devices = await this.readDevices(userId);
    const prev = replaces ? devices.find((d) => d.token === replaces) : undefined;
    const token = randomBytes(32).toString('hex');

    const rest = devices.filter((d) => d.token !== replaces);
    rest.push({
      token,
      ua: meta?.ua || prev?.ua || '',
      ip: meta?.ip || prev?.ip || '',
      createdAt: prev?.createdAt ?? now,
      lastSeenAt: now,
    });
    // 只保留最近登录的若干台，避免长期使用后清单无限增长（Redis 有 TTL，但单用户仍可能攒很多）
    await this.writeDevices(userId, rest.slice(-MAX_DEVICES_PER_USER));

    const key = this.refreshKey(token);
    if (this.redis.isAvailable()) {
      await this.redis.set(key, String(userId), REMEMBER_TTL_SECONDS);
    }
    this.local?.set(key, String(userId), REMEMBER_TTL_SECONDS);
    if (replaces) await this.clearTokenOwner(replaces);
    return token;
  }

  private async clearTokenOwner(token: string): Promise<void> {
    const key = this.refreshKey(token);
    this.local?.del(key);
    if (this.redis.isAvailable()) {
      await this.redis.del(key);
    }
  }

  /** 吊销续期 token（登出 / 账号停用 / 轮换 / 设备下线时作废旧值）；knownUserId：调用方已占票拿到归属时省一次反查 */
  async revokeRefreshToken(token: string, knownUserId?: number): Promise<void> {
    if (!token) return;
    const userId = knownUserId ?? (await this.tokenOwner(token));
    await this.clearTokenOwner(token);
    if (userId == null || Number.isNaN(userId)) return;
    const devices = await this.readDevices(userId);
    const rest = devices.filter((d) => d.token !== token);
    if (rest.length !== devices.length) await this.writeDevices(userId, rest);
  }

  /** 「登录设备」清单（不含 token 原文，只给不可逆的短 id） */
  async listRefreshDevices(userId: number, currentToken?: string) {
    const devices = await this.readDevices(userId);
    return devices
      .slice()
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map((d) => ({
        id: deviceIdOf(d.token),
        device: describeUserAgent(d.ua),
        ip: d.ip || '',
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        current: !!currentToken && d.token === currentToken,
      }));
  }

  /**
   * 下线指定设备。不允许下线「当前设备」：那等于把续期凭据删掉却留着 access token，
   * 用户会处于「还能用 8 小时、但一刷新就掉登录」的诡异状态 —— 当前设备走「退出登录」。
   */
  async revokeDevice(userId: number, id: string, currentToken?: string): Promise<void> {
    const devices = await this.readDevices(userId);
    const target = devices.find((d) => deviceIdOf(d.token) === id);
    if (!target) {
      throw new NotFoundException({
        code: ERROR_CODES.AUTH_DEVICE_NOT_FOUND,
        message: '该设备已下线或登录已过期',
      });
    }
    if (currentToken && target.token === currentToken) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '当前设备请使用「退出登录」',
      });
    }
    await this.revokeRefreshToken(target.token);
  }

  /** 退出其他设备：保留当前设备的续期 token，返回下线数量 */
  async revokeOtherDevices(userId: number, currentToken?: string): Promise<number> {
    const devices = await this.readDevices(userId);
    const others = devices.filter((d) => !currentToken || d.token !== currentToken);
    for (const d of others) {
      await this.clearTokenOwner(d.token);
    }
    if (others.length > 0) {
      await this.writeDevices(
        userId,
        devices.filter((d) => currentToken && d.token === currentToken),
      );
    }
    return others.length;
  }

  /**
   * 用续期 token 换新的 access token。
   *
   * 轮换（rotation）：续期 token 一次性使用，换发后立即吊销旧值；
   * access token 的会话 key 也被覆盖，旧 token 在 JwtAuthGuard 处因不匹配立即失效。
   * 这条路径**不**发 `auth.session_replaced` —— 同一设备续期不是「被顶下线」。
   */
  async refresh(refreshToken: string, meta?: { ua?: string; ip?: string }) {
    // 原子占票：先消费旧 token 再做后续校验，杜绝并发续期各自放行（重复 token 放大）
    const claimed = await this.claimTokenOwner(refreshToken);
    if (claimed == null || Number.isNaN(claimed)) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: '登录状态已过期，请重新登录',
      });
    }
    const userId = claimed;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
      },
    });
    // 停用/软删除账号：连续期 token 一起清掉，避免反复 403 却始终留着一条可续期的凭据
    if (!user || user.deletedAt || user.status !== 'active') {
      // 占票已删掉 owner key，显式带上 userId 让设备清单也能清干净
      await this.revokeRefreshToken(refreshToken, userId);
      throw new ForbiddenException({
        code: ERROR_CODES.AUTH_ACCOUNT_DISABLED,
        message: '账号已停用，请联系管理员',
      });
    }

    const jti = randomUUID();
    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      username: user.username,
      jti,
      mustChangePassword: user.mustChangePassword === true,
    });
    if (this.redis.isAvailable()) {
      await this.redis.set(this.sessionKey(user.id), accessToken, JWT_EXPIRES_IN_SECONDS);
    }
    this.local?.set(this.sessionKey(user.id), accessToken, JWT_EXPIRES_IN_SECONDS);
    const nextRefreshToken = await this.issueRefreshToken(user.id, meta, refreshToken);
    return { user: this.toPublicUser(user), accessToken, refreshToken: nextRefreshToken };
  }

  async login(username: string, password: string, ip?: string, remember = false, ua?: string) {
    // 登录限流：超限直接拒绝，不查库、不暴露账号是否存在（T22.4）
    await this.rateLimit.assertNotBlocked(username, ip);

    const userInclude = {
      roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
    } as const;
    // 登录标识同时支持「账号名（员工姓名，重名带数字后缀）」和「随机工号」
    let user = await this.prisma.user.findUnique({
      where: { username },
      include: userInclude,
    });
    if (!user) {
      const employeeNo = username.trim().toUpperCase();
      if (employeeNo) {
        const employee = await this.prisma.employee.findFirst({
          where: { employeeNo },
          include: { user: { include: userInclude } },
        });
        user = employee?.user ?? null;
      }
    }
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      // 失败计数（Redis 未启用时直通）
      await this.rateLimit.registerFailure(username, ip);
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_INVALID_CREDENTIALS,
        message: '用户名或密码错误',
      });
    }
    // 停用（status != active）与软删除账号一律不得登录。
    // 放在密码校验之后判断，避免用错误码探测账号是否存在。
    if (user.deletedAt || user.status !== 'active') {
      throw new ForbiddenException({
        code: ERROR_CODES.AUTH_ACCOUNT_DISABLED,
        message: '账号已停用，请联系管理员',
      });
    }
    // 成功清零计数
    await this.rateLimit.reset(username);
    const jti = randomUUID();
    const payload: JwtPayload = {
      sub: user.id,
      username: user.username,
      jti,
      mustChangePassword: user.mustChangePassword === true,
    };
    const accessToken = await this.jwt.signAsync(payload);

    // 单设备登录（Q16）：检查 Redis 中是否已有会话，如有则踢旧会话。
    // S23 A3：Redis 故障时用进程内镜像继续判断，避免「新设备登录不踢旧设备」。
    const existingToken =
      (this.redis.isAvailable() ? await this.redis.get(this.sessionKey(user.id)) : null) ??
      this.local?.get(this.sessionKey(user.id)) ??
      null;
    // 撤销哨兵（改密后）不是真实会话，用户本人重新登录不应收到「被迫下线」提示
    if (existingToken && existingToken !== REVOKED_SESSION && existingToken !== accessToken) {
      // 旧会话存在且 token 不同 → 发出 kicked_out 事件
      this.eventEmitter.emit('auth.session_replaced', {
        userId: user.id,
        message: '您的账号在其他设备登录，已被迫下线',
      });
    }
    if (this.redis.isAvailable()) {
      // 存储/覆盖当前 session
      await this.redis.set(
        this.sessionKey(user.id),
        accessToken,
        JWT_EXPIRES_IN_SECONDS,
      );
    }
    // 进程内镜像：Redis 故障时 JwtAuthGuard 仍能校验单设备会话
    this.local?.set(this.sessionKey(user.id), accessToken, JWT_EXPIRES_IN_SECONDS);

    // 登录即失效旧权限缓存：保证 seed.ts / 角色调整后下一次登录立即生效，
    // 避免 admin 看到「按钮无反应」需要再登一次的体验。
    await this.permCache.invalidateUser(user.id);

    // 「记住我」才签发续期 token：未勾选的用户仍然 8 小时后重新登录
    const refreshToken = remember
      ? await this.issueRefreshToken(user.id, { ip, ua })
      : undefined;

    return { user: this.toPublicUser(user), accessToken, refreshToken };
  }

  private blacklistKey(jti: string): string {
    return `auth:blacklist:${jti}`;
  }

  /**
   * 登出：token 进黑名单并发出 auth.logout 事件。
   * 返回解析出的 userId（token 无效/已过期时为 undefined）——登出接口不强制要求
   * 有效会话，控制器据此决定能否顺带清 CSRF token。
   */
  async logout(token: string): Promise<number | undefined> {
    try {
      const payload = await this.jwt.verifyAsync<JwtPayload>(token);
      const exp = payload.exp;
      const ttl = exp ? Math.max(1, exp - Math.floor(Date.now() / 1000)) : JWT_EXPIRES_IN_SECONDS;
      if (payload.jti) {
        // 进程内镜像：Redis 故障时登出也必须立刻生效（S23 A3）
        this.local?.set(this.blacklistKey(payload.jti), '1', ttl);
        if (this.redis.isAvailable()) {
          await this.redis.set(this.blacklistKey(payload.jti), '1', ttl);
        }
      }
      this.eventEmitter.emit('auth.logout', { userId: payload.sub });
      return payload.sub;
    } catch {
      // token 无效就不用加黑名单了
      return undefined;
    }
  }

  async isTokenBlacklisted(jti: string): Promise<boolean> {
    if (!this.redis.isAvailable()) return false;
    const val = await this.redis.get(this.blacklistKey(jti));
    return val !== null;
  }

  async invalidateUserPermCache(userId: number) {
    await this.permCache.invalidateUser(userId);
  }

  async me(userId: number) {
    const user = await this.permCache.getUserInfo(userId);
    return { user };
  }

  async changePassword(userId: number, oldPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException({
      code: ERROR_CODES.AUTH_USER_NOT_FOUND,
      message: '用户不存在',
    });
    const ok = await bcrypt.compare(oldPassword, user.passwordHash);
    if (!ok) throw new ForbiddenException({
      code: ERROR_CODES.AUTH_OLD_PASSWORD_WRONG,
      message: '原密码错误',
    });
    await this.validatePassword(newPassword, user.username);
    const passwordHash = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: false },
    });

    if (this.redis.isAvailable()) {
      // 置为撤销哨兵而非删除：JwtAuthGuard 对无会话记录采取 fail-open，
      // 只有写入一个与任何 JWT 都不相等的值，旧 token 才会立即被拒。
      await this.redis.set(this.sessionKey(userId), REVOKED_SESSION, JWT_EXPIRES_IN_SECONDS);
    }
    // 进程内镜像同步撤销（S23 A3）：Redis 故障时改密也要立即踢掉旧 token
    this.local?.set(this.sessionKey(userId), REVOKED_SESSION, JWT_EXPIRES_IN_SECONDS);
    return true;
  }

  /** 隐私二级密码是否已启用（工资条等高敏数据的独立二次验证） */
  async getPrivacyPasswordStatus(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { privacyPasswordHash: true },
    });
    return { enabled: !!user?.privacyPasswordHash };
  }

  /**
   * 设置/修改隐私二级密码。
   * 首次设置（从未设置过）无需旧密码；已设置则必须携带原二级密码。
   * 强度策略独立于登录密码（常见为 6 位数字），仅由 DTO 限制长度。
   */
  async setPrivacyPassword(userId: number, password: string, oldPassword?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { privacyPasswordHash: true },
    });
    if (!user) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_USER_NOT_FOUND,
        message: '用户不存在',
      });
    }
    if (user.privacyPasswordHash) {
      if (!oldPassword) {
        // 专属码：全局过滤器按 code 取中央文案，共用 4000 会被覆盖成「参数校验失败」
        throw new BadRequestException({
          code: ERROR_CODES.AUTH_PRIVACY_OLD_PASSWORD_REQUIRED,
          message: '请输入原二级密码',
        });
      }
      if (!(await bcrypt.compare(oldPassword, user.privacyPasswordHash))) {
        throw new UnauthorizedException({
          code: ERROR_CODES.AUTH_PRIVACY_PASSWORD_WRONG,
          message: '原二级密码错误',
        });
      }
    }
    const privacyPasswordHash = await bcrypt.hash(password, 10);
    await this.prisma.user.update({ where: { id: userId }, data: { privacyPasswordHash } });
    // 密码一改，之前那张「已验证」通行证必须立刻作废：否则 5 分钟内旧会话
    // 仍可免验证查看工资条，改密码这个动作等于没生效。
    this.local?.del(payslipPrivacyKey(userId));
    await this.redis.del(payslipPrivacyKey(userId));
    return true;
  }

  /** 忘记二级密码：用登录密码核身后重置（已设置/未设置均可，未设置时等价于直接设置） */
  async resetPrivacyPassword(userId: number, loginPassword: string, password: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, status: true, deletedAt: true },
    });
    // 与登录/工资条验证同一口径：停用、软删除、密码错误统一拒绝，不区分原因
    if (
      !user ||
      user.deletedAt ||
      user.status !== 'active' ||
      !(await bcrypt.compare(loginPassword, user.passwordHash))
    ) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_LOGIN_PASSWORD_WRONG,
        message: '登录密码错误',
      });
    }
    const privacyPasswordHash = await bcrypt.hash(password, 10);
    await this.prisma.user.update({ where: { id: userId }, data: { privacyPasswordHash } });
    // 同 setPrivacyPassword：重置后旧通行证作废（怀疑泄露时的第一反应就是重置）
    this.local?.del(payslipPrivacyKey(userId));
    await this.redis.del(payslipPrivacyKey(userId));
    return true;
  }

  private toPublicUser(user: UserWithRoles): PublicUser {
    const permissions: string[] = [];
    for (const ur of user.roles) {
      for (const rp of ur.role.permissions) {
        permissions.push(rp.permission.code);
      }
    }
    return {
      id: user.id,
      username: user.username,
      name: user.realName,
      permissions: Array.from(new Set(permissions)),
      mustChangePassword: user.mustChangePassword === true,
    };
  }

  private async getPasswordStrengthLevel(): Promise<PasswordStrengthLevel> {
    try {
      const setting = await this.settingsService.get(PASSWORD_STRENGTH_SETTING_KEY);
      const value = setting.value;
      if (['weak', 'medium', 'strong'].includes(value)) {
        return value as PasswordStrengthLevel;
      }
      return DEFAULT_PASSWORD_STRENGTH_LEVEL;
    } catch {
      return DEFAULT_PASSWORD_STRENGTH_LEVEL;
    }
  }

  private async validatePassword(password: string, username?: string): Promise<void> {
    const level = await this.getPasswordStrengthLevel();
    const result = validatePasswordStrength(password, { level, username });
    if (!result.valid) {
      throw new BadRequestException({
        code: ERROR_CODES.SYSTEM_USER_PASSWORD_WEAK,
        message: result.errors.join('；'),
      });
    }
  }
}

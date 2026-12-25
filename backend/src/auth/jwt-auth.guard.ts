import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, ForbiddenException, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { RedisService } from '../common/redis/redis.service';
import { LocalFallbackStore } from '../common/local-fallback-store';
import { ERROR_CODES } from '../common/error-codes';

function blacklistKey(jti: string): string {
  return `auth:blacklist:${jti}`;
}

/** 单设备登录会话 key，与 AuthService.login() 写入的 key 保持一致。 */
function sessionKey(userId: number): string {
  return `user:session:${userId}`;
}

/**
 * 未修改初始密码时仍允许访问的路径前缀：
 * 认证/改密/登出/续期、通知未读提醒、健康检查（避免个人中心页面的全局轮询报错）。
 */
const MUST_CHANGE_PASSWORD_ALLOWED_PREFIXES = [
  '/api/v1/auth',
  '/api/v1/notifications',
  '/api/v1/health',
  '/api/v1/live',
  '/api/v1/ready',
];

function isAllowedWhileMustChangePassword(url: string | undefined): boolean {
  const path = (url || '').split('?')[0];
  return MUST_CHANGE_PASSWORD_ALLOWED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

// 从 httpOnly cookie（access_token）解析并校验 JWT（E1：SameSite=Lax）
// 手动解析 cookie 头：@fastify/cookie 的 req.cookies 在 Nest FastifyAdapter 下不可靠
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
    @Optional() private readonly local?: LocalFallbackStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const cookieHeader: string | undefined = req.headers?.cookie;
    const token = cookieHeader
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('access_token='))
      ?.split('=')[1];
    if (!token) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: '未登录或 token 缺失',
      });
    }

    let payload: { sub: number; username: string; jti?: string; mustChangePassword?: boolean };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: 'token 无效或过期',
      });
    }

    // RedisService 内部已 try/catch 降级（连接不可用时返回 null），不会抛出。
    // S23 A3 / D2：Redis 只作为首选来源，进程内镜像（AuthService 双写）在 Redis 故障时
    // 继续承担黑名单与会话校验，避免「登出后 token 仍可用到 7 天过期」。
    // 按 isAvailable()（已配置且连接就绪）判断：连接断开时不再白发命令。
    const redisOn = this.redis.isAvailable();
    const wantBlacklist = !!payload.jti;
    const wantSession = !!payload.sub;

    // 黑名单与会话两个标记合并成一次 MGET：鉴权守卫在每次已登录请求上都要查，
    // 串行两次 GET 会平白多出一倍 RTT。
    let redisBlacklist: string | null = null;
    let redisSession: string | null = null;
    if (redisOn && (wantBlacklist || wantSession)) {
      const keys: string[] = [];
      if (wantBlacklist) keys.push(blacklistKey(payload.jti!));
      if (wantSession) keys.push(sessionKey(payload.sub));
      const values = await this.redis.mget(keys);
      let idx = 0;
      if (wantBlacklist) redisBlacklist = values[idx++] ?? null;
      if (wantSession) redisSession = values[idx] ?? null;
    }

    // 已退出登录的 token 进黑名单
    if (wantBlacklist) {
      const blacklisted = redisBlacklist ?? this.local?.get(blacklistKey(payload.jti!)) ?? null;
      if (blacklisted) {
        throw new UnauthorizedException({
          code: ERROR_CODES.AUTH_TOKEN_INVALID,
          message: 'token 已失效，请重新登录',
        });
      }
    }
    // 单设备登录（Q16）：Redis 中登记的会话 token 与请求 token 不一致，
    // 说明账号已在其他设备登录、或改密后重新登录，当前 token 立即失效。
    // 会话 key 不存在时放行（Redis 重启/清空后不误踢全部在线用户）。
    if (wantSession) {
      const activeToken =
        redisSession ?? this.local?.get(sessionKey(payload.sub)) ?? null;
      if (activeToken && activeToken !== token) {
        throw new UnauthorizedException({
          code: ERROR_CODES.AUTH_TOKEN_INVALID,
          message: '您的账号在其他设备登录，已被迫下线',
        });
      }
    }

    // 首次登录/管理员重置密码后未改密：仅允许访问改密相关接口，防止绕过前端直接调业务 API
    if (payload.mustChangePassword === true && !isAllowedWhileMustChangePassword(req.url)) {
      throw new ForbiddenException({
        code: ERROR_CODES.AUTH_MUST_CHANGE_PASSWORD,
        message: '请先修改初始密码后再使用系统',
      });
    }

    req.user = { id: payload.sub, username: payload.username };
    req.token = token;
    return true;
  }
}

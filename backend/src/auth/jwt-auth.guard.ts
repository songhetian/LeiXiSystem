import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, ForbiddenException, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { RedisService } from '../common/redis/redis.service';
import { LocalFallbackStore } from '../common/local-fallback-store';
import { ERROR_CODES } from '../common/error-codes';

function blacklistKey(jti: string): string {
  return `auth:blacklist:${jti}`;
}

/**
 * 会话 key，与 AuthService 写入保持一致：
 * - 新 token 带 sid：user:session:{userId}:{sid}（每台设备独立，互不踢下线）；
 * - 旧 token 无 sid：user:session:{userId}（兼容存量单会话 token）。
 */
function sessionKey(userId: number, sid?: string): string {
  return sid ? `user:session:${userId}:${sid}` : `user:session:${userId}`;
}

/** 会话版本号 key：改密/重置/停用后递增，旧 token 的 sv 小于它即失效 */
function sessionVersionKey(userId: number): string {
  return `auth:session-version:${userId}`;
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

    let payload: {
      sub: number;
      username: string;
      jti?: string;
      sid?: string;
      sv?: number;
      mustChangePassword?: boolean;
    };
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

    // 黑名单、本设备会话、会话版本合并成一次 MGET：鉴权守卫在每次已登录请求上都要查，
    // 串行多次 GET 会平白多出 RTT。
    let redisBlacklist: string | null = null;
    let redisSession: string | null = null;
    let redisVersion: string | null = null;
    if (redisOn && (wantBlacklist || wantSession)) {
      const keys: string[] = [];
      if (wantBlacklist) keys.push(blacklistKey(payload.jti!));
      if (wantSession) {
        keys.push(sessionKey(payload.sub, payload.sid));
        keys.push(sessionVersionKey(payload.sub));
      }
      const values = await this.redis.mget(keys);
      let idx = 0;
      if (wantBlacklist) redisBlacklist = values[idx++] ?? null;
      if (wantSession) {
        redisSession = values[idx++] ?? null;
        redisVersion = values[idx] ?? null;
      }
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
    // 会话版本校验：改密/管理员重置/停用后版本递增，旧 token（sv 小于当前版本）全部失效
    if (wantSession) {
      const storedVersion =
        redisVersion ?? this.local?.get(sessionVersionKey(payload.sub)) ?? null;
      if (storedVersion != null) {
        const currentVersion = Number(storedVersion);
        if (
          Number.isFinite(currentVersion) &&
          (payload.sv ?? 0) < currentVersion
        ) {
          throw new UnauthorizedException({
            code: ERROR_CODES.AUTH_TOKEN_INVALID,
            message: '登录状态已失效，请重新登录',
          });
        }
      }
    }
    // 会话校验：
    // - 新 token 带 sid：只比对本设备会话 key，其他设备登录/续期不影响本设备；
    // - 旧 token 无 sid：沿用原 user:session:{id} 比对，兼容存量 token。
    // 会话 key 不存在时放行（Redis 重启/清空后不误踢全部在线用户）。
    if (wantSession) {
      const activeToken =
        redisSession ?? this.local?.get(sessionKey(payload.sub, payload.sid)) ?? null;
      if (activeToken && activeToken !== token) {
        throw new UnauthorizedException({
          code: ERROR_CODES.AUTH_TOKEN_INVALID,
          message: payload.sid
            ? '当前设备登录已失效，请重新登录'
            : '您的账号在其他设备登录，已被迫下线',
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

    req.user = payload.sid
      ? { id: payload.sub, username: payload.username, sid: payload.sid }
      : { id: payload.sub, username: payload.username };
    req.token = token;
    return true;
  }
}

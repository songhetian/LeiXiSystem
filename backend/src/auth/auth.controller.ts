import { Controller, Post, Get, Delete, Param, Body, Req, Res, HttpCode, UseGuards, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService, REMEMBER_TTL_SECONDS } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CsrfService } from '../common/csrf.service';
import { ERROR_CODES } from '../common/error-codes';
import { loginSchema, type LoginDto } from './dto/login.dto';
import {
  setPrivacyPasswordSchema,
  resetPrivacyPasswordSchema,
} from './dto/privacy-password.dto';
import type { RequestContext } from '../types/fastify';

/** 续期 token 的 Cookie 作用域：只发给 /api/v1/auth/*，不随业务请求上行 */
const REFRESH_COOKIE_PATH = '/api/v1/auth';

/**
 * access token 的 Cookie 生命期（8 小时）。
 * 与「记住我」的 30 天续期 token 分工：8 小时内不打扰用户（一个工作日），
 * 过期后由续期 token 静默换票；未勾选「记住我」的用户 8 小时后重新登录。
 */
const ACCESS_TTL_SECONDS = 8 * 60 * 60;

/** 从 Cookie 头取指定键；@fastify/cookie 的 req.cookies 在 Nest FastifyAdapter 下不可靠 */
function readCookie(header: unknown, name: string): string | undefined {
  if (typeof header !== 'string') return undefined;
  return header
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

/** 取真实客户端 IP（反代后取 x-forwarded-for 的第一段） */
function clientIpOf(req: FastifyRequest): string | undefined {
  const forwarded = req.headers?.['x-forwarded-for'];
  const raw = (req.ip || (Array.isArray(forwarded) ? forwarded[0] : forwarded) || '')
    .split(',')[0]
    .trim();
  return raw || undefined;
}

/** 取 User-Agent，用于「登录设备」页展示设备名 */
function userAgentOf(req: FastifyRequest): string | undefined {
  const ua = req.headers?.['user-agent'];
  const value = Array.isArray(ua) ? ua[0] : ua;
  return value || undefined;
}

@ApiTags('认证')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly csrfService: CsrfService,
  ) {}

  @Post('login')
  @HttpCode(200)
  // 原始请求限流放宽至 20 次/分钟（避免正常重试误伤）；暴力破解由
  // LoginRateLimitService 基于失败次数（5次失败/15分钟/账号）兜底。
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async login(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: 4000, message: parsed.error.errors[0].message });
    }
    const dto: LoginDto = parsed.data;
    const { username, password, remember } = dto;
    const clientIp = clientIpOf(req);
    const { user, accessToken, refreshToken } = await this.authService.login(
      username,
      password,
      clientIp,
      remember === true,
      userAgentOf(req),
    );
    const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    // 重新登录时把上一轮遗留的续期 token 吊销（不论这次是否勾选「记住我」）：
    // 否则同一浏览器里可能同时存在多条 30 天有效的续期凭据，登出也清不干净。
    const previousRefresh = readCookie(req.headers?.cookie, 'refresh_token');
    if (previousRefresh && previousRefresh !== refreshToken) {
      await this.authService.revokeRefreshToken(previousRefresh);
    }
    const cookies = [
      `access_token=${accessToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ACCESS_TTL_SECONDS}${secureFlag}`,
    ];
    if (refreshToken) {
      cookies.push(
        `refresh_token=${refreshToken}; HttpOnly; SameSite=Lax; Path=${REFRESH_COOKIE_PATH}; Max-Age=${REMEMBER_TTL_SECONDS}${secureFlag}`,
      );
    } else {
      // 取消勾选「记住我」时，必须把上一轮登录遗留的续期 token 一起清掉：
      // 否则它在 30 天内仍然有效，access token 一过期又会把人自动登录回来。
      cookies.push(`refresh_token=; HttpOnly; SameSite=Lax; Path=${REFRESH_COOKIE_PATH}; Max-Age=0`);
    }
    res.header('Set-Cookie', cookies);
    const csrfToken = await this.csrfService.generateToken(user.id);
    res.header('X-CSRF-Token', csrfToken);
    return { code: 0, message: 'ok', data: { user, csrfToken } };
  }

  /**
   * 静默续期：access token 过期后（页面刷新、切回标签页），前端用 HttpOnly 的
   * 续期 token 换一张新的 access token，用户不需要重新输入密码。
   *
   * 续期 token 只存在于 Cookie（前端 JS 读不到），因此这里没有请求体参数；
   * 轮换后的新 token 通过 Set-Cookie 下发。
   */
  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async refresh(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const refreshToken = readCookie(req.headers?.cookie, 'refresh_token');
    if (!refreshToken) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: '登录状态已过期，请重新登录',
      });
    }
    const { user, accessToken, refreshToken: next } = await this.authService.refresh(refreshToken, {
      ip: clientIpOf(req),
      ua: userAgentOf(req),
    });
    const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.header('Set-Cookie', [
      `access_token=${accessToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ACCESS_TTL_SECONDS}${secureFlag}`,
      `refresh_token=${next}; HttpOnly; SameSite=Lax; Path=${REFRESH_COOKIE_PATH}; Max-Age=${REMEMBER_TTL_SECONDS}${secureFlag}`,
    ]);
    const csrfToken = await this.csrfService.generateToken(user.id);
    res.header('X-CSRF-Token', csrfToken);
    return { code: 0, message: 'ok', data: { user, csrfToken } };
  }

  // ===== 登录设备管理（「记住我」签发的续期凭据）=====

  /** 当前账号已登录的设备清单；current 标记本次请求所用的那台 */
  @Get('devices')
  @UseGuards(JwtAuthGuard)
  async devices(@Req() req: FastifyRequest & RequestContext) {
    const current = readCookie(req.headers?.cookie, 'refresh_token');
    const currentSid = (req.user as { sid?: string }).sid;
    const list = await this.authService.listRefreshDevices(req.user.id, current, currentSid);
    return { code: 0, message: 'ok', data: { list } };
  }

  /** 下线指定设备（不能用它下线当前设备，那会留下「能用到 8 小时却无法续期」的中间态） */
  @Delete('devices/:id')
  @UseGuards(JwtAuthGuard)
  async revokeDevice(
    @Param('id') id: string,
    @Req() req: FastifyRequest & RequestContext,
  ) {
    const current = readCookie(req.headers?.cookie, 'refresh_token');
    const currentSid = (req.user as { sid?: string }).sid;
    await this.authService.revokeDevice(req.user.id, id, current, currentSid);
    return { code: 0, message: '已下线该设备' };
  }

  /** 退出其他设备：保留当前设备，返回实际下线的数量 */
  @Delete('devices')
  @UseGuards(JwtAuthGuard)
  async revokeOtherDevices(@Req() req: FastifyRequest & RequestContext) {
    const current = readCookie(req.headers?.cookie, 'refresh_token');
    const currentSid = (req.user as { sid?: string }).sid;
    const count = await this.authService.revokeOtherDevices(req.user.id, current, currentSid);
    return { code: 0, message: `已下线 ${count} 台其他设备`, data: { count } };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@Req() req: RequestContext) {
    const { user } = await this.authService.me(req.user.id);
    return { code: 0, message: 'ok', data: { user } };
  }

  @Get('csrf-token')
  @UseGuards(JwtAuthGuard)
  async getCsrfToken(@Req() req: RequestContext) {
    const userId = req.user.id;
    const token = await this.csrfService.generateToken(userId);
    return { code: 0, message: 'ok', data: { token } };
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async changePassword(@Body() body: { oldPassword: string; newPassword: string }, @Req() req: RequestContext) {
    if (!body.oldPassword || !body.newPassword) {
      throw new BadRequestException({ code: 4000, message: '参数不完整' });
    }
    await this.authService.changePassword(req.user.id, body.oldPassword, body.newPassword);
    return { code: 0, message: '修改成功' };
  }

  // ===== 隐私二级密码（工资条等高敏数据独立二次验证） =====

  @Get('privacy-password/status')
  @UseGuards(JwtAuthGuard)
  async getPrivacyPasswordStatus(@Req() req: RequestContext) {
    const data = await this.authService.getPrivacyPasswordStatus(req.user.id);
    return { code: 0, message: 'ok', data };
  }

  @Post('privacy-password')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async setPrivacyPassword(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = setPrivacyPasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: 4000, message: parsed.error.errors[0].message });
    }
    const { password, oldPassword } = parsed.data;
    await this.authService.setPrivacyPassword(req.user.id, password, oldPassword);
    return { code: 0, message: oldPassword ? '二级密码修改成功' : '二级密码设置成功' };
  }

  @Post('privacy-password/reset')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async resetPrivacyPassword(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = resetPrivacyPasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: 4000, message: parsed.error.errors[0].message });
    }
    const { loginPassword, password } = parsed.data;
    await this.authService.resetPrivacyPassword(req.user.id, loginPassword, password);
    return { code: 0, message: '二级密码重置成功' };
  }

  /**
   * 登出：吊销续期 token 并清空两个 Cookie。
   *
   * 刻意**不**挂 JwtAuthGuard：access token 过期后（2 小时）用户仍可能点「退出登录」，
   * 若此时因 401 提前返回，「记住我」的续期 token 会留在浏览器里 —— 下次打开页面
   * 又自动登录回来，等于退不出去。这里改为尽力而为：能解析出会话就加黑名单并清 CSRF，
   * 解析不出也照样清 Cookie。
   */
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const cookieHeader = req.headers?.cookie;
    const accessToken = readCookie(cookieHeader, 'access_token');
    if (accessToken) {
      const userId = await this.authService.logout(accessToken);
      if (userId) await this.csrfService.invalidateToken(userId);
    }
    const refreshToken = readCookie(cookieHeader, 'refresh_token');
    if (refreshToken) {
      await this.authService.revokeRefreshToken(refreshToken);
    }
    res.header('Set-Cookie', [
      'access_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
      `refresh_token=; HttpOnly; SameSite=Lax; Path=${REFRESH_COOKIE_PATH}; Max-Age=0`,
    ]);
    return { code: 0, message: '已退出登录' };
  }
}

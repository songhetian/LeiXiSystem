import { Controller, Post, Get, HttpCode, Req, Query, UseGuards, Body, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { PunchService, PunchLocationPayload } from './punch.service';
import { GeocodeService } from './geocode.service';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

const selfScheduleSchema = z.object({
  shiftId: z.number().int().positive('班次ID必填'),
});

const supplementNoteSchema = z.object({
  logId: z.number().int().positive('打卡记录ID必填'),
  note: z.string().trim().min(1, '请填写补充说明').max(200, '补充说明最多 200 字'),
});

// 打卡定位入参：全部可选。浏览器拿不到定位时前端会省略这些字段，
// 由后端按内网 IP 兜底判定（ADR-0027）。locationNote 是位置异常时员工填写的说明。
const punchLocationSchema = z.object({
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  accuracy: z.number().min(0).max(100_000).nullish(),
  locationNote: z.string().trim().max(200).nullish(),
  address: z.string().trim().max(255).nullish(),
});

// API 打卡控制器（Q9/Q14）：上班/下班打卡 + 今日状态查询
// userId 一律取自 JWT（req.user.id），不接受前端传入，防止越权
@ApiTags('打卡')
@Controller('attendance/punch')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class PunchController {
  constructor(
    private readonly punchService: PunchService,
    private readonly geocodeService: GeocodeService,
  ) {}

  @Post('clock-in')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async clockIn(@Req() req: RequestContext, @Body() body: unknown) {
    const data = await this.punchService.clockIn(req.user.id, this.locationPayload(req, body));
    return { code: 0, message: 'ok', data };
  }

  @Post('clock-out')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async clockOut(@Req() req: RequestContext, @Body() body: unknown) {
    const data = await this.punchService.clockOut(req.user.id, this.locationPayload(req, body));
    return { code: 0, message: 'ok', data };
  }

  @Get('today')
  @RequirePermission('attendance:view')
  async today(@Req() req: RequestContext) {
    const data = await this.punchService.getToday(req.user.id);
    return { code: 0, message: 'ok', data };
  }

  /** 逆地理编码：把定位坐标转为文字地址（打卡留证，可选） */
  @Get('reverse-geocode')
  @RequirePermission('attendance:view')
  async reverseGeocode(@Query('latitude') latitude?: string, @Query('longitude') longitude?: string) {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '坐标参数无效' });
    }
    const address = await this.geocodeService.reverse(lat, lng);
    return { code: 0, message: 'ok', data: { address } };
  }

  /** 位置异常待审打卡的事后补充说明（仅本人、仅待审记录可补充） */
  @Post('supplement-note')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async supplementNote(@Req() req: RequestContext, @Body() body: unknown) {
    const parsed = supplementNoteSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.punchService.supplementLocationNote(
      req.user.id,
      parsed.data.logId,
      parsed.data.note,
    );
    return { code: 0, message: 'ok', data };
  }

  @Post('self-schedule')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async selfSchedule(@Req() req: RequestContext, @Body() body: unknown) {
    const parsed = selfScheduleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '参数校验失败' });
    }
    const data = await this.punchService.selfSchedule(req.user.id, parsed.data.shiftId);
    return { code: 0, message: 'ok', data };
  }

  /**
   * 组装位置上下文：坐标来自请求体（可选），IP / User-Agent 一律取请求头，
   * 不相信前端自报的 IP —— 那是弱防作弊里最容易被伪造的一环。
   *
   * IP 优先读 `X-Forwarded-For` / `X-Real-IP`：本项目没有打开 Fastify 级
   * trustProxy（那会连带影响全局限流与审计口径），而部署在 nginx 之后时
   * `req.ip` 拿到的是反代容器地址，永远命中不了公司网段。
   * 该 IP 只用于「定位不可用时兜底放行」与留证，被伪造的代价由伪造者自己承担。
   */
  private locationPayload(req: RequestContext, body: unknown): PunchLocationPayload {
    const parsed = punchLocationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '参数校验失败' });
    }
    const userAgent = req.headers?.['user-agent'];
    return {
      location: {
        latitude: parsed.data.latitude ?? null,
        longitude: parsed.data.longitude ?? null,
        accuracy: parsed.data.accuracy ?? null,
        note: parsed.data.locationNote ?? null,
        address: parsed.data.address ?? null,
      },
      clientIp: this.resolveClientIp(req),
      userAgent: typeof userAgent === 'string' ? userAgent : null,
    };
  }

  private resolveClientIp(req: RequestContext): string | null {
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    const realIp = req.headers?.['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim();
    }
    return req.ip ?? null;
  }
}

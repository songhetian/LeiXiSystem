import {
  Controller,
  Post,
  Body,
  Req,
  UseGuards,
  HttpCode,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { VacationService } from './vacation.service';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

const grantSchema = z.object({
  employeeId: z.number().int().positive(),
  days: z.number().refine((v) => v !== 0, '调休天数不能为 0'),
  source: z.enum(['manual', 'conversion', 'reward', 'other']),
  reason: z.string().min(1, '请填写调整原因').max(500),
  effectiveDate: z.string().optional(),
});

@Controller('attendance/comp-time')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class CompTimeController {
  constructor(private readonly vacationService: VacationService) {}

  /** 手工发放/调整调休额度（ADR-0044），支持正负天数 */
  @Post('grant')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async grant(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = grantSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.vacationService.grantCompTime({
      ...parsed.data,
      userId: req.user.id,
    });
    return { code: 0, message: 'ok', data };
  }
}

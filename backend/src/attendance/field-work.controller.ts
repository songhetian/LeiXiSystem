import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
  HttpCode,
  ParseIntPipe,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { FieldWorkService } from './field-work.service';
import { parsePagination } from '../common/pagination.util';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

const createFieldWorkSchema = z.object({
  type: z.enum(['outing', 'trip']),
  startTime: z.string().trim().min(1, '开始时间必填'),
  endTime: z.string().trim().min(1, '结束时间必填'),
  reason: z.string().trim().min(1, '申请事由必填').max(500),
});

@Controller('attendance/field-work')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class FieldWorkController {
  constructor(private readonly fieldWorkService: FieldWorkService) {}

  @Get()
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async list(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('employeeId') employeeId?: string,
    @Req() req?: RequestContext,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.fieldWorkService.list({
      userId: req!.user.id,
      page: pageNum,
      pageSize: pageSizeNum,
      type,
      status,
      startDate,
      endDate,
      employeeId: employeeId ? parseInt(employeeId) : undefined,
    });
    return { code: 0, data };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission(['personal:leave:apply', 'attendance:manage'])
  async create(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = createFieldWorkSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.fieldWorkService.create(req!.user.id, parsed.data);
    return { code: 0, data };
  }

  @Get(':id')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async detail(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.fieldWorkService.detail(id, req!.user.id);
    return { code: 0, data };
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(['personal:leave:apply', 'attendance:manage'])
  async submit(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.fieldWorkService.submit(id, req!.user.id);
    return { code: 0, data };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(['personal:leave:apply', 'attendance:manage'])
  async cancel(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.fieldWorkService.cancel(id, req!.user.id);
    return { code: 0, data };
  }
}

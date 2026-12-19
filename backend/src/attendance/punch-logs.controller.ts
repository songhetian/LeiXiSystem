import { Controller, Get, Post, Body, Query, Req, UseGuards, HttpCode, BadRequestException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { PunchLogsService } from './punch-logs.service';
import { PunchSyncService } from './punch-sync.service';
import { punchImportSchema, type PunchImportDto } from './dto/punch-import.dto';
import { parsePagination } from '../common/pagination.util';
import { ERROR_CODES } from '../common/error-codes';
import { z } from 'zod';
import type { RequestContext } from '../types/fastify';

const adminModifySchema = z.object({
  employeeId: z.number().int().positive('员工ID必填'),
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD'),
  punchType: z.enum(['in', 'out']),
  newTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:mm'),
  result: z.enum(['normal', 'outing', 'trip']),
  reason: z.string().trim().min(1, '修改原因必填').max(500),
  note: z.string().trim().max(500).optional(),
});

@Controller('attendance/punch')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class PunchLogsController {
  constructor(
    private readonly punchLogsService: PunchLogsService,
    private readonly punchSyncService: PunchSyncService,
  ) {}

  @Post('import')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async importCsv(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = punchImportSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: 4000, message: parsed.error.errors[0].message });
    }
    const dto: PunchImportDto = parsed.data;
    const result = await this.punchLogsService.importCsv(dto.csv, req.user.id);
    return { code: 0, message: 'ok', data: result };
  }

  @Get('sync/status')
  @RequirePermission('attendance:manage')
  async getSyncStatus() {
    const result = await this.punchSyncService.getSyncStatus();
    return { code: 0, message: 'ok', data: result };
  }

  @Post('sync')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async syncNow() {
    const result = await this.punchSyncService.syncNow();
    return { code: 0, message: 'ok', data: result };
  }

  @Post('admin-modify')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async adminModify(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = adminModifySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.punchLogsService.adminModify(req.user.id, parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Get('modifications')
  @RequirePermission('attendance:view')
  async modifications(
    @Req() req: RequestContext,
    @Query('employeeId') employeeId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.punchLogsService.listModifications(req.user.id, {
      employeeId: employeeId ? parseInt(employeeId) : undefined,
      startDate,
      endDate,
      page: pageNum,
      pageSize: pageSizeNum,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get()
  @RequirePermission('attendance:view')
  async list(
    @Req() req: RequestContext,
    @Query('employeeNo') employeeNo?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const result = await this.punchLogsService.list(req.user.id, {
      employeeNo,
      startDate,
      endDate,
      status,
      page: pageNum,
      pageSize: pageSizeNum,
    });
    return { code: 0, message: 'ok', data: result };
  }
}

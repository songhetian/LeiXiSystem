import {
  Controller,
  Get,
  Post,
  Delete,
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
import { RemoteWorkService } from './remote-work.service';
import { parsePagination } from '../common/pagination.util';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

const createRemoteWorkSchema = z.object({
  scopeType: z.enum(['employee', 'department']),
  employeeId: z.coerce.number().int().positive().optional(),
  departmentId: z.coerce.number().int().positive().optional(),
  type: z.enum(['home', 'remote']),
  startTime: z.string().trim().min(1, '开始时间必填'),
  endTime: z.string().trim().min(1, '结束时间必填'),
  city: z.string().trim().max(100).optional(),
  address: z.string().trim().max(255).optional(),
  note: z.string().trim().max(255).optional(),
});

@Controller('attendance/remote-works')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class RemoteWorkController {
  constructor(private readonly remoteWorkService: RemoteWorkService) {}

  @Get()
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async list(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('scopeType') scopeType?: string,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('effectiveStatus') effectiveStatus?: string,
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.remoteWorkService.list({
      page: pageNum,
      pageSize: pageSizeNum,
      scopeType,
      type,
      status,
      effectiveStatus,
      employeeId: employeeId ? parseInt(employeeId, 10) : undefined,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
    });
    return { code: 0, data };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async create(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = createRemoteWorkSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.remoteWorkService.create(req.user.id, parsed.data);
    return { code: 0, data };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async cancel(@Param('id', ParseIntPipe) id: number) {
    const data = await this.remoteWorkService.cancel(id);
    return { code: 0, data };
  }

  @Delete(':id')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async remove(@Param('id', ParseIntPipe) id: number) {
    const data = await this.remoteWorkService.remove(id);
    return { code: 0, data };
  }
}

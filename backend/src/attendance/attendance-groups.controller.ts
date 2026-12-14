import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { AttendanceGroupsService } from './attendance-groups.service';
import { ERROR_CODES } from '../common/error-codes';

const groupSchema = z.object({
  code: z.string().min(1, '编码必填').max(50),
  name: z.string().min(1, '名称必填').max(50),
  departmentId: z.number().int().positive().nullable().optional(),
  shiftId: z.number().int().positive().nullable().optional(),
  leaderId: z.number().int().positive().nullable().optional(),
  // 轮转班次序列（钉钉「排班周期」）：按周期依次轮换，为空则整组用默认班次
  rotationShiftIds: z.array(z.number().int().positive()).max(10).nullable().optional(),
  rotationCycleDays: z.number().int().min(1).max(31).optional(),
  description: z.string().max(200).nullable().optional(),
});
const updateGroupSchema = groupSchema.partial().extend({
  status: z.enum(['active', 'disabled']).optional(),
});
const memberSchema = z.object({
  employeeIds: z.array(z.number().int().positive()).max(500),
});

/**
 * 考勤组管理（钉钉式「一组共享默认班次的人」）。
 * 权限沿用考勤管理：组本身影响排班默认班次，属于考勤配置而非普通查询。
 */
@Controller('attendance/groups')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class AttendanceGroupsController {
  constructor(private readonly groupsService: AttendanceGroupsService) {}

  @Get()
  @RequirePermission('attendance:manage')
  async list(
    @Query('departmentId') departmentId?: string,
    @Query('keyword') keyword?: string,
    @Query('status') status?: string,
  ) {
    const data = await this.groupsService.list({
      departmentId: departmentId ? parseInt(departmentId) : undefined,
      keyword,
      status,
    });
    return { code: 0, message: 'ok', data };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async create(@Body() body: unknown) {
    const parsed = groupSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.groupsService.create(parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Put(':id')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const parsed = updateGroupSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.groupsService.update(id, parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Delete(':id')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async remove(@Param('id', ParseIntPipe) id: number) {
    const data = await this.groupsService.remove(id);
    return { code: 0, message: 'ok', data };
  }

  @Get(':id/members')
  @RequirePermission('attendance:manage')
  async members(@Param('id', ParseIntPipe) id: number) {
    const data = await this.groupsService.members(id);
    return { code: 0, message: 'ok', data };
  }

  @Put(':id/members')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async setMembers(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const parsed = memberSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: parsed.error.issues[0]?.message ?? '参数校验失败',
      });
    }
    const data = await this.groupsService.setMembers(id, parsed.data.employeeIds);
    return { code: 0, message: 'ok', data };
  }
}

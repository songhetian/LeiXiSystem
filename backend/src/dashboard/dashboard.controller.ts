import { Controller, Get, Req, UseGuards, Query } from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { DashboardService } from './dashboard.service';
import type { RequestContext } from '../types/fastify';

/**
 * 部门筛选参数解析：非数字/非正数一律当「未指定」，
 * 不让脏查询串变成 `in: [NaN]`（Prisma 会直接抛 500）。
 */
function parseDeptId(raw?: string): number | undefined {
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

@Controller('dashboard')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('stats')
  // 工作台统计含全公司考勤聚合（出勤/迟到/加班），按考勤查看权限收口
  @RequirePermission('attendance:view')
  async getStats(@Req() req: RequestContext, @Query('departmentId') departmentId?: string) {
    const stats = await this.dashboardService.getStats(req.user.id, {
      departmentId: parseDeptId(departmentId),
    });
    return { code: 0, data: stats };
  }

  @Get('attendance-trend')
  @RequirePermission('attendance:view')
  async getAttendanceTrend(
    @Req() req: RequestContext,
    @Query('days') days?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const data = await this.dashboardService.getAttendanceTrend(
      req.user.id,
      days ? parseInt(days) : 7,
      { departmentId: parseDeptId(departmentId) },
    );
    return { code: 0, data };
  }

  @Get('department-stats')
  @RequirePermission('employee:view')
  async getDepartmentStats(@Req() req: RequestContext, @Query('departmentId') departmentId?: string) {
    const data = await this.dashboardService.getDepartmentStats(req.user.id, {
      departmentId: parseDeptId(departmentId),
    });
    return { code: 0, data };
  }
}

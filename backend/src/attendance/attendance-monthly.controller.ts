import { Controller, Get, Query, Post, Body, Param, Req, UseGuards, HttpCode, ParseIntPipe } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { AttendanceMonthlyService } from './attendance-monthly.service';
import { parsePagination } from '../common/pagination.util';
import type { RequestContext } from '../types/fastify';

@Controller('attendance/monthly')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class AttendanceMonthlyController {
  constructor(private readonly monthlyService: AttendanceMonthlyService) {}

  @Get()
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async list(
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('month') month?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Req() req?: RequestContext,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.monthlyService.list({
      employeeId: employeeId ? parseInt(employeeId) : undefined,
      departmentId: departmentId ? parseInt(departmentId) : undefined,
      month,
      status,
      userId: req!.user.id,
      page: pageNum,
      pageSize: pageSizeNum,
    });
    return { code: 0, data };
  }

  @Get('deductions')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async deductions(
    @Query('month') month?: string,
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.monthlyService.deductions({
      month: month ?? '',
      departmentId: departmentId ? parseInt(departmentId) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, data };
  }

  /**
   * 逐日格视图（钉钉「考勤结果」列）：每人每天一格 + 当天事件。
   * 与月报列表分开是因为它不做分页（一格一人一月），一次返回整月矩阵。
   */
  @Get('daily-grid')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async dailyGrid(
    @Query('month') month?: string,
    @Query('departmentId') departmentId?: string,
    @Query('employeeId') employeeId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.monthlyService.dailyGrid({
      month: month ?? '',
      departmentId: departmentId ? parseInt(departmentId) : undefined,
      employeeId: employeeId ? parseInt(employeeId) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, data };
  }

  /**
   * 调休余额（纯推导）：Σ已批「转调休」加班 − Σ已批调休请假。
   * 不建余额表，故任何一次审批回滚都会立刻反映在结果里。
   */
  @Get('comp-time-balance')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async compTimeBalance(
    @Query('employeeId') employeeId: string,
    @Req() req: RequestContext,
  ) {
    const data = await this.monthlyService.compTimeBalance({
      employeeId: parseInt(employeeId),
      userId: req!.user.id,
    });
    return { code: 0, data };
  }

  @Post('generate')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async generate(@Body() body: any, @Req() req: RequestContext) {
    const data = await this.monthlyService.generate({
      employeeId: body.employeeId ? parseInt(body.employeeId) : undefined,
      month: body.month,
      userId: req!.user.id,
    });
    return { code: 0, data };
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async confirm(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.monthlyService.confirm(id, req!.user.id);
    return { code: 0, data };
  }

  @Post(':id/unconfirm')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async unconfirm(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.monthlyService.unconfirm(id, req!.user.id);
    return { code: 0, data };
  }
}

import { Controller, Get, Post, HttpCode, Query, Req, Res, Body, Param, UseGuards } from '@nestjs/common';
import { ReportsService } from './reports.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { beijingNow } from '../common/date.util';
import { createReadStream } from 'fs';
import type { RequestContext } from '../types/fastify';

@Controller('reports')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  /**
   * 导出文件名中的日期后缀。
   *
   * 不能用 `new Date().toISOString().slice(0, 10)`：那是 UTC 日期，生产容器 TZ=UTC 时
   * 北京时间 00:00~08:00 导出的文件名会退回【昨天】，与用户看到的日期不一致。
   */
  private exportDateSuffix(): string {
    const { year, month, day } = beijingNow();
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  @Get('attendance-monthly')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async attendanceMonthly(
    @Query('month') month: string,
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.reportsService.attendanceMonthly({
      month,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('labor-cost')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async laborCost(
    @Query('month') month: string,
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.reportsService.laborCost({
      month,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('hiring-trend')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async hiringTrend(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('groupBy') groupBy?: 'department' | 'month' | 'quarter' | 'year',
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.reportsService.getHiringTrend({
      startDate,
      endDate,
      groupBy,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('probation-pass-rate')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async probationPassRate(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('groupBy') groupBy?: 'department' | 'month' | 'quarter' | 'year',
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.reportsService.getProbationPassRate({
      startDate,
      endDate,
      groupBy,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('attendance-abnormal')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async attendanceAbnormal(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('groupBy') groupBy?: 'department' | 'employee',
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.reportsService.getAttendanceAbnormal({
      startDate,
      endDate,
      groupBy,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('approval-efficiency')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async approvalEfficiency(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('groupBy') groupBy?: 'workflow' | 'department',
    @Query('departmentId') departmentId?: string,
    @Req() req?: RequestContext,
  ) {
    const data = await this.reportsService.getApprovalEfficiency({
      startDate,
      endDate,
      groupBy,
      departmentId: departmentId ? parseInt(departmentId, 10) : undefined,
      userId: req!.user.id,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('employee-structure')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async employeeStructure(@Req() req: RequestContext) {
    const data = await this.reportsService.employeeStructure(req!.user.id);
    return { code: 0, message: 'ok', data };
  }

  @Get('employee-list/export')
  @RequirePermission('reports:view')
  async exportEmployeeList(
    @Query('format') format = 'xlsx',
    @Req() req: RequestContext,
    @Res() res: any,
  ) {
    if (format === 'csv') {
      const csv = await this.reportsService.exportEmployeeListCsv(req!.user.id);
      const filename = `employee-list-${this.exportDateSuffix()}.csv`;
      res.header('Content-Type', 'text/csv; charset=utf-8');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } else {
      const buffer = await this.reportsService.exportEmployeeListXlsx(req!.user.id);
      const filename = `employee-list-${this.exportDateSuffix()}.xlsx`;
      res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    }
  }

  @Get('attendance-monthly/export')
  @RequirePermission('reports:view')
  async exportAttendanceMonthly(
    @Query('month') month: string,
    @Query('format') format = 'xlsx',
    @Req() req: RequestContext,
    @Res() res: any,
  ) {
    if (format === 'csv') {
      const csv = await this.reportsService.exportAttendanceMonthlyCsv({
        month,
        userId: req!.user.id,
      });
      const filename = `attendance-monthly-${month}.csv`;
      res.header('Content-Type', 'text/csv; charset=utf-8');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } else {
      const buffer = await this.reportsService.exportAttendanceMonthlyXlsx({
        month,
        userId: req!.user.id,
      });
      const filename = `attendance-monthly-${month}.xlsx`;
      res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    }
  }

  @Get('labor-cost/export')
  @RequirePermission('reports:view')
  async exportLaborCost(
    @Query('month') month: string,
    @Query('format') format = 'xlsx',
    @Req() req: RequestContext,
    @Res() res: any,
  ) {
    if (format === 'csv') {
      const csv = await this.reportsService.exportLaborCostCsv({
        month,
        userId: req!.user.id,
      });
      const filename = `labor-cost-${month}.csv`;
      res.header('Content-Type', 'text/csv; charset=utf-8');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } else {
      const buffer = await this.reportsService.exportLaborCostXlsx({
        month,
        userId: req!.user.id,
      });
      const filename = `labor-cost-${month}.xlsx`;
      res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    }
  }

  @Post('export')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async createExportTask(@Body() body: any, @Req() req: RequestContext) {
    const data = await this.reportsService.createExportTask({
      type: body.type,
      format: body.format,
      month: body.month,
      userId: req!.user.id,
    });
    return { code: 0, data };
  }

  @Get('export/tasks')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async listExportTasks(
    @Req() req: RequestContext,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const data = await this.reportsService.listTasks(
      req!.user.id,
      page ? parseInt(page, 10) : undefined,
      pageSize ? parseInt(pageSize, 10) : undefined,
    );
    return { code: 0, data };
  }

  @Get('export/:id/status')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async getExportStatus(@Param('id') id: string, @Req() req: RequestContext) {
    const data = await this.reportsService.getTaskStatus(parseInt(id), req!.user.id);
    return { code: 0, data };
  }

  @Post('export/:id/retry')
  @HttpCode(200)
  @RequirePermission('reports:view')
  async retryExportTask(@Param('id') id: string, @Req() req: RequestContext) {
    const data = await this.reportsService.retryTask(parseInt(id), req!.user.id);
    return { code: 0, data };
  }

  @Get('export/:id/download')
  @RequirePermission('reports:view')
  async downloadExport(@Param('id') id: string, @Req() req: RequestContext, @Res() res: any) {
    const { filePath, fileName } = await this.reportsService.getTaskFilePath(parseInt(id), req!.user.id);
    const stream = createReadStream(filePath);
    res.header('Content-Disposition', `attachment; filename="${fileName}"`);
    res.type(fileName.endsWith('.xlsx')
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv; charset=utf-8');
    res.send(stream);
  }
}

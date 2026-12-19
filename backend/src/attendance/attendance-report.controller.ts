import { Controller, Get, Query, Req, Res, UseGuards, HttpCode } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { AttendanceReportService } from './attendance-report.service';
import type { RequestContext } from '../types/fastify';

@Controller('attendance/report')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class AttendanceReportController {
  constructor(private readonly reportService: AttendanceReportService) {}

  /**
   * 公司考勤报表导出（4 个 sheet：打卡时间 / 月度汇总 / 每日统计 / 原始记录）。
   * 结构对齐公司实际考勤报表 Excel。
   */
  @Get('company-export')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async companyExport(
    @Req() req: RequestContext,
    @Res() res: FastifyReply,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const buffer = await this.reportService.exportCompanyAttendance({
      startDate: startDate ?? '',
      endDate: endDate ?? '',
      departmentId: departmentId ? parseInt(departmentId) : undefined,
      userId: req.user.id,
    });
    const fileName = `考勤报表_${startDate}_${endDate}.xlsx`;
    res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.header(
      'Content-Disposition',
      `attachment; filename="attendance-report.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.send(buffer);
  }
}

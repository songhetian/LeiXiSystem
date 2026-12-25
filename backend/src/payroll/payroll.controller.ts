import { Controller, Get, Post, Put, Patch, Param, Body, Query, Req, Res, UseGuards, HttpCode, ParseIntPipe, BadRequestException } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { PayrollService } from './payroll.service';
import { confirmRunSchema, type ConfirmRunDto } from './dto/confirm.dto';
import { CreateSalaryItemDto, UpdateSalaryItemDto } from './dto/salary-item.dto';
import { ToggleSalaryItemDto } from './dto/toggle-salary-item.dto';
import { CreateRunDto } from './dto/create-run.dto';
import { AdjustRunDto } from './dto/adjust-run.dto';
import { parsePagination } from '../common/pagination.util';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

@ApiTags('薪资')
@Controller('payroll')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  @Get('items')
  @HttpCode(200)
  @RequirePermission('payroll:view')
  async listItems(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.payrollService.listSalaryItems({
      page: pageNum,
      pageSize: pageSizeNum,
      status,
    });
    return { code: 0, data };
  }

  @Post('items')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async createItem(@Body() body: CreateSalaryItemDto) {
    const data = await this.payrollService.createSalaryItem({
      code: body.code,
      name: body.name,
      type: body.type,
      amount: body.amount,
      rate: body.rate,
      formula: body.formula,
      sortOrder: body.sortOrder,
    });
    return { code: 0, data };
  }

  @Put('items/:id')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async updateItem(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateSalaryItemDto) {
    const data = await this.payrollService.updateSalaryItem(id, {
      name: body.name,
      type: body.type,
      amount: body.amount,
      rate: body.rate,
      formula: body.formula,
      sortOrder: body.sortOrder,
    });
    return { code: 0, data };
  }

  @Patch('items/:id')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async toggleItem(@Param('id', ParseIntPipe) id: number, @Body() body: ToggleSalaryItemDto) {
    const data = await this.payrollService.toggleSalaryItem(id, body.enabled);
    return { code: 0, data };
  }

  @Get('runs')
  @HttpCode(200)
  @RequirePermission('payroll:view')
  async listRuns(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('month') month?: string,
    @Query('status') status?: string,
    @Req() req?: RequestContext,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.payrollService.listRuns({
      userId: req!.user.id,
      page: pageNum,
      pageSize: pageSizeNum,
      month,
      status,
    });
    return { code: 0, data };
  }

  @Post('runs')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async createRun(@Body() body: CreateRunDto, @Req() req: RequestContext) {
    const data = await this.payrollService.createRun(body.month, req!.user.id);
    return { code: 0, data };
  }

  @Get('runs/:id/details')
  @HttpCode(200)
  @RequirePermission('payroll:view')
  async details(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.payrollService.getRunDetails(id, req!.user.id);
    return { code: 0, data };
  }

  /** 导出算薪批次明细（带导出水印的 Excel，数据范围与明细接口一致） */
  @Get('runs/:id/details/export')
  @RequirePermission('payroll:view')
  async exportDetails(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: RequestContext,
    @Res() res: FastifyReply,
  ) {
    const buffer = await this.payrollService.exportRunDetails(id, req!.user.id);
    res.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.header(
      'Content-Disposition',
      `attachment; filename="payroll-details.xlsx"; filename*=UTF-8''${encodeURIComponent('算薪明细.xlsx')}`,
    );
    res.send(buffer);
  }

  @Post('runs/:id/confirm')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async confirm(@Param('id', ParseIntPipe) id: number, @Body() body: ConfirmRunDto, @Req() req: RequestContext) {
    const parsed = confirmRunSchema.safeParse(body);
    if (!parsed.success) {
      // 参数校验失败统一用 4000；3008 仅用于业务规则「抽检不足 3 人」（payroll.service 内抛出），
      // 此前复用 3008 会让类型/必填错误被中央文案覆盖成「确认前必须抽检至少3名员工对账」。
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.errors[0].message });
    }
    const dto: ConfirmRunDto = parsed.data;
    const data = await this.payrollService.confirmRun(id, req!.user.id, dto.checkedEmployeeIds);
    return { code: 0, data };
  }

  @Post('runs/:id/publish')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async publish(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.payrollService.publishRun(id, req!.user.id);
    return { code: 0, data };
  }

  @Post('runs/:id/recall')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async recall(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.payrollService.recallRun(id, req!.user.id);
    return { code: 0, data };
  }

  @Post('runs/:id/adjust')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async adjust(@Param('id', ParseIntPipe) id: number, @Body() body: AdjustRunDto, @Req() req: RequestContext) {
    const data = await this.payrollService.addAdjustment(
      id,
      {
        employeeId: body.employeeId,
        itemCode: body.itemCode,
        itemName: body.itemName,
        amount: Number(body.amount),
        reason: body.reason,
      },
      req!.user.id,
    );
    return { code: 0, data };
  }
}

import { Controller, Get, Post, Put, Param, Body, Query, UseGuards, HttpCode, ParseIntPipe } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { SocialInsuranceService } from './social-insurance.service';
import {
  CreatePlanDto,
  UpdatePlanDto,
  PreviewAmountsDto,
  SaveEnrollmentDto,
  UpdateEnrollmentDto,
} from './dto/social-insurance.dto';

/**
 * 参保管理（社保公积金）：方案 + 员工参保登记。
 * 算薪批次按参保记录扣个人承担部分（未参保员工不扣），
 * 金额口径与 payroll/engine/social-insurance.ts 单一来源一致。
 */
@ApiTags('薪资')
@Controller('payroll/social-insurance')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class SocialInsuranceController {
  constructor(private readonly service: SocialInsuranceService) {}

  @Get('plans')
  @HttpCode(200)
  @RequirePermission('payroll:view')
  async listPlans() {
    const data = await this.service.listPlans();
    return { code: 0, data };
  }

  @Post('plans')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async createPlan(@Body() body: CreatePlanDto) {
    const data = await this.service.createPlan(body);
    return { code: 0, data };
  }

  @Put('plans/:id')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async updatePlan(@Param('id', ParseIntPipe) id: number, @Body() body: UpdatePlanDto) {
    const data = await this.service.updatePlan(id, body);
    return { code: 0, data };
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('payroll:view')
  async preview(@Body() body: PreviewAmountsDto) {
    const data = await this.service.previewAmounts(body.planId, body.baseAmount);
    return { code: 0, data };
  }

  @Get('enrollments')
  @HttpCode(200)
  @RequirePermission('payroll:view')
  async listEnrollments(
    @Query('month') month?: string,
    @Query('status') status?: string,
    @Query('employeeId') employeeId?: string,
  ) {
    const data = await this.service.listEnrollments({
      month: month || undefined,
      status: status || undefined,
      employeeId: employeeId ? Number(employeeId) : undefined,
    });
    return { code: 0, data };
  }

  @Post('enrollments')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async saveEnrollment(@Body() body: SaveEnrollmentDto) {
    const data = await this.service.saveEnrollment(body);
    return { code: 0, data };
  }

  @Put('enrollments/:id')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  async updateEnrollment(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateEnrollmentDto) {
    const data = await this.service.updateEnrollment(id, body);
    return { code: 0, data };
  }
}

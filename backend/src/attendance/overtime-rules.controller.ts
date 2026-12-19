import {
  Controller,
  Get,
  Put,
  Delete,
  Body,
  Param,
  Query,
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
import { OvertimeRulesService } from './overtime-rules.service';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

const rateSchema = z.number().min(0).max(5).nullable();

const updateGlobalSchema = z.object({
  overtimeRate: z.number().min(0).max(5).optional(),
  overtimeWeekdayRate: rateSchema.optional(),
  overtimeWeekendRate: rateSchema.optional(),
  overtimeHolidayRate: rateSchema.optional(),
  overtimeCompensationMode: z.enum(['keep', 'auto_comp_time', 'auto_overtime_pay']).optional(),
  overtimeKeepExpireAction: z.enum(['comp_time', 'overtime_pay']).optional(),
  resignPendingAction: z.enum(['comp_time', 'overtime_pay']).optional(),
  compTimeCashoutRate: z.number().min(0).max(5).optional(),
  compTimeCashableSources: z.string().max(100).optional(),
});

const upsertRuleSchema = z.object({
  compensationMode: z.enum(['keep', 'auto_comp_time', 'auto_overtime_pay']).nullable().optional(),
  overtimeRate: rateSchema.optional(),
  weekdayRate: rateSchema.optional(),
  weekendRate: rateSchema.optional(),
  holidayRate: rateSchema.optional(),
  remark: z.string().max(255).nullable().optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new BadRequestException({
      code: ERROR_CODES.PARAM_INVALID,
      message: parsed.error.issues[0]?.message ?? '参数校验失败',
    });
  }
  return parsed.data;
}

@Controller('attendance/overtime-rules')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class OvertimeRulesController {
  constructor(private readonly overtimeRulesService: OvertimeRulesService) {}

  @Get()
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async list(
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const data = await this.overtimeRulesService.listRules({
      keyword,
      page: page ? parseInt(page) : undefined,
      pageSize: pageSize ? parseInt(pageSize) : undefined,
    });
    return { code: 0, message: 'ok', data };
  }

  @Get('employee-options')
  @HttpCode(200)
  @RequirePermission('attendance:view')
  async employeeOptions(
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const data = await this.overtimeRulesService.listEmployeeOptions({
      keyword,
      page: page ? parseInt(page) : undefined,
      pageSize: pageSize ? parseInt(pageSize) : undefined,
    });
    return { code: 0, message: 'ok', data };
  }

  @Put('global')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async updateGlobal(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = parseOrThrow(updateGlobalSchema, body);
    const data = await this.overtimeRulesService.updateGlobal(parsed, req.user.id);
    return { code: 0, message: 'ok', data };
  }

  @Put('department/:id')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async upsertDepartment(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
    @Req() req: RequestContext,
  ) {
    const parsed = parseOrThrow(upsertRuleSchema, body);
    const data = await this.overtimeRulesService.upsertRule('department', id, parsed, req.user.id);
    return { code: 0, message: 'ok', data };
  }

  @Put('employee/:id')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async upsertEmployee(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
    @Req() req: RequestContext,
  ) {
    const parsed = parseOrThrow(upsertRuleSchema, body);
    const data = await this.overtimeRulesService.upsertRule('employee', id, parsed, req.user.id);
    return { code: 0, message: 'ok', data };
  }

  @Delete(':scope/:targetId')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async remove(
    @Param('scope') scope: string,
    @Param('targetId', ParseIntPipe) targetId: number,
  ) {
    const data = await this.overtimeRulesService.deleteRule(scope, targetId);
    return { code: 0, message: 'ok', data };
  }
}

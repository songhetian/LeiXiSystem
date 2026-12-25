import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  ParseIntPipe,
  UseGuards,
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { employeeNoSchema } from '@lei/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { EmployeesService } from './employees.service';
import { ERROR_CODES } from '../common/error-codes';
import { parsePagination } from '../common/pagination.util';
import type { RequestContext, AuthenticatedRequest } from '../types/fastify';

const phoneSchema = z.string().regex(/^1[3-9]\d{9}$/, '手机号格式错误').optional().or(z.literal('').transform(() => undefined));

const createSchema = z.object({
  // 工号可自动生成（对齐老项目）：不传则由服务端生成 EMP + 递增序号
  employeeNo: employeeNoSchema.optional(),
  name: z.string().min(1, '姓名必填'),
  departmentId: z.number().int().positive(),
  positionId: z.number().int().positive().optional(),
  attendanceGroupId: z.number().int().positive().nullable().optional(),
  phone: phoneSchema,
  hireDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式错误'),
  salary: z.number().nonnegative('金额不能为负').optional(),
  rating: z.number().int().min(1).max(5).optional(),
  emergencyContact: z.string().max(50).optional(),
  emergencyPhone: z.string().max(20).optional(),
  address: z.string().max(200).optional(),
  education: z.string().max(20).optional(),
  skills: z.string().optional(),
  remark: z.string().optional(),
  tagIds: z.array(z.number().int().positive()).optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  departmentId: z.number().int().positive().optional(),
  positionId: z.number().int().positive().nullable().optional(),
  attendanceGroupId: z.number().int().positive().nullable().optional(),
  phone: phoneSchema,
  salary: z.number().nonnegative().optional(),
  effectiveMonth: z.string().regex(/^\d{4}-\d{2}$/, '生效月份格式错误（YYYY-MM）').optional(),
  rating: z.number().int().min(1).max(5).optional(),
  emergencyContact: z.string().max(50).nullable().optional(),
  emergencyPhone: z.string().max(20).nullable().optional(),
  address: z.string().max(200).nullable().optional(),
  education: z.string().max(20).nullable().optional(),
  skills: z.string().nullable().optional(),
  remark: z.string().nullable().optional(),
  tagIds: z.array(z.number().int().positive()).optional(),
});

const updateMyProfileSchema = z.object({
  phone: phoneSchema,
  address: z.string().optional(),
  email: z.string().email('邮箱格式错误').optional(),
  emergencyContact: z.string().optional(),
  emergencyPhone: z.string().optional(),
});

@ApiTags('员工')
@Controller('employees')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Get('me')
  async getMyProfile(@Req() req: RequestContext) {
    const employee = await this.employeesService.getMyInfo(req.user.id);
    return { code: 0, data: employee };
  }

  @Patch('me/profile')
  @RequirePermission('personal:profile:update')
  async updateMyProfile(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = updateMyProfileSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '参数校验失败' });
    }
    const employee = await this.employeesService.updateMyProfile(
      req.user.id,
      parsed.data,
    );
    return { code: 0, message: 'ok', data: employee };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async create(@Body() body: unknown, @Req() req: RequestContext) {
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === 'phone') {
        throw new UnprocessableEntityException({ code: 1003, message: '手机号格式错误' });
      }
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: issue?.message ?? '参数校验失败' });
    }
    const data = { ...parsed.data, phone: parsed.data.phone ?? null };
    const employee = await this.employeesService.create(data);
    return { code: 0, message: 'ok', data: employee };
  }

  @Get()
  @RequirePermission('employee:view')
  async list(@Req() req: RequestContext, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('keyword') keyword?: string, @Query('departmentId') departmentId?: string, @Query('positionId') positionId?: string, @Query('attendanceGroupId') attendanceGroupId?: string, @Query('status') status?: string, @Query('rating') rating?: string, @Query('dateFrom') dateFrom?: string, @Query('dateTo') dateTo?: string) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const result = await this.employeesService.list(req.user.id, {
      page: pageNum,
      pageSize: pageSizeNum,
      keyword,
      departmentId,
      positionId,
      attendanceGroupId,
      status,
      rating,
      dateFrom,
      dateTo,
    });
    return { code: 0, message: 'ok', data: result };
  }

  @Get('change-logs')
  @RequirePermission('employee:view')
  async listChangeLogs(@Req() req: RequestContext, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('changeType') changeType?: string, @Query('keyword') keyword?: string, @Query('departmentId') departmentId?: string) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const result = await this.employeesService.listChangeLogs(req.user.id, {
      page: pageNum,
      pageSize: pageSizeNum,
      changeType,
      keyword,
      departmentId,
    });
    return { code: 0, message: 'ok', data: result };
  }

  /** 在职员工轻量选项（不分页，受数据范围约束） */
  @Get('options')
  @RequirePermission('employee:view')
  async options(@Req() req: RequestContext) {
    const data = await this.employeesService.options(req.user.id);
    return { code: 0, message: 'ok', data };
  }

  @Get(':id')
  @RequirePermission('employee:view')
  async detail(@Req() req: RequestContext, @Param('id', ParseIntPipe) id: number) {
    const employee = await this.employeesService.detail(req.user.id, id);
    return { code: 0, message: 'ok', data: employee };
  }

  @Get(':id/change-logs')
  @RequirePermission('employee:view')
  async getChangeLogs(@Req() req: RequestContext, @Param('id', ParseIntPipe) id: number) {
    const logs = await this.employeesService.getChangeLogs(req.user.id, id);
    return { code: 0, message: 'ok', data: logs };
  }

  // 改薪前预览：返回当前工资构成 + 改后预估对比，供 HR 提交前弹窗确认（只读）
  @Get(':id/salary-preview')
  @RequirePermission('employee:view')
  async salaryPreview(
    @Req() req: RequestContext,
    @Param('id', ParseIntPipe) id: number,
    @Query('newSalary') newSalaryRaw: string,
    @Query('effectiveMonth') effectiveMonth?: string,
  ) {
    const newSalary = Number(newSalaryRaw);
    if (!Number.isFinite(newSalary) || newSalary < 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: 'newSalary 必须是非负数值' });
    }
    if (effectiveMonth !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(effectiveMonth)) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: 'effectiveMonth 格式应为 YYYY-MM' });
    }
    const data = await this.employeesService.salaryPreview(req.user.id, id, {
      newSalary,
      effectiveMonth,
    });
    return { code: 0, message: 'ok', data };
  }

  @Patch(':id')
  @RequirePermission('employee:manage')
  async update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @Req() req: RequestContext) {
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '参数校验失败' });
    }
    const employee = await this.employeesService.update(id, parsed.data, req.user.id);
    return { code: 0, message: 'ok', data: employee };
  }

  @Post(':id/resign')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async resign(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @Req() req: RequestContext) {
    const schema = z.object({
      resignDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      reason: z.string().max(255).optional(),
    });
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const employee = await this.employeesService.resign(id, req.user.id, parsed.data);
    return { code: 0, message: 'ok', data: employee };
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async restore(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const employee = await this.employeesService.restore(id, req.user.id);
    return { code: 0, message: 'ok', data: employee };
  }

  @Post('batch-update-status')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async batchUpdateStatus(@Body() body: unknown, @Req() req: RequestContext) {
    const schema = z.object({
      ids: z.array(z.number().int().positive()).min(1, '请选择员工'),
      status: z.enum(['active', 'resigned']),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const result = await this.employeesService.batchUpdateStatus(req.user.id, parsed.data);
    return { code: 0, message: 'ok', data: result };
  }

  @Post('batch-update')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async batchUpdate(@Body() body: unknown, @Req() req: RequestContext) {
    const schema = z.object({
      ids: z.array(z.number().int().positive()).min(1, '请选择员工'),
      data: z.object({
        departmentId: z.number().int().positive().optional(),
        positionId: z.number().int().positive().nullish(),
        rating: z.number().int().min(1).max(5).optional(),
      }),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const result = await this.employeesService.batchUpdate(req.user.id, parsed.data);
    return { code: 0, message: 'ok', data: result };
  }

  @Get('export')
  @RequirePermission('employee:manage')
  async exportExcel(@Req() req: RequestContext, @Res() res: FastifyReply) {
    const buffer = await this.employeesService.exportExcel(req.user.id);
    res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.header('Content-Disposition', `attachment; filename="employees_${Date.now()}.xlsx"`);
    res.send(buffer);
  }

  @Get('import/template')
  @RequirePermission('employee:manage')
  async downloadImportTemplate(@Res() res: FastifyReply) {
    const buffer = await this.employeesService.generateImportTemplate();
    res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.header('Content-Disposition', 'attachment; filename="employee_import_template.xlsx"');
    res.send(buffer);
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async importExcel(@Req() req: AuthenticatedRequest) {
    const parts = req.files();
    let buffer: Buffer | null = null;
    if (parts) {
      for await (const part of parts) {
        const chunks: Buffer[] = [];
        for await (const chunk of part.file) {
          chunks.push(chunk);
        }
        buffer = Buffer.concat(chunks);
        break;
      }
    }
    if (!buffer) throw new BadRequestException({ code: 4000, message: '请上传文件' });
    const result = await this.employeesService.importExcel(req.user.id, buffer);
    return { code: 0, message: '导入完成', data: result };
  }
}

import { Controller, Get, Post, Put, Delete, Body, Param, Query, Req, HttpCode, UseGuards, BadRequestException, ParseIntPipe } from '@nestjs/common';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { ERROR_CODES } from '../common/error-codes';
import { PerformanceService } from './performance.service';
import type { RequestContext } from '../types/fastify';

// 绩效周期状态校验
const cycleStatusSchema = z.enum(['draft', 'active', 'closed']);
// 评分模式：hybrid=人工优先无分回退目标（默认/历史）/ manual=只认人工分 / auto=只认目标进度
const scoreModeSchema = z.enum(['hybrid', 'manual', 'auto']);
const cycleSchema = z.object({
  name: z.string().min(1, '周期名称必填'),
  type: z.string().min(1, '周期类型必填'),
  startDate: z.string().min(1, '开始日期必填'),
  endDate: z.string().min(1, '结束日期必填'),
  selfReviewDeadline: z.string().optional(),
  managerReviewDeadline: z.string().optional(),
  calibrationDeadline: z.string().optional(),
  status: cycleStatusSchema.optional(),
  // 评分模式（见 engine/score.ts resolveScore）
  scoreMode: scoreModeSchema.optional(),
  // 等级强制分布：比例按百分比配，缺项按 0 处理（见 engine/score.ts checkRatingDistribution）
  distributionEnabled: z.boolean().optional(),
  distributionRatios: z
    .object({
      S: z.number().min(0).max(100).optional(),
      A: z.number().min(0).max(100).optional(),
      B: z.number().min(0).max(100).optional(),
      C: z.number().min(0).max(100).optional(),
      D: z.number().min(0).max(100).optional(),
    })
    .nullable()
    .optional(),
});
const updateCycleSchema = cycleSchema.partial();

// 绩效目标校验
const goalSchema = z.object({
  cycleId: z.number().int().positive('周期ID非法'),
  employeeId: z.number().int().positive('员工ID非法'),
  title: z.string().min(1, '目标标题必填'),
  description: z.string().optional(),
  weight: z.number().min(0).max(100).optional(),
  targetValue: z.string().optional(),
  actualValue: z.string().optional(),
  progress: z.number().int().min(0).max(100).optional(),
  status: z.string().optional(),
  dueDate: z.string().optional(),
});
const updateGoalSchema = goalSchema.partial();

// 绩效评估校验
const reviewSchema = z.object({
  cycleId: z.number().int().positive('周期ID非法'),
  employeeId: z.number().int().positive('员工ID非法'),
  reviewerId: z.number().int().positive().optional(),
  status: z.string().optional(),
});
const updateReviewSchema = z.object({
  cycleId: z.number().int().positive().optional(),
  employeeId: z.number().int().positive().optional(),
  reviewerId: z.number().int().positive().nullable().optional(),
  selfScore: z.number().min(0).max(100).optional(),
  managerScore: z.number().min(0).max(100).optional(),
  finalScore: z.number().min(0).max(100).optional(),
  rating: z.string().optional(),
  status: z.string().optional(),
  selfComment: z.string().optional(),
  managerComment: z.string().optional(),
  comment: z.string().optional(),
  developmentPlan: z.string().optional(),
  promotionRecommendation: z.boolean().optional(),
});

@Controller('performance')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class PerformanceController {
  constructor(private readonly performanceService: PerformanceService) {}

  // ===== 绩效周期 =====

  @Get('cycles')
  @RequirePermission('performance:view')
  async listCycles(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const result = await this.performanceService.listCycles(
      page ? Number(page) : undefined,
      pageSize ? Number(pageSize) : undefined,
    );
    return { code: 0, message: 'ok', data: result };
  }

  @Post('cycles')
  @HttpCode(200)
  @RequirePermission('performance:cycle:manage')
  async createCycle(@Body() body: unknown) {
    const parsed = cycleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const data = await this.performanceService.createCycle(parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Put('cycles/:id')
  @HttpCode(200)
  @RequirePermission('performance:cycle:manage')
  async updateCycle(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const parsed = updateCycleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const data = await this.performanceService.updateCycle(id, parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Delete('cycles/:id')
  @HttpCode(200)
  @RequirePermission('performance:cycle:manage')
  async removeCycle(@Param('id', ParseIntPipe) id: number) {
    const result = await this.performanceService.removeCycle(id);
    return { code: 0, message: 'ok', data: result };
  }

  /**
   * 等级分布校验（钉钉「等级比例」）：实际 vs 目标 + 偏差说明。
   * 只读，供校准会使用；不改写任何人已定的等级。
   */
  @Get('cycles/:id/distribution')
  @RequirePermission('performance:view')
  async checkDistribution(@Param('id', ParseIntPipe) id: number) {
    const data = await this.performanceService.checkDistribution(id);
    return { code: 0, message: 'ok', data };
  }

  // ===== 绩效目标 =====

  @Post('goals')
  @HttpCode(200)
  @RequirePermission('performance:goal:manage')
  async createGoal(@Body() body: unknown) {
    const parsed = goalSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const data = await this.performanceService.createGoal(parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Get('goals')
  @RequirePermission('performance:view')
  async listGoals(
    @Req() req: RequestContext,
    @Query('cycleId') cycleId?: string,
    @Query('employeeId') employeeId?: string,
  ) {
    const result = await this.performanceService.listGoals(
      req.user.id,
      cycleId !== undefined ? Number(cycleId) : undefined,
      employeeId !== undefined ? Number(employeeId) : undefined,
    );
    return { code: 0, message: 'ok', data: result };
  }

  @Put('goals/:id')
  @HttpCode(200)
  @RequirePermission('performance:goal:manage')
  async updateGoal(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const parsed = updateGoalSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const data = await this.performanceService.updateGoal(id, parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Delete('goals/:id')
  @HttpCode(200)
  @RequirePermission('performance:goal:manage')
  async removeGoal(@Param('id', ParseIntPipe) id: number) {
    const result = await this.performanceService.removeGoal(id);
    return { code: 0, message: 'ok', data: result };
  }

  // ===== 绩效评估 =====

  @Post('reviews')
  @HttpCode(200)
  @RequirePermission('performance:review:manage')
  async createReview(@Body() body: unknown) {
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const data = await this.performanceService.createReview(parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Get('reviews')
  @RequirePermission('performance:view')
  async listReviews(
    @Req() req: RequestContext,
    @Query('cycleId') cycleId?: string,
    @Query('employeeId') employeeId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const result = await this.performanceService.listReviews(
      req.user.id,
      cycleId !== undefined ? Number(cycleId) : undefined,
      employeeId !== undefined ? Number(employeeId) : undefined,
      page ? Number(page) : undefined,
      pageSize ? Number(pageSize) : undefined,
    );
    return { code: 0, message: 'ok', data: result };
  }

  @Put('reviews/:id')
  @HttpCode(200)
  @RequirePermission('performance:review:manage')
  async updateReview(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const parsed = updateReviewSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: parsed.error.issues[0]?.message ?? '参数校验失败' });
    }
    const data = await this.performanceService.updateReview(id, parsed.data);
    return { code: 0, message: 'ok', data };
  }

  @Delete('reviews/:id')
  @HttpCode(200)
  @RequirePermission('performance:review:manage')
  async removeReview(@Param('id', ParseIntPipe) id: number) {
    const result = await this.performanceService.removeReview(id);
    return { code: 0, message: 'ok', data: result };
  }
}
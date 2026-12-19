import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService, DataScope } from '../common/data-scope.service';
import { ERROR_CODES } from '../common/error-codes';
import { $Enums, Prisma } from '@prisma/client';
import { errorCode } from '../common/error.util';
import {
  GOAL_WEIGHT_TOTAL_LIMIT,
  RATINGS,
  canTransitionReview,
  exceedsWeightTotal,
  isReviewStatus,
  isValidScore,
  isValidWeight,
  mapRating,
  nextReviewStatus,
  resolveScore,
  sumWeights,
  weightedGoalScore,
  checkRatingDistribution,
  type RatingRatios,
} from './engine/score';

// 绩效周期状态类型
type CycleStatus = $Enums.PerformanceCycleStatus;
const CYCLE_STATUSES: CycleStatus[] = ['draft', 'active', 'closed'];

// 绩效周期创建 DTO
export interface PerformanceCycleCreateDto {
  name: string;
  type: string;
  startDate: string;
  endDate: string;
  selfReviewDeadline?: string;
  managerReviewDeadline?: string;
  calibrationDeadline?: string;
  status?: CycleStatus;
  /** 是否启用等级强制分布校验（只校验/报告，不自动改写等级） */
  distributionEnabled?: boolean;
  /** 等级比例配置，如 { S: 10, A: 20, B: 50, C: 15, D: 5 }（百分比） */
  distributionRatios?: RatingRatios | null;
  /** 评分模式：hybrid(默认)/manual(只认人工分)/auto(只认目标进度) */
  scoreMode?: string;
}

export interface PerformanceCycleUpdateDto extends Partial<PerformanceCycleCreateDto> {}

// 绩效目标创建 DTO
export interface PerformanceGoalCreateDto {
  cycleId: number;
  employeeId: number;
  title: string;
  description?: string;
  weight?: number;
  targetValue?: string;
  actualValue?: string;
  progress?: number;
  status?: string;
  dueDate?: string;
}

export interface PerformanceGoalUpdateDto extends Partial<Omit<PerformanceGoalCreateDto, 'cycleId' | 'employeeId'>> {}

// 绩效评估创建 DTO
export interface PerformanceReviewCreateDto {
  cycleId: number;
  employeeId: number;
  reviewerId?: number | null;
  status?: string;
}

export interface PerformanceReviewUpdateDto extends Partial<PerformanceReviewCreateDto> {
  selfScore?: number;
  managerScore?: number;
  finalScore?: number;
  rating?: string;
  selfComment?: string;
  managerComment?: string;
  comment?: string;
  developmentPlan?: string;
  promotionRecommendation?: boolean;
}

@Injectable()
export class PerformanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
  ) {}

  // ===== 绩效周期 =====

  async createCycle(dto: PerformanceCycleCreateDto) {
    // 校验结束日期不能早于开始日期
    if (dto.endDate < dto.startDate) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_DATE_INVALID,
        message: '周期结束日期必须晚于或等于开始日期',
      });
    }
    const status = dto.status ?? 'draft';
    // 等级比例是 JSON 列：显式传 null 用 Prisma.DbNull 表示「清空」，直接传 null 类型不通过
    const { distributionRatios, ...rest } = dto;
    try {
      return await this.prisma.performanceCycle.create({
        data: {
          ...rest,
          status: status as CycleStatus,
          ...(distributionRatios !== undefined
            ? { distributionRatios: distributionRatios ?? Prisma.DbNull }
            : {}),
        },
      });
    } catch (e) {
      if (errorCode(e) === 'P2002') {
        throw new BadRequestException({
          code: ERROR_CODES.PERFORMANCE_CYCLE_NAME_EXISTS,
          message: '绩效周期名称已存在',
        });
      }
      throw e;
    }
  }

  // 绩效周期是公司级时间周期，无部门维度，故不做数据隔离
  async listCycles(page = 1, pageSize = 100) {
    const safePage = page > 0 ? page : 1;
    const safePageSize = pageSize > 0 ? Math.min(pageSize, 200) : 100;
    const [list, total] = await Promise.all([
      this.prisma.performanceCycle.findMany({
        orderBy: { id: 'asc' },
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
        // 关联目标与评估，返回数量统计
        include: {
          _count: { select: { goals: true, reviews: true } },
        },
      }),
      this.prisma.performanceCycle.count(),
    ]);
    return { list, total: Number(total ?? list.length), page: safePage, pageSize: safePageSize };
  }

  /**
   * 等级分布校验（钉钉「等级比例」/ 校准会口径）：只出报告，不自动改等级。
   *
   * 为什么不做强制改写：强制分布是否必须刷掉「末位」是管理决策，
   * 让算法直接踩人改等级，配置一错或人数太少就会把稳定输出的人批量打成 D。
   * 因此这里只统计「实际 vs 目标 + 偏差」，由校准会决定是否调整。
   */
  async checkDistribution(cycleId: number) {
    const cycle = await this.prisma.performanceCycle.findUnique({ where: { id: cycleId } });
    if (!cycle) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_NOT_FOUND,
        message: '绩效周期不存在',
      });
    }
    // 数据库侧按等级分组计数，不再把整个周期的评估明细全部加载进内存
    const groups = await this.prisma.performanceReview.groupBy({
      by: ['rating'],
      where: { cycleId },
      _count: { _all: true },
    });
    const ratings: Array<string | null | undefined> = [];
    let reviewCount = 0;
    for (const g of groups ?? []) {
      const count = Number((g as any)._count?._all ?? 0);
      reviewCount += count;
      for (let i = 0; i < count; i++) ratings.push(g.rating);
    }
    const ratios = (cycle.distributionRatios ?? {}) as RatingRatios;
    const check = checkRatingDistribution(ratings, ratios);
    return {
      cycleId,
      cycleName: cycle.name,
      distributionEnabled: cycle.distributionEnabled,
      ratios,
      // 未达标率：已定级占比，便于判断「还没评完」还是「真的超标」
      ratedCount: check.total,
      reviewCount,
      ...check,
    };
  }

  async updateCycle(id: number, dto: PerformanceCycleUpdateDto) {
    const cycle = await this.prisma.performanceCycle.findUnique({ where: { id } });
    if (!cycle) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_NOT_FOUND,
        message: '绩效周期不存在',
      });
    }
    // 状态切换校验：仅允许 draft/active/closed 三种状态
    if (dto.status !== undefined && !CYCLE_STATUSES.includes(dto.status)) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_STATUS_INVALID,
        message: '非法状态，仅支持 draft/active/closed',
      });
    }
    // 日期先后校验：库中 startDate/endDate 是 @db.Date（Prisma 返回 Date，
    // UTC 午夜），DTO 是 'YYYY-MM-DD' 字符串。混比（Date < string）恒为 false，
    // 因此必须先统一归一化为日期字符串再比较。
    const startDate = this.toDateString(dto.startDate ?? cycle.startDate);
    const endDate = this.toDateString(dto.endDate ?? cycle.endDate);
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_DATE_INVALID,
        message: '周期结束日期必须晚于或等于开始日期',
      });
    }
    // 仅更新显式提供的字段
    const data: Record<string, any> = {};
    for (const key of Object.keys(dto) as (keyof PerformanceCycleUpdateDto)[]) {
      if (dto[key] !== undefined) {
        data[key] = dto[key];
      }
    }
    if (data.status) {
      data.status = data.status as CycleStatus;
    }
    // JSON 列清空必须用 Prisma.DbNull，传裸 null 会被 Prisma 判为「未提供」
    if (data.distributionRatios === null) {
      data.distributionRatios = Prisma.DbNull;
    }
    if (Object.keys(data).length === 0) {
      return cycle;
    }
    return this.prisma.performanceCycle.update({ where: { id }, data });
  }

  /**
   * 归一化为 'YYYY-MM-DD'：@db.Date 列由 Prisma 返回 UTC 午夜的 Date，
   * 用 toISOString 取日期部分与时区无关；DTO 直接截取前 10 位。
   */
  private toDateString(value: string | Date | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return value.slice(0, 10);
    return value.toISOString().slice(0, 10);
  }

  async removeCycle(id: number) {
    const cycle = await this.prisma.performanceCycle.findUnique({ where: { id } });
    if (!cycle) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_NOT_FOUND,
        message: '绩效周期不存在',
      });
    }
    // 已激活或已关闭的周期不允许删除
    if (cycle.status !== 'draft') {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_NOT_DELETED,
        message: '仅草稿状态的绩效周期可删除',
      });
    }
    await this.prisma.performanceCycle.delete({ where: { id } });
    return { success: true };
  }

  // ===== 绩效目标 =====

  async createGoal(dto: PerformanceGoalCreateDto) {
    // 校验周期存在
    const cycle = await this.prisma.performanceCycle.findUnique({ where: { id: dto.cycleId } });
    if (!cycle) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_NOT_FOUND,
        message: '绩效周期不存在',
      });
    }
    // 权重合计 ≤ 100：权重是奖金/评级摊分的分母，合计越界会让分摊结果失真
    await this.assertGoalWeightTotal(dto.cycleId, dto.employeeId, dto.weight ?? 0);
    return this.prisma.performanceGoal.create({
      data: {
        cycleId: dto.cycleId,
        employeeId: dto.employeeId,
        title: dto.title,
        description: dto.description,
        weight: dto.weight ?? 0,
        targetValue: dto.targetValue,
        actualValue: dto.actualValue,
        progress: dto.progress ?? 0,
        status: dto.status ?? 'pending',
        dueDate: dto.dueDate,
      },
    });
  }

  // ADR-0010：绩效目标按员工具备部门归属隔离
  //   all    → 全量
  //   部门范围 → 本部门及子部门员工的目标
  //   仅本人  → employeeId = 本人（显式查询他人直接返回空集，不查库）
  async listGoals(userId: number, cycleId?: number, employeeId?: number) {
    const where: any = {};
    if (cycleId !== undefined) where.cycleId = cycleId;
    if (employeeId !== undefined) where.employeeId = employeeId;

    const scope = await this.dataScope.visibleScope(userId);
    if (!scope.all) {
      if (scope.selfEmployeeId !== undefined) {
        if (employeeId !== undefined && employeeId !== scope.selfEmployeeId) {
          return { list: [], total: 0 };
        }
        where.employeeId = scope.selfEmployeeId;
      } else if (scope.ids.length > 0) {
        where.employeeId = { in: await this.scopedEmployeeIds(scope, employeeId) };
      } else {
        return { list: [], total: 0 };
      }
    }

    const list = await this.prisma.performanceGoal.findMany({
      where,
      orderBy: { id: 'asc' },
    });
    return { list, total: list.length };
  }

  async updateGoal(id: number, dto: PerformanceGoalUpdateDto) {
    const goal = await this.prisma.performanceGoal.findUnique({ where: { id } });
    if (!goal) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_GOAL_NOT_FOUND,
        message: '绩效目标不存在',
      });
    }
    // 仅更新显式提供的字段
    const data: Record<string, any> = {};
    for (const key of Object.keys(dto) as (keyof PerformanceGoalUpdateDto)[]) {
      if (dto[key] !== undefined) {
        data[key] = dto[key];
      }
    }
    if (data.weight !== undefined) {
      await this.assertGoalWeightTotal(goal.cycleId, goal.employeeId, data.weight, id);
    }
    if (Object.keys(data).length === 0) {
      return goal;
    }
    return this.prisma.performanceGoal.update({ where: { id }, data });
  }

  /**
   * 目标权重合计校验：同一员工同一周期内的权重之和不得超过 100%。
   * excludeGoalId 用于编辑场景（把自己从旧合计里剔除后再加新权重）。
   */
  private async assertGoalWeightTotal(
    cycleId: number,
    employeeId: number,
    weight: unknown,
    excludeGoalId?: number,
  ): Promise<void> {
    if (!isValidWeight(weight)) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_GOAL_WEIGHT_INVALID,
        message: '绩效目标权重必须是 0~100 的数值',
      });
    }
    const others = await this.prisma.performanceGoal.findMany({
      where: {
        cycleId,
        employeeId,
        ...(excludeGoalId ? { id: { not: excludeGoalId } } : {}),
      },
      select: { weight: true },
    });
    const otherTotal = sumWeights(others);
    if (exceedsWeightTotal(otherTotal, Number(weight))) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_GOAL_WEIGHT_EXCEEDED,
        message: `该员工本周期已有目标权重 ${otherTotal}%，再加 ${Number(weight)}% 将超过 ${GOAL_WEIGHT_TOTAL_LIMIT}%`,
      });
    }
  }

  async removeGoal(id: number) {
    const goal = await this.prisma.performanceGoal.findUnique({ where: { id } });
    if (!goal) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_GOAL_NOT_FOUND,
        message: '绩效目标不存在',
      });
    }
    await this.prisma.performanceGoal.delete({ where: { id } });
    return { success: true };
  }

  // ===== 绩效评估 =====

  async createReview(dto: PerformanceReviewCreateDto) {
    const cycle = await this.prisma.performanceCycle.findUnique({ where: { id: dto.cycleId } });
    if (!cycle) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_CYCLE_NOT_FOUND,
        message: '绩效周期不存在',
      });
    }
    // status 只能取评估状态机的合法值：客户端注入任意字符串会让后续流转校验失效
    if (dto.status !== undefined && !isReviewStatus(dto.status)) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_REVIEW_STATUS_INVALID,
        message: '绩效评估状态非法，仅支持 pending/self_reviewed/manager_reviewed/finalized',
      });
    }
    return this.prisma.performanceReview.create({
      data: {
        cycleId: dto.cycleId,
        employeeId: dto.employeeId,
        reviewerId: dto.reviewerId ?? null,
        status: dto.status ?? 'pending',
      },
    });
  }

  // ADR-0010：绩效评估与目标同构，按被评估员工的部门归属隔离
  async listReviews(userId: number, cycleId?: number, employeeId?: number, page = 1, pageSize = 50) {
    const where: any = {};
    if (cycleId !== undefined) where.cycleId = cycleId;
    if (employeeId !== undefined) where.employeeId = employeeId;

    const scope = await this.dataScope.visibleScope(userId);
    if (!scope.all) {
      if (scope.selfEmployeeId !== undefined) {
        if (employeeId !== undefined && employeeId !== scope.selfEmployeeId) {
          return { list: [], total: 0 };
        }
        where.employeeId = scope.selfEmployeeId;
      } else if (scope.ids.length > 0) {
        where.employeeId = { in: await this.scopedEmployeeIds(scope, employeeId) };
      } else {
        return { list: [], total: 0 };
      }
    }

    const safePage = page > 0 ? page : 1;
    const safePageSize = pageSize > 0 ? Math.min(pageSize, 200) : 50;
    const [list, total] = await Promise.all([
      this.prisma.performanceReview.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
      }),
      this.prisma.performanceReview.count({ where }),
    ]);
    return { list, total: Number(total ?? list.length), page: safePage, pageSize: safePageSize };
  }

  async updateReview(id: number, dto: PerformanceReviewUpdateDto) {
    const review = await this.prisma.performanceReview.findUnique({ where: { id } });
    if (!review) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_REVIEW_NOT_FOUND,
        message: '绩效评估不存在',
      });
    }
    const { comment, ...rest } = dto;
    // 通用 comment 映射到 managerComment
    const data: Record<string, any> = { ...rest };
    if (comment !== undefined) {
      data.managerComment = comment;
    }
    // 仅保留显式提供的字段
    for (const key of Object.keys(data) as string[]) {
      if (data[key] === undefined) {
        delete data[key];
      }
    }
    if (Object.keys(data).length === 0) {
      return review;
    }

    // 评分范围：越界分数会让等级映射与奖金摊分同时失真，写库前就拦住
    for (const key of ['selfScore', 'managerScore', 'finalScore'] as const) {
      if (data[key] !== undefined && !isValidScore(data[key])) {
        throw new BadRequestException({
          code: ERROR_CODES.PERFORMANCE_SCORE_INVALID,
          message: `${key} 必须是 0~100 的数值`,
        });
      }
    }
    // 状态流转：pending → self_reviewed → manager_reviewed → finalized，不可回退
    if (data.status !== undefined && !canTransitionReview(review.status, data.status)) {
      throw new BadRequestException({
        code: ERROR_CODES.PERFORMANCE_REVIEW_STATUS_INVALID,
        message: `评估状态不能从「${review.status}」变更为「${data.status}」`,
      });
    }
    if (data.rating !== undefined && !RATINGS.includes(data.rating)) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '绩效等级仅支持 S/A/B/C/D',
      });
    }

    // 总分自动推导：按周期的 scoreMode 决定口径（engine/score.ts#resolveScore 单一来源）
    //   hybrid（默认/历史）：人工分优先，无人工分回退目标完成度
    //   manual：只认人工分，无分保持 null，不回退目标（避免「没打分却自动出分」）
    //   auto：只认目标完成度，忽略人工填的分
    if (data.finalScore === undefined) {
      const cycle = await this.prisma.performanceCycle.findUnique({
        where: { id: review.cycleId },
        select: { scoreMode: true },
      });
      const mode = cycle?.scoreMode;
      // manual 模式完全不读目标；auto/hybrid 在需要时才查目标完成度
      let goalScore: number | null = null;
      if (mode !== 'manual') {
        const goals = await this.prisma.performanceGoal.findMany({
          where: { cycleId: review.cycleId, employeeId: review.employeeId },
          select: { weight: true, progress: true },
        });
        goalScore = weightedGoalScore(goals);
      }
      const resolved = resolveScore({
        mode,
        selfScore: data.selfScore ?? review.selfScore,
        managerScore: data.managerScore ?? review.managerScore,
        goalScore,
      });
      if (resolved !== null) data.finalScore = resolved;
    }
    // 等级跟随总分推导（显式传 rating 时以人工判定为准）
    if (data.rating === undefined) {
      const rating = mapRating(data.finalScore ?? review.finalScore);
      if (rating) data.rating = rating;
    }
    // 状态自动推进：填了自评分 → self_reviewed，填了主管分 → manager_reviewed
    if (data.status === undefined) {
      const next = nextReviewStatus(review.status, {
        selfScore: data.selfScore ?? review.selfScore,
        managerScore: data.managerScore ?? review.managerScore,
      });
      if (next && next !== review.status) data.status = next;
    }

    return this.prisma.performanceReview.update({ where: { id }, data });
  }

  async removeReview(id: number) {
    const review = await this.prisma.performanceReview.findUnique({ where: { id } });
    if (!review) {
      throw new NotFoundException({
        code: ERROR_CODES.PERFORMANCE_REVIEW_NOT_FOUND,
        message: '绩效评估不存在',
      });
    }
    await this.prisma.performanceReview.delete({ where: { id } });
    return { success: true };
  }

  /**
   * ADR-0010：把「可见部门范围」收敛为员工 id 集合。
   * performance_goals / performance_reviews 只存 employeeId、没有 employee 关系字段，
   * 因此不能写 where.employee = { departmentId: { in: ids } }（非法 Prisma 参数 → 500）。
   * 显式传入的 employeeId 也会与范围求交集，避免越出可见部门。
   */
  private async scopedEmployeeIds(scope: DataScope, employeeId?: number): Promise<number[]> {
    // 显式指定员工时用 count 判定归属，避免为查一个人把整个部门员工 id 全量拉出
    if (employeeId !== undefined) {
      const count = await this.prisma.employee.count({
        where: { id: employeeId, departmentId: { in: scope.ids } },
      });
      return Number(count ?? 0) > 0 ? [employeeId] : [];
    }
    const employees = await this.prisma.employee.findMany({
      where: { departmentId: { in: scope.ids } },
      select: { id: true },
    });
    return employees.map((e) => e.id);
  }
}
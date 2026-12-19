import { BadRequestException } from '@nestjs/common';
import { PerformanceService } from './performance.service';
import { DataScopeService, DataScope } from '../common/data-scope.service';
import { ERROR_CODES } from '../common/error-codes';

// ADR-0010：绩效域数据隔离
//   周期（performance_cycles）无部门维度 → 全局可见；
//   目标/评估按员工具备部门归属 → 按可见部门隔离。
function createMockPrisma() {
  return {
    // 部门范围需先经 employee 表收敛为员工 id 集合
    employee: {
      findMany: jest.fn().mockResolvedValue([{ id: 301 }, { id: 302 }]),
      count: jest.fn().mockImplementation(async (args: any) => (args?.where?.id === 99 ? 0 : 1)),
    },
    performanceCycle: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    performanceGoal: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    performanceReview: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  } as any;
}

describe('PerformanceService 数据隔离', () => {
  let service: PerformanceService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let scope: DataScope;

  beforeEach(() => {
    prisma = createMockPrisma();
    scope = { all: true, ids: [] };
    const dataScope = {
      visibleScope: jest.fn().mockImplementation(async () => scope),
    } as unknown as DataScopeService;
    service = new PerformanceService(prisma, dataScope);
  });

  afterEach(() => jest.clearAllMocks());

  describe('listCycles', () => {
    it('绩效周期为公司级时间周期，无部门维度，不参与数据隔离', async () => {
      scope = { all: false, ids: [], selfEmployeeId: 9 };

      await service.listCycles();

      const whereArg = prisma.performanceCycle.findMany.mock.calls[0][0].where;
      expect(whereArg).toBeUndefined();
    });
  });

  describe('listGoals', () => {
    it('admin/hr（all）不加员工部门限制，cycleId 过滤照常生效', async () => {
      scope = { all: true, ids: [] };

      await service.listGoals(1, 5);

      const whereArg = prisma.performanceGoal.findMany.mock.calls[0][0].where;
      expect(whereArg).toEqual({ cycleId: 5 });
    });

    it('部门管理者只可见本部门及子部门员工的目标', async () => {
      scope = { all: false, ids: [3, 4] };

      await service.listGoals(1, 5);

      const whereArg = prisma.performanceGoal.findMany.mock.calls[0][0].where;
      expect(whereArg.cycleId).toBe(5);
      // performance_goals 无 employee 关系字段，必须用 employeeId 集合表达部门范围
      expect(whereArg.employee).toBeUndefined();
      expect(whereArg.employeeId).toEqual({ in: [301, 302] });
      expect(prisma.employee.findMany).toHaveBeenCalledWith({
        where: { departmentId: { in: [3, 4] } },
        select: { id: true },
      });
    });

    it('部门管理者显式指定范围内员工时，仅返回该员工目标', async () => {
      scope = { all: false, ids: [3] };

      await service.listGoals(1, 5, 302);

      const whereArg = prisma.performanceGoal.findMany.mock.calls[0][0].where;
      expect(whereArg.employeeId).toEqual({ in: [302] });
    });

    it('部门管理者显式指定范围外员工时返回空集（不泄露他部门数据）', async () => {
      scope = { all: false, ids: [3] };

      await service.listGoals(1, 5, 99);

      const whereArg = prisma.performanceGoal.findMany.mock.calls[0][0].where;
      expect(whereArg.employeeId).toEqual({ in: [] });
    });

    it('仅本人档强制只查本人目标', async () => {
      scope = { all: false, ids: [], selfEmployeeId: 77 };

      await service.listGoals(1);

      const whereArg = prisma.performanceGoal.findMany.mock.calls[0][0].where;
      expect(whereArg.employeeId).toBe(77);
      expect(whereArg.employee).toBeUndefined();
    });

    it('仅本人档显式查询他人目标时返回空集，且不查询数据库', async () => {
      scope = { all: false, ids: [], selfEmployeeId: 77 };

      const result = await service.listGoals(1, 5, 99);

      expect(result).toEqual({ list: [], total: 0 });
      expect(prisma.performanceGoal.findMany).not.toHaveBeenCalled();
    });

    it('既无部门范围又未绑定员工时返回空集，且不查询数据库', async () => {
      scope = { all: false, ids: [] };

      const result = await service.listGoals(1);

      expect(result).toEqual({ list: [], total: 0 });
      expect(prisma.performanceGoal.findMany).not.toHaveBeenCalled();
    });
  });

  describe('listReviews', () => {
    it('部门管理者只可见本部门及子部门员工的评估', async () => {
      scope = { all: false, ids: [7] };

      await service.listReviews(1, 2);

      const whereArg = prisma.performanceReview.findMany.mock.calls[0][0].where;
      expect(whereArg.cycleId).toBe(2);
      expect(whereArg.employee).toBeUndefined();
      expect(whereArg.employeeId).toEqual({ in: [301, 302] });
    });

    it('仅本人档强制只查本人评估', async () => {
      scope = { all: false, ids: [], selfEmployeeId: 77 };

      await service.listReviews(1);

      const whereArg = prisma.performanceReview.findMany.mock.calls[0][0].where;
      expect(whereArg.employeeId).toBe(77);
    });

    it('仅本人档显式查询他人评估时返回空集', async () => {
      scope = { all: false, ids: [], selfEmployeeId: 77 };

      const result = await service.listReviews(1, 2, 99);

      expect(result).toEqual({ list: [], total: 0 });
      expect(prisma.performanceReview.findMany).not.toHaveBeenCalled();
    });
  });

  /**
   * updateCycle 的部分更新：只传一半日期时，另一半来自数据库（@db.Date → Date 对象）。
   * 原实现直接做 `endDate < startDate`，Date 与 'YYYY-MM-DD' 字符串比较恒为 false，
   * 导致「结束日期早于开始日期」的非法周期被写入数据库。
   */
  describe('updateCycle 周期日期先后校验', () => {
    const existing = {
      id: 1,
      name: '2026 Q2',
      type: 'quarterly',
      startDate: new Date('2026-05-01T00:00:00.000Z'),
      endDate: new Date('2026-05-31T00:00:00.000Z'),
      status: 'draft',
    };

    beforeEach(() => {
      prisma.performanceCycle.findUnique.mockResolvedValue(existing);
      prisma.performanceCycle.update.mockResolvedValue(existing);
    });

    it('仅修改结束日期且早于库中开始日期时应拒绝', async () => {
      await expect(service.updateCycle(1, { endDate: '2026-04-01' })).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.performanceCycle.update).not.toHaveBeenCalled();
    });

    it('仅修改开始日期且晚于库中结束日期时应拒绝', async () => {
      await expect(service.updateCycle(1, { startDate: '2026-06-01' })).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.performanceCycle.update).not.toHaveBeenCalled();
    });

    it('区间合法时正常更新', async () => {
      await expect(
        service.updateCycle(1, { startDate: '2026-05-01', endDate: '2026-06-30' }),
      ).resolves.toBeDefined();
    });
  });
});

/**
 * 绩效口径（S25）：目标权重合计 ≤ 100、总分自动推导、等级跟随、状态单向流转。
 * 旧实现这些全交给人工手填，同一份评估单可能出现「自评 90 / 主管 95 / 总分 60 / 等级 S」。
 */
describe('PerformanceService — 绩效口径（权重 / 总分 / 状态）', () => {
  let service: PerformanceService;
  let prisma: ReturnType<typeof createMockPrisma>;

  async function catchPayload(fn: () => Promise<unknown>): Promise<any> {
    try {
      await fn();
    } catch (e: any) {
      return e.getResponse?.() ?? e.response ?? e;
    }
    throw new Error('期望抛出异常，但未抛出');
  }

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new PerformanceService(prisma, {
      visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }),
    } as unknown as DataScopeService);
    prisma.performanceCycle.findUnique.mockResolvedValue({ id: 5, status: 'active' });
  });

  afterEach(() => jest.clearAllMocks());

  describe('目标权重合计必须 ≤ 100', () => {
    it('已有目标权重合计 80，再加 30 → 拒绝且不写库', async () => {
      prisma.performanceGoal.findMany.mockResolvedValue([{ weight: 50 }, { weight: 30 }]);

      const payload = await catchPayload(() =>
        service.createGoal({ cycleId: 5, employeeId: 301, title: '营收目标', weight: 30 }),
      );

      expect(payload.code).toBe(ERROR_CODES.PERFORMANCE_GOAL_WEIGHT_EXCEEDED);
      expect(prisma.performanceGoal.create).not.toHaveBeenCalled();
    });

    it('权重合计正好 100 时允许写入', async () => {
      prisma.performanceGoal.findMany.mockResolvedValue([{ weight: 70 }]);
      prisma.performanceGoal.create.mockResolvedValue({ id: 1 });

      await service.createGoal({ cycleId: 5, employeeId: 301, title: '营收目标', weight: 30 });

      expect(prisma.performanceGoal.create).toHaveBeenCalledTimes(1);
    });

    it('权重越界（>100 或负数）直接拒绝', async () => {
      const payload = await catchPayload(() =>
        service.createGoal({ cycleId: 5, employeeId: 301, title: '营收目标', weight: 120 }),
      );

      expect(payload.code).toBe(ERROR_CODES.PERFORMANCE_GOAL_WEIGHT_INVALID);
      expect(prisma.performanceGoal.findMany).not.toHaveBeenCalled();
    });

    it('编辑权重时把自身从旧合计中剔除（否则改小权重也会被判越界）', async () => {
      prisma.performanceGoal.findUnique.mockResolvedValue({
        id: 9,
        cycleId: 5,
        employeeId: 301,
        weight: 60,
      });
      prisma.performanceGoal.findMany.mockResolvedValue([{ weight: 40 }]);
      prisma.performanceGoal.update.mockResolvedValue({ id: 9 });

      await service.updateGoal(9, { weight: 60 });

      const where = prisma.performanceGoal.findMany.mock.calls[0][0].where;
      expect(where).toEqual({ cycleId: 5, employeeId: 301, id: { not: 9 } });
      expect(prisma.performanceGoal.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateReview 总分自动推导', () => {
    const pendingReview = {
      id: 3,
      cycleId: 5,
      employeeId: 301,
      status: 'pending',
      selfScore: null,
      managerScore: null,
      finalScore: null,
      rating: null,
    };

    it('自评 90 + 主管 95 → 总分 94、等级 A，状态自动推进到 manager_reviewed', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue(pendingReview);
      prisma.performanceReview.update.mockResolvedValue({ id: 3 });

      await service.updateReview(3, { selfScore: 90, managerScore: 95 });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(94);
      expect(data.rating).toBe('A');
      expect(data.status).toBe('manager_reviewed');
    });

    it('只填自评分 → 总分取自评、状态推进到 self_reviewed', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue(pendingReview);
      prisma.performanceReview.update.mockResolvedValue({ id: 3 });

      await service.updateReview(3, { selfScore: 88 });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(88);
      expect(data.rating).toBe('A');
      expect(data.status).toBe('self_reviewed');
    });

    it('显式传入的 finalScore 优先，不被自动计算覆盖', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue(pendingReview);
      prisma.performanceReview.update.mockResolvedValue({ id: 3 });

      await service.updateReview(3, { selfScore: 90, managerScore: 95, finalScore: 99 });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(99);
      expect(data.rating).toBe('S');
    });

    it('无任何人工评分时回退到目标加权完成度', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue(pendingReview);
      prisma.performanceGoal.findMany.mockResolvedValue([
        { weight: 40, progress: 100 },
        { weight: 40, progress: 50 },
      ]);
      prisma.performanceReview.update.mockResolvedValue({ id: 3 });

      await service.updateReview(3, { managerComment: '目标完成情况良好' });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(75);
      expect(data.rating).toBe('B');
    });

    it('评分越界（120）被拒绝，且不写库', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue(pendingReview);

      const payload = await catchPayload(() => service.updateReview(3, { selfScore: 120 }));

      expect(payload.code).toBe(ERROR_CODES.PERFORMANCE_SCORE_INVALID);
      expect(prisma.performanceReview.update).not.toHaveBeenCalled();
    });

    it('已定级后回退到 manager_reviewed 被拒绝，且不写库', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue({
        ...pendingReview,
        status: 'finalized',
        finalScore: 94,
      });

      const payload = await catchPayload(() => service.updateReview(3, { status: 'manager_reviewed' }));

      expect(payload.code).toBe(ERROR_CODES.PERFORMANCE_REVIEW_STATUS_INVALID);
      expect(prisma.performanceReview.update).not.toHaveBeenCalled();
    });

    it('非法等级被拒绝', async () => {
      prisma.performanceReview.findUnique.mockResolvedValue(pendingReview);

      const payload = await catchPayload(() => service.updateReview(3, { rating: 'SS' }));

      expect(payload.code).toBe(ERROR_CODES.PARAM_INVALID);
      expect(prisma.performanceReview.update).not.toHaveBeenCalled();
    });
  });

  describe('updateReview 评分模式（周期级 scoreMode）', () => {
    const review = {
      id: 3,
      cycleId: 5,
      employeeId: 301,
      status: 'pending' as const,
      selfScore: null,
      managerScore: null,
      finalScore: null,
      rating: null,
    };

    beforeEach(() => {
      prisma.performanceReview.findUnique.mockResolvedValue(review);
      prisma.performanceGoal.findMany.mockResolvedValue([
        { weight: 40, progress: 100 },
        { weight: 40, progress: 50 },
      ]); // 目标加权 = 75
      prisma.performanceReview.update.mockImplementation(async ({ data }: any) => ({ id: 3, ...data }));
    });

    it('auto 模式：即使填了人工分也按目标进度算（88 人工 → 75 目标）', async () => {
      prisma.performanceCycle.findUnique.mockResolvedValue({ id: 5, scoreMode: 'auto' });

      await service.updateReview(3, { selfScore: 80, managerScore: 90 });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(75);
      expect(data.rating).toBe('B');
    });

    it('manual 模式：无人工分时不回退目标进度，finalScore 不落库', async () => {
      prisma.performanceCycle.findUnique.mockResolvedValue({ id: 5, scoreMode: 'manual' });

      await service.updateReview(3, { managerComment: '待主管评分' });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBeUndefined();
      expect(data.rating).toBeUndefined();
    });

    it('manual 模式：有主管分时按人工分算，且不读取目标', async () => {
      prisma.performanceCycle.findUnique.mockResolvedValue({ id: 5, scoreMode: 'manual' });

      await service.updateReview(3, { managerScore: 95 });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(95);
      expect(prisma.performanceGoal.findMany).not.toHaveBeenCalled();
    });

    it('无 scoreMode 的历史周期按 hybrid：无人工分回退目标（兼容旧数据）', async () => {
      prisma.performanceCycle.findUnique.mockResolvedValue({ id: 5, status: 'active' });

      await service.updateReview(3, { managerComment: '历史周期' });

      const data = prisma.performanceReview.update.mock.calls[0][0].data;
      expect(data.finalScore).toBe(75);
    });
  });

  describe('createReview 状态校验', () => {
    it('非法状态值被拒绝', async () => {
      const payload = await catchPayload(() =>
        service.createReview({ cycleId: 5, employeeId: 301, status: 'done' }),
      );

      expect(payload.code).toBe(ERROR_CODES.PERFORMANCE_REVIEW_STATUS_INVALID);
      expect(prisma.performanceReview.create).not.toHaveBeenCalled();
    });
  });
});
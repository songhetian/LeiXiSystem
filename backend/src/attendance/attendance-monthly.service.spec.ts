import { AttendanceMonthlyService } from './attendance-monthly.service';
import { Prisma } from '@prisma/client';

function createMockPrisma() {
  return {
    attendanceDaily: {
      findMany: jest.fn(),
    },
    attendanceMonthly: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn().mockResolvedValue({ id: 100 }),
      updateMany: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      upsert: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 100 }),
    },
    // 月报新增口径依赖的三张表：加班补偿分桶、请假按类型分桶、节假日日历
    overtimeRecord: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    // 「保留待选」到期自动转调休需要写调休额度与流水（ADR-0043）
    vacationType: { findUnique: jest.fn().mockResolvedValue(null) },
    vacationBalance: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 10, totalDays: 0, usedDays: 0 }),
      update: jest.fn().mockResolvedValue({}),
    },
    vacationBalanceChange: {
      create: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    leaveRecord: { findMany: jest.fn().mockResolvedValue([]) },
    holiday: { findMany: jest.fn().mockResolvedValue([]) },
    // 累计迟到折算旷工读的是 KV 配置（attendance.late_to_absent_count）
    systemSetting: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    overtimeCompensationRule: { findMany: jest.fn().mockResolvedValue([]) },
    department: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceMonthlyLeaveDetail: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(),
    // 扣款规则表：deductions() 读取（S25 起，规则不再只存不用）
    deductionRule: { findMany: jest.fn().mockResolvedValue([]) },
    // 数据范围判定需要查员工归属部门（assertEmployeeVisible），逐日格事件补齐 punchMakeup
    employee: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    punchMakeup: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceFieldWork: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

/** 取本轮月报写入的指标：命中已有 draft 行 → update；首次生成 → createMany */
function writtenMetrics(prisma: ReturnType<typeof createMockPrisma>): any {
  const updateCalls = prisma.attendanceMonthly.update.mock.calls;
  if (updateCalls.length) return updateCalls[0][0].data;
  const createManyCalls = prisma.attendanceMonthly.createMany.mock.calls;
  if (createManyCalls.length) return createManyCalls[0][0].data[0];
  throw new Error('未发生月报写入');
}

/** 让月报按「已存在一条 draft 行」处理：走 update 分支且回查 id=100 */
function mockExistingDraft(prisma: ReturnType<typeof createMockPrisma>, employeeId = 1) {
  prisma.attendanceMonthly.findMany.mockImplementation(async (args: any) => {
    const status = args?.where?.status;
    if (status === 'draft') return [{ id: 100, employeeId, status: 'draft' }];
    return [{ id: 100, employeeId, status: 'draft' }];
  });
}

function createMockDataScope() {
  return { visibleScope: jest.fn() };
}

function createMockEventEmitter() {
  return { emit: jest.fn() };
}

function createMockLockService() {
  return {
    withLock: jest.fn((key, ttl, fn) => fn()),
  };
}

describe('AttendanceMonthlyService', () => {
  describe('list - 部门维度过滤（报表按部门导出）', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
      prisma.attendanceMonthly.findMany.mockResolvedValue([]);
      prisma.attendanceMonthly.count.mockResolvedValue(0);
    });

    it('管理员传入 departmentId 时按部门过滤月报', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });

      await service.list({ departmentId: 5, userId: 9, page: 1, pageSize: 20 });

      const where = prisma.attendanceMonthly.findMany.mock.calls[0][0].where;
      expect(where.employee.departmentId).toBe(5);
    });

    it('部门受限时，月报过滤为其可见部门与查询部门的交集（不越权）', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [1, 2] });

      await service.list({ departmentId: 3, userId: 9, page: 1, pageSize: 20 });

      const where = prisma.attendanceMonthly.findMany.mock.calls[0][0].where;
      expect(where.employee.departmentId).toEqual({ in: [1, 2] });
      expect(where.AND[0].employee.departmentId).toBe(3);
    });

    it('未传 departmentId 时不追加部门过滤', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });

      await service.list({ userId: 9, page: 1, pageSize: 20 });

      const where = prisma.attendanceMonthly.findMany.mock.calls[0][0].where;
      expect(where.employee).toBeUndefined();
    });
  });

  // 业务日（workDate）以 UTC 午夜存储，月度区间必须用 Date.UTC 构造。
  // `new Date(year, monthNum - 1, 1)` 按宿主机本地时区构造：GMT+8 开发机上区间
  // 整体前移 8 小时，`lte 当月最后一天 00:00` 会把最后一天（UTC 午夜）排除掉，
  // 月报少算一天；UTC 容器下则"碰巧"正确，故该用例在 UTC 环境下失效、在 GMT+8 有效。
  describe('generate - 月度区间口径', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.attendanceMonthly.findFirst.mockResolvedValue(null);
      prisma.attendanceDaily.findMany.mockResolvedValue([]);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
    });

    it('按月查询日报使用 UTC 月区间，不因宿主机时区漏掉当月最后一天', async () => {
      await service.generate({ month: '2026-09', userId: 9 });

      const where = prisma.attendanceDaily.findMany.mock.calls[0][0].where;
      expect(where.workDate.gte.toISOString()).toBe('2026-09-01T00:00:00.000Z');
      expect(where.workDate.lt.toISOString()).toBe('2026-10-01T00:00:00.000Z');
      // 当月最后一天（UTC 午夜）必须落在左闭右开区间内
      const lastDay = new Date('2026-09-30T00:00:00.000Z').getTime();
      expect(lastDay).toBeGreaterThanOrEqual(where.workDate.gte.getTime());
      expect(lastDay).toBeLessThan(where.workDate.lt.getTime());
    });

    // 引擎 buildMonthly 已算出 totalLateMinutes / totalEarlyMinutes，
    // 但 upsert 的 create/update 都没有写入这两个字段，导致月报「迟到总分钟」「早退总分钟」
    // 永远取 Prisma 默认值 0，迟到/早退统计口径失真。
    it('generate 必须把日报迟到/早退分钟数汇总写入月报，不得恒为默认 0', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        {
          employeeId: 1,
          workDate: new Date('2026-09-02T00:00:00.000Z'),
          status: 'late',
          lateMinutes: 12,
          earlyMinutes: 0,
          overtimeMinutes: 0,
        },
        {
          employeeId: 1,
          workDate: new Date('2026-09-03T00:00:00.000Z'),
          status: 'early',
          lateMinutes: 0,
          earlyMinutes: 8,
          overtimeMinutes: 0,
        },
      ] as any);
      mockExistingDraft(prisma);

      await service.generate({ month: '2026-09', userId: 9 });

      const data = writtenMetrics(prisma);
      expect(data.totalLateMinutes).toBe(12);
      expect(data.totalEarlyMinutes).toBe(8);
    });
  });

  // 日报里的请假是「天」（AttendanceDaily.leaveDays Decimal），月报列是「分钟」
  // （AttendanceMonthly.leaveMinutes Int），聚合时必须折算（口径：8 小时 = 1 天 = 480 分钟）。
  // 此前组装 DailyRecord 时硬编码 leaveMinutes: 0，导致：
  //   1) 月报「请假时长(小时)」永远显示 0.0h（用户可见）；
  //   2) 算薪 noLeave = (leaveMinutes === 0) 恒为 true，有请假的员工照样拿全勤奖（多发钱）。
  describe('generate - 请假时长折算（8 小时 = 1 天）', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.attendanceMonthly.findFirst.mockResolvedValue(null);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
    });

    it('日报 leaveDays 需折算为月报 leaveMinutes，不得恒为 0', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        {
          employeeId: 1,
          workDate: new Date('2026-09-02T00:00:00.000Z'),
          status: 'leave',
          lateMinutes: 0,
          earlyMinutes: 0,
          overtimeMinutes: 0,
          leaveDays: new Prisma.Decimal(1),
        },
        {
          employeeId: 1,
          workDate: new Date('2026-09-03T00:00:00.000Z'),
          status: 'normal',
          lateMinutes: 0,
          earlyMinutes: 0,
          overtimeMinutes: 0,
          leaveDays: new Prisma.Decimal(0.5),
        },
      ] as any);
      mockExistingDraft(prisma);

      await service.generate({ month: '2026-09', userId: 9 });

      // 1 天 + 0.5 天 = 1.5 天 = 720 分钟
      const data = writtenMetrics(prisma);
      expect(data.leaveMinutes).toBe(720);
    });

    it('无请假日报折算后 leaveMinutes 仍为 0', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        {
          employeeId: 1,
          workDate: new Date('2026-09-02T00:00:00.000Z'),
          status: 'normal',
          lateMinutes: 0,
          earlyMinutes: 0,
          overtimeMinutes: 0,
          leaveDays: new Prisma.Decimal(0),
        },
      ] as any);
      mockExistingDraft(prisma);

      await service.generate({ month: '2026-09', userId: 9 });

      expect(writtenMetrics(prisma).leaveMinutes).toBe(0);
    });
  });

  // ADR-0041：月报加班小时单一来源 = 已批加班申请（按申请日期日类型分桶），
  // 日报上的 overtime*Minutes 即便有历史值也不再参与汇总。
  describe('generate - 月报加班以已批加班申请为准（ADR-0041）', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.attendanceMonthly.findFirst.mockResolvedValue(null);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
    });

    it('加班小时来自已批申请并按日类型分桶，忽略日报上的历史加班分钟', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        {
          employeeId: 1,
          workDate: new Date('2026-09-02T00:00:00.000Z'),
          status: 'normal',
          lateMinutes: 0,
          earlyMinutes: 0,
          // 历史日报上的加班分钟（旧口径遗留）不得再进入月报
          overtimeWeekdayMinutes: 999,
          overtimeWeekendMinutes: 0,
          overtimeHolidayMinutes: 0,
          leaveDays: new Prisma.Decimal(0),
          unpaidLeaveDays: new Prisma.Decimal(0),
        },
      ] as any);
      prisma.overtimeRecord.findMany.mockResolvedValue([
        {
          employeeId: 1,
          overtimeDate: new Date('2026-09-02T00:00:00.000Z'), // 周三 → 平日
          hours: new Prisma.Decimal(2),
          compensation: 'comp_time',
        },
        {
          employeeId: 1,
          overtimeDate: new Date('2026-09-05T00:00:00.000Z'), // 周六 → 休息日
          hours: new Prisma.Decimal(3),
          compensation: 'overtime_pay',
        },
      ] as any);
      mockExistingDraft(prisma);

      await service.generate({ month: '2026-09', userId: 9 });

      const data = writtenMetrics(prisma);
      expect(data.overtimeHours).toBe(5);
      expect(data.overtimeWeekdayHours).toBe(2);
      expect(data.overtimeWeekendHours).toBe(3);
      expect(data.overtimeHolidayHours).toBe(0);
      expect(data.compTimeWeekdayHours).toBe(2);
      expect(data.overtimePayWeekendHours).toBe(3);
      // 申请查询必须限定已批 + 当月
      expect(prisma.overtimeRecord.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'approved',
            overtimeDate: expect.objectContaining({ gte: expect.any(Date), lt: expect.any(Date) }),
          }),
        }),
      );
    });

    it('无法定节假日登记时按周末/平日兜底，申请归入对应日类型桶', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        {
          employeeId: 1,
          workDate: new Date('2026-10-01T00:00:00.000Z'),
          status: 'holiday',
          lateMinutes: 0,
          earlyMinutes: 0,
          leaveDays: new Prisma.Decimal(0),
          unpaidLeaveDays: new Prisma.Decimal(0),
        },
      ] as any);
      prisma.holiday.findMany.mockResolvedValue([
        { date: new Date('2026-10-01T00:00:00.000Z'), dayType: 'holiday' },
      ]);
      prisma.overtimeRecord.findMany.mockResolvedValue([
        {
          employeeId: 1,
          overtimeDate: new Date('2026-10-01T00:00:00.000Z'),
          hours: new Prisma.Decimal(4),
          compensation: 'comp_time',
        },
      ] as any);
      mockExistingDraft(prisma);

      await service.generate({ month: '2026-10', userId: 9 });

      const data = writtenMetrics(prisma);
      expect(data.overtimeHolidayHours).toBe(4);
      expect(data.overtimeHours).toBe(4);
      expect(data.compTimeHolidayHours).toBe(4);
    });

    it('保留待选到期（月报生成时）自动转调休：写调休额度并按转调休分桶', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        {
          employeeId: 1,
          workDate: new Date('2026-09-02T00:00:00.000Z'),
          status: 'normal',
          lateMinutes: 0,
          earlyMinutes: 0,
          leaveDays: new Prisma.Decimal(0),
          unpaidLeaveDays: new Prisma.Decimal(0),
        },
      ] as any);
      prisma.overtimeRecord.findMany.mockResolvedValue([
        {
          id: 7,
          employeeId: 1,
          overtimeDate: new Date('2026-09-02T00:00:00.000Z'),
          hours: new Prisma.Decimal(8),
          compensation: 'pending',
        },
      ] as any);
      prisma.systemSetting.findUnique.mockResolvedValue(null); // 默认动作 comp_time
      prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      mockExistingDraft(prisma);

      await service.generate({ month: '2026-09', userId: 9 });

      // 保留单被结算为转调休，写额度与流水
      expect(prisma.overtimeRecord.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 7, compensation: 'pending', isCompensated: false },
          data: expect.objectContaining({ compensation: 'comp_time', isCompensated: true }),
        }),
      );
      expect(prisma.vacationBalanceChange.createMany).toHaveBeenCalled();
      const data = writtenMetrics(prisma);
      expect(data.overtimeHours).toBe(8);
      expect(data.compTimeWeekdayHours).toBe(8);
      expect(data.overtimePayWeekdayHours).toBe(0);
    });
  });

  // 缺陷 P1-5：gen 用 upsert 且 update 分支无条件写 status: 'draft'，
  // 已确认的月报会被「重新生成」回写（人数/总额被无声改动），甚至被重置回 draft。
  describe('generate - 已确认月报不可回写（CAS）', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let lockKeys: string[];

    const daily = (overrides: Record<string, unknown> = {}) => ({
      employeeId: 1,
      workDate: new Date('2026-09-02T00:00:00.000Z'),
      status: 'normal',
      lateMinutes: 0,
      earlyMinutes: 0,
      overtimeWeekdayMinutes: 0,
      overtimeWeekendMinutes: 0,
      overtimeHolidayMinutes: 0,
      leaveDays: new Prisma.Decimal(0),
      unpaidLeaveDays: new Prisma.Decimal(0),
      ...overrides,
    });

    beforeEach(() => {
      prisma = createMockPrisma();
      lockKeys = [];
      const lockService = {
        withLock: jest.fn((key: string, _ttl: number, fn: any) => {
          lockKeys.push(key);
          return fn();
        }),
      };
      const dataScope = { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) };
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        lockService as any,
      );
      (service as any).prisma = prisma;
      prisma.attendanceMonthly.findFirst.mockResolvedValue(null);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
    });

    it('行已确认（存在 confirmed 行）→ 跳过，不回写也不新建', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
      prisma.attendanceMonthly.findMany.mockResolvedValue([
        { id: 100, employeeId: 1, status: 'confirmed' },
      ]);

      const res = await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });

      expect(res.count).toBe(0);
      // 已确认行不得被 update，也不得再 createMany
      expect(prisma.attendanceMonthly.update).not.toHaveBeenCalled();
      expect(prisma.attendanceMonthly.createMany).not.toHaveBeenCalled();
    });

    it('行仍为 draft → 按 id 更新且不新建', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
      prisma.attendanceMonthly.findMany.mockResolvedValue([
        { id: 100, employeeId: 1, status: 'draft' },
      ]);

      const res = await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });

      expect(res.count).toBe(1);
      expect(prisma.attendanceMonthly.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 100 } }),
      );
      expect(prisma.attendanceMonthly.createMany).not.toHaveBeenCalled();
    });

    it('首次生成（行不存在）→ 一条 createMany 批量新建', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
      prisma.attendanceMonthly.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 100, employeeId: 1 }]);

      const res = await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });

      expect(res.count).toBe(1);
      expect(prisma.attendanceMonthly.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            expect.objectContaining({
              employeeId: 1,
              month: '2026-09',
              status: 'draft',
            }),
          ],
        }),
      );
    });

    it('多月员工一次生成：批量 createMany 而非逐员工 create', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([
        daily({ employeeId: 1 }),
        daily({ employeeId: 2 }),
      ] as any);
      prisma.attendanceMonthly.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: 100, employeeId: 1 },
          { id: 101, employeeId: 2 },
        ]);

      const res = await service.generate({ month: '2026-09', userId: 9 });

      expect(res.count).toBe(2);
      expect(prisma.attendanceMonthly.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.attendanceMonthly.createMany.mock.calls[0][0].data).toHaveLength(2);
      expect(prisma.attendanceMonthly.create).not.toHaveBeenCalled();
    });

    it('generate / confirm / unconfirm 共用同一互斥键（员工+月）', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([] as any);
      prisma.attendanceMonthly.findUnique.mockResolvedValue({
        id: 7,
        employeeId: 1,
        month: '2026-09',
        status: 'draft',
      } as any);
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 1 } as any);
      prisma.attendanceMonthly.findMany.mockResolvedValue([] as any);

      await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });
      await service.confirm(7, 9);
      await service.unconfirm(7, 9);

      expect(lockKeys).toEqual([
        'attendance:monthly:1:2026-09',
        'attendance:monthly:1:2026-09',
        'attendance:monthly:1:2026-09',
      ]);
    });
  });

  // 数据范围兜底：账号既无全量权限、又无部门范围、又未绑定员工时，  // 不得静默放行为任意员工的月报确认/取消确认（横向越权）。
  describe('confirm / unconfirm - 无任何数据范围时拒绝', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
      prisma.attendanceMonthly.findUnique.mockResolvedValue({
        id: 7,
        employeeId: 99,
        month: '2026-09',
        status: 'draft',
      });
    });

    it('confirm：无任何可见范围时抛 403，且不写库', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [] });

      await expect(service.confirm(7, 9)).rejects.toMatchObject({ status: 403 });

      expect(prisma.attendanceMonthly.updateMany).not.toHaveBeenCalled();
    });

    it('unconfirm：无任何可见范围时抛 403，且不写库', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [] });

      await expect(service.unconfirm(7, 9)).rejects.toMatchObject({ status: 403 });

      expect(prisma.attendanceMonthly.updateMany).not.toHaveBeenCalled();
    });

    it('confirm：本人月报（selfEmployeeId 命中）仍可确认', async () => {
      dataScope.visibleScope.mockResolvedValue({
        all: false,
        ids: [],
        selfEmployeeId: 99,
      });
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 1 });
      prisma.attendanceMonthly.findMany.mockResolvedValue([]);

      await service.confirm(7, 9);

      expect(prisma.attendanceMonthly.updateMany).toHaveBeenCalled();
    });
  });

  describe('deductions（扣款规则真正产出金额）', () => {
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: ReturnType<typeof createMockDataScope>;
    let service: AttendanceMonthlyService;

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
    });

    it('按次数固定扣款：迟到 3 次 × 20 元 = 60 元', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.attendanceMonthly.findMany.mockResolvedValue([
        {
          employeeId: 1,
          month: '2026-08',
          lateCount: 3,
          earlyCount: 0,
          absentDays: 0,
          unpaidLeaveMinutes: 0,
          employee: { id: 1, employeeNo: 'EMP0001', name: '张三', salary: 21750, department: { id: 2, name: '客服部' } },
        },
      ]);
      prisma.deductionRule.findMany.mockResolvedValue([
        { id: 1, name: '迟到固定扣款', type: 'late', method: 'amount', amount: 20, percentage: null, multiplier: null, enabled: true },
      ]);

      const data = await service.deductions({ month: '2026-08', userId: 9 });

      expect(data.list).toHaveLength(1);
      expect(data.list[0].deductionAmount).toBe(60);
      expect(data.list[0].hits[0].ruleName).toBe('迟到固定扣款');
      expect(data.totalAmount).toBe(60);
    });

    it('无薪假分钟折算为天：480 分钟 = 1 天 × 100 元', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.attendanceMonthly.findMany.mockResolvedValue([
        {
          employeeId: 2,
          month: '2026-08',
          lateCount: 0,
          earlyCount: 0,
          absentDays: 0,
          unpaidLeaveMinutes: 960,
          employee: { id: 2, employeeNo: 'EMP0002', name: '李四', salary: 10000, department: { id: 2, name: '客服部' } },
        },
      ]);
      prisma.deductionRule.findMany.mockResolvedValue([
        { id: 2, name: '无薪假扣款', type: 'leave', method: 'amount', amount: 100, percentage: null, multiplier: null, enabled: true },
      ]);

      const data = await service.deductions({ month: '2026-08', userId: 9 });

      expect(data.list[0].deductionAmount).toBe(200);
    });

    it('无规则 / 无异常 → 金额为 0，不产生明细', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.attendanceMonthly.findMany.mockResolvedValue([
        {
          employeeId: 3,
          month: '2026-08',
          lateCount: 0,
          earlyCount: 0,
          absentDays: 0,
          unpaidLeaveMinutes: 0,
          employee: { id: 3, employeeNo: 'EMP0003', name: '王五', salary: 10000, department: null },
        },
      ]);
      prisma.deductionRule.findMany.mockResolvedValue([]);

      const data = await service.deductions({ month: '2026-08', userId: 9 });

      expect(data.list[0].deductionAmount).toBe(0);
      expect(data.list[0].hits).toEqual([]);
      expect(data.totalAmount).toBe(0);
    });
  });

  // 调休余额 = Σ已批「转调休」加班 − Σ已批调休请假。不建余额表：
  // 两边都已有唯一真相（OvertimeRecord / LeaveRecord），推导值不可能与明细脱节。
  describe('compTimeBalance - 调休余额推导', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
    });

    it('结余 = 已批转调休加班小时 − 已批调休请假小时', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.overtimeRecord.findMany.mockResolvedValue([
        { hours: new Prisma.Decimal(2), overtimeDate: new Date('2026-11-09T00:00:00.000Z') },
        { hours: new Prisma.Decimal(6), overtimeDate: new Date('2026-11-15T00:00:00.000Z') },
      ]);
      prisma.leaveRecord.findMany.mockResolvedValue([
        {
          days: new Prisma.Decimal(1),
          startDate: new Date('2026-11-19T00:00:00.000Z'),
          vacationType: { name: '调休' },
        },
      ]);

      const data = await service.compTimeBalance({ employeeId: 3, userId: 9 });

      expect(data.accruedHours).toBe(8);
      expect(data.usedHours).toBe(8);
      expect(data.balanceHours).toBe(0);
      expect(data.overtimeRecords).toHaveLength(2);
    });

    it('用超的调休照实返回负余额（不静默截断为 0）', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.overtimeRecord.findMany.mockResolvedValue([]);
      prisma.leaveRecord.findMany.mockResolvedValue([
        {
          days: new Prisma.Decimal(2),
          startDate: new Date('2026-11-19T00:00:00.000Z'),
          vacationType: { name: '调休' },
        },
      ]);

      const data = await service.compTimeBalance({ employeeId: 3, userId: 9 });

      expect(data.balanceHours).toBe(-16);
    });

    it('仅统计已批「转调休」加班：转加班费的那部分不能变成调休额度', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      prisma.overtimeRecord.findMany.mockResolvedValue([]);

      await service.compTimeBalance({ employeeId: 3, userId: 9 });

      expect(prisma.overtimeRecord.findMany.mock.calls[0][0].where).toMatchObject({
        employeeId: 3,
        status: 'approved',
        compensation: 'comp_time',
      });
      expect(prisma.leaveRecord.findMany.mock.calls[0][0].where).toMatchObject({
        employeeId: 3,
        status: 'approved',
        vacationType: { countsAsCompTime: true },
      });
    });

    it('自助用户查他人调休余额 → 403（不越权）', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [], selfEmployeeId: 7 });

      await expect(service.compTimeBalance({ employeeId: 3, userId: 9 })).rejects.toMatchObject({
        response: { code: 5003 },
      });
    });

    it('部门范围用户查可见部门外的员工调休余额 → 403（fail-closed）', async () => {
      // 部门经理可见 [10,11]；员工 3 挂在 99 部门 —— assertEmployeeVisible 必须查库核对归属，
      // 只判「ids 非空」会让部门经理看到全公司任何人的调休余额
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [10, 11] });
      prisma.employee.findUnique.mockResolvedValue({ departmentId: 99 });

      await expect(service.compTimeBalance({ employeeId: 3, userId: 9 })).rejects.toMatchObject({
        response: { code: 5003 },
      });
      expect(prisma.overtimeRecord.findMany).not.toHaveBeenCalled();
    });

    it('部门范围用户查可见部门内的员工 → 正常返回余额', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [10, 11] });
      prisma.employee.findUnique.mockResolvedValue({ departmentId: 10 });

      const data = await service.compTimeBalance({ employeeId: 3, userId: 9 });

      expect(data.balanceHours).toBe(0);
    });
  });

  describe('dailyGrid - 逐日格视图的数据范围', () => {
    let service: AttendanceMonthlyService;
    let prisma: ReturnType<typeof createMockPrisma>;
    let dataScope: { visibleScope: jest.Mock };

    beforeEach(() => {
      prisma = createMockPrisma();
      dataScope = createMockDataScope();
      service = new AttendanceMonthlyService(
        prisma as any,
        dataScope as any,
        createMockEventEmitter() as any,
        createMockLockService() as any,
      );
      prisma.attendanceDaily.findMany.mockResolvedValue([]);
    });

    it('自助用户传入他人 employeeId → 403，参数不能覆盖 selfEmployeeId', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [], selfEmployeeId: 7 });

      await expect(
        service.dailyGrid({ month: '2026-12', employeeId: 3, userId: 9 }),
      ).rejects.toMatchObject({ response: { code: 5003 } });
    });

    it('自助用户不传 employeeId → 只查自己的日报', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [], selfEmployeeId: 7 });

      await service.dailyGrid({ month: '2026-12', userId: 9 });

      expect(prisma.attendanceDaily.findMany.mock.calls[0][0].where.employeeId).toBe(7);
    });

    it('部门范围用户传可见部门内的 employeeId → 按该员工过滤', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [10] });
      prisma.employee.findUnique.mockResolvedValue({ departmentId: 10 });

      await service.dailyGrid({ month: '2026-12', employeeId: 3, userId: 9 });

      const where = prisma.attendanceDaily.findMany.mock.calls[0][0].where;
      expect(where.employeeId).toBe(3);
      expect(where.employee).toMatchObject({ departmentId: { in: [10] } });
    });
  });
});

describe('AttendanceMonthlyService - 批量写入边界与事务失败', () => {
  let service: AttendanceMonthlyService;
  let prisma: ReturnType<typeof createMockPrisma>;

  const daily = (overrides: Record<string, unknown> = {}) => ({
    employeeId: 1,
    workDate: new Date('2026-09-02T00:00:00.000Z'),
    status: 'normal',
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeWeekdayMinutes: 0,
    overtimeWeekendMinutes: 0,
    overtimeHolidayMinutes: 0,
    leaveDays: new Prisma.Decimal(0),
    unpaidLeaveDays: new Prisma.Decimal(0),
    ...overrides,
  });

  beforeEach(() => {
    prisma = createMockPrisma();
    const dataScope = { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) };
    service = new AttendanceMonthlyService(
      prisma as any,
      dataScope as any,
      createMockEventEmitter() as any,
      createMockLockService() as any,
    );
    prisma.attendanceMonthly.findFirst.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
  });

  afterEach(() => jest.clearAllMocks());

  it('空数据（无日报）时返回 count 0，事务内不查询也不写入', async () => {
    prisma.attendanceDaily.findMany.mockResolvedValue([]);

    const result = await service.generate({ month: '2026-09', userId: 9 });

    expect(result).toEqual({ count: 0 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.attendanceMonthly.findMany).not.toHaveBeenCalled();
    expect(prisma.attendanceMonthly.update).not.toHaveBeenCalled();
    expect(prisma.attendanceMonthly.createMany).not.toHaveBeenCalled();
    expect(prisma.attendanceMonthlyLeaveDetail.createMany).not.toHaveBeenCalled();
  });

  it('大批量（120 名员工）一次 createMany 写入，不逐员工 create', async () => {
    const dailies = Array.from({ length: 120 }, (_, i) => daily({ employeeId: i + 1 }));
    prisma.attendanceDaily.findMany.mockResolvedValue(dailies as any);
    prisma.attendanceMonthly.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(
        Array.from({ length: 120 }, (_, i) => ({ id: 100 + i, employeeId: i + 1 })),
      );
    prisma.attendanceMonthly.createMany.mockResolvedValue({ count: 120 });

    const result = await service.generate({ month: '2026-09', userId: 9 });

    expect(result).toEqual({ count: 120 });
    expect(prisma.attendanceMonthly.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.attendanceMonthly.createMany.mock.calls[0][0].data).toHaveLength(120);
    expect(prisma.attendanceMonthly.create).not.toHaveBeenCalled();
  });

  it('混合状态：confirmed 跳过、draft 更新、缺失新建，返回可写行数', async () => {
    prisma.attendanceDaily.findMany.mockResolvedValue([
      daily({ employeeId: 1 }),
      daily({ employeeId: 2 }),
      daily({ employeeId: 3 }),
    ] as any);
    prisma.attendanceMonthly.findMany
      .mockResolvedValueOnce([
        { id: 1, employeeId: 1, status: 'confirmed' },
        { id: 2, employeeId: 2, status: 'draft' },
      ])
      .mockResolvedValueOnce([
        { id: 2, employeeId: 2 },
        { id: 3, employeeId: 3 },
      ]);
    prisma.attendanceMonthly.createMany.mockResolvedValue({ count: 1 });

    const result = await service.generate({ month: '2026-09', userId: 9 });

    expect(result).toEqual({ count: 2 });
    expect(prisma.attendanceMonthly.update).toHaveBeenCalledTimes(1);
    expect(prisma.attendanceMonthly.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 2 } }),
    );
    expect(prisma.attendanceMonthly.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.attendanceMonthly.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ employeeId: 3, month: '2026-09', status: 'draft' }),
    ]);
    // 请假明细只针对可写行（draft + 新建）清理，已确认行不触碰
    expect(prisma.attendanceMonthlyLeaveDetail.deleteMany).toHaveBeenCalledWith({
      where: { month: '2026-09', employeeId: { in: [2, 3] } },
    });
  });

  it('事务失败时异常向上抛出，不吞错也不返回部分成功', async () => {
    prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
    prisma.$transaction.mockRejectedValue(new Error('tx timeout'));

    await expect(service.generate({ month: '2026-09', userId: 9 })).rejects.toThrow('tx timeout');
    expect(prisma.attendanceMonthly.createMany).not.toHaveBeenCalled();
    expect(prisma.attendanceMonthly.update).not.toHaveBeenCalled();
  });

  it('批量生成无法逐员工持锁时使用月份级互斥键', async () => {
    const lockKeys: string[] = [];
    const lockService = {
      withLock: jest.fn((key: string, _ttl: number, fn: any) => {
        lockKeys.push(key);
        return fn();
      }),
    };
    prisma.attendanceDaily.findMany.mockResolvedValue([]);
    service = new AttendanceMonthlyService(
      prisma as any,
      { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) } as any,
      createMockEventEmitter() as any,
      lockService as any,
    );

    await service.generate({ month: '2026-09', userId: 9 });

    expect(lockKeys).toEqual(['attendance:monthly:bulk:2026-09']);
  });
});

describe('AttendanceMonthlyService - 外出/出差时长与逐日格文本', () => {
  let service: AttendanceMonthlyService;
  let prisma: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    prisma = createMockPrisma();
    const dataScope = {
      visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }),
    };
    service = new AttendanceMonthlyService(
      prisma as any,
      dataScope as any,
      createMockEventEmitter() as any,
      createMockLockService() as any,
    );
    prisma.attendanceMonthly.findFirst.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
  });

  it('generate 汇总日报 outingMinutes/tripMinutes → 月报 outingHours/tripHours（小时，两位小数）', async () => {
    prisma.attendanceDaily.findMany.mockResolvedValue([
      {
        employeeId: 1,
        workDate: new Date('2026-09-02T00:00:00.000Z'),
        status: 'normal',
        lateMinutes: 0,
        earlyMinutes: 0,
        overtimeMinutes: 0,
        outingMinutes: 540,
        tripMinutes: 0,
      },
      {
        employeeId: 1,
        workDate: new Date('2026-09-03T00:00:00.000Z'),
        status: 'normal',
        lateMinutes: 0,
        earlyMinutes: 0,
        overtimeMinutes: 0,
        outingMinutes: 300,
        tripMinutes: 0,
      },
      {
        employeeId: 1,
        workDate: new Date('2026-09-04T00:00:00.000Z'),
        status: 'normal',
        lateMinutes: 0,
        earlyMinutes: 0,
        overtimeMinutes: 0,
        outingMinutes: 0,
        tripMinutes: 540,
      },
    ] as any);
    mockExistingDraft(prisma);

    await service.generate({ month: '2026-09', userId: 9 });

    const data = writtenMetrics(prisma);
    expect(Number(data.outingHours)).toBe(14);
    expect(Number(data.tripHours)).toBe(9);
  });

  it('dailyGrid 在对应日期单元格 text/events 加入外出/出差审批文本', async () => {
    prisma.attendanceDaily.findMany.mockResolvedValue([
      {
        employeeId: 1,
        workDate: new Date('2026-12-07T00:00:00.000Z'),
        status: 'normal',
        lateMinutes: 0,
        earlyMinutes: 0,
        workMinutes: 540,
        missingIn: false,
        missingOut: false,
        lateLevel: null,
        employee: { id: 1, employeeNo: 'E001', name: '张三', department: null },
      },
    ] as any);
    prisma.attendanceFieldWork.findMany.mockResolvedValue([
      {
        employeeId: 1,
        type: 'trip',
        startTime: new Date('2026-12-06T08:00:00.000Z'), // 北京 12-06 16:00
        endTime: new Date('2026-12-07T16:00:00.000Z'), // 北京 12-08 00:00
        days: new Prisma.Decimal(2),
      },
    ]);

    const result = await service.dailyGrid({ month: '2026-12', userId: 9 });

    const row = result.rows.find((r) => r.employeeId === 1)!;
    const day06 = row.days.find((d) => d.date === '2026-12-06')!;
    expect(day06.text).toContain('出差12-06 16:00到12-08 00:00 2天');
    expect(day06.events).toContain('出差12-06 16:00到12-08 00:00 2天');
    const day07 = row.days.find((d) => d.date === '2026-12-07')!;
    expect(day07.text).toContain('出差12-06 16:00到12-08 00:00 2天');
    // 12-08 00:00 结束不计入 12-08
    const day08 = row.days.find((d) => d.date === '2026-12-08')!;
    expect(day08.text).not.toContain('出差12-06 16:00到12-08 00:00 2天');
  });
});
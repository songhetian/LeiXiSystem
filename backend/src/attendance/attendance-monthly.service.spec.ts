import { AttendanceMonthlyService } from './attendance-monthly.service';
import { Prisma } from '@prisma/client';

function createMockPrisma() {
  return {
    attendanceDaily: {
      findMany: jest.fn(),
    },
    attendanceMonthly: {
      findMany: jest.fn(),
      count: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn().mockResolvedValue({ id: 100 }),
      updateMany: jest.fn(),
      upsert: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 100 }),
    },
    // 月报新增口径依赖的三张表：加班补偿分桶、请假按类型分桶、节假日日历
    overtimeRecord: { findMany: jest.fn().mockResolvedValue([]) },
    leaveRecord: { findMany: jest.fn().mockResolvedValue([]) },
    holiday: { findMany: jest.fn().mockResolvedValue([]) },
    // 累计迟到折算旷工读的是 KV 配置（attendance.late_to_absent_count）
    systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    attendanceMonthlyLeaveDetail: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(),
    // 扣款规则表：deductions() 读取（S25 起，规则不再只存不用）
    deductionRule: { findMany: jest.fn().mockResolvedValue([]) },
    // 数据范围判定需要查员工归属部门（assertEmployeeVisible），逐日格事件补齐 punchMakeup
    employee: { findUnique: jest.fn().mockResolvedValue(null) },
    punchMakeup: { findMany: jest.fn().mockResolvedValue([]) },
  };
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
      // CAS 写：存在 draft 行 → updateMany 返回 count>0，走更新分支
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 1 } as any);

      await service.generate({ month: '2026-09', userId: 9 });

      const data = prisma.attendanceMonthly.updateMany.mock.calls[0][0].data;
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
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 1 } as any);

      await service.generate({ month: '2026-09', userId: 9 });

      // 1 天 + 0.5 天 = 1.5 天 = 720 分钟
      const data = prisma.attendanceMonthly.updateMany.mock.calls[0][0].data;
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
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 1 } as any);

      await service.generate({ month: '2026-09', userId: 9 });

      expect(prisma.attendanceMonthly.updateMany.mock.calls[0][0].data.leaveMinutes).toBe(0);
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

    it('行已确认（updateMany 命中 0 行且 create 撞唯一键）→ 跳过，不再回写', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 0 } as any);
      prisma.attendanceMonthly.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      const res = await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });

      expect(res.count).toBe(0);
      // 关键：更新条件必须钉死 draft，否则已确认行会被改写
      expect(prisma.attendanceMonthly.updateMany.mock.calls[0][0].where).toEqual({
        employeeId: 1,
        month: '2026-09',
        status: 'draft',
      });
    });

    it('行仍为 draft（updateMany 命中 1 行）→ 正常更新且不新建', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 1 } as any);

      const res = await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });

      expect(res.count).toBe(1);
      expect(prisma.attendanceMonthly.create).not.toHaveBeenCalled();
    });

    it('首次生成（draft 行不存在）→ 新建行', async () => {
      prisma.attendanceDaily.findMany.mockResolvedValue([daily()] as any);
      prisma.attendanceMonthly.updateMany.mockResolvedValue({ count: 0 } as any);
      prisma.attendanceMonthly.create.mockResolvedValue({} as any);

      const res = await service.generate({ employeeId: 1, month: '2026-09', userId: 9 });

      expect(res.count).toBe(1);
      expect(prisma.attendanceMonthly.create.mock.calls[0][0].data).toMatchObject({
        employeeId: 1,
        month: '2026-09',
        status: 'draft',
      });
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
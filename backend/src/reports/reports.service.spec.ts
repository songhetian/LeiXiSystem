import { ReportsService } from './reports.service';
import { EmployeeStatus } from '@prisma/client';
import { messageOf } from '../common/error-messages';
import { ERROR_CODES } from '../common/error-codes';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/** 从 $queryRaw 调用参数中提取所有绑定值（Prisma 以 Sql 对象传递嵌套片段） */
function rawValues(call: any[]): any[] {
  const vals: any[] = [];
  for (const arg of call ?? []) {
    if (arg && typeof arg === 'object' && Array.isArray(arg.values)) {
      vals.push(...arg.values);
    } else if (arg && typeof arg === 'object' && typeof arg.length === 'number') {
      continue; // TemplateStringsArray
    } else if (arg !== undefined) {
      vals.push(arg);
    }
  }
  return vals;
}

const mockPrisma: any = {
  employee: {
    findMany: jest.fn(),
    count: jest.fn(),
    groupBy: jest.fn(),
  },
  approvalInstance: {
    findMany: jest.fn(),
  },
  department: {
    findMany: jest.fn(),
  },
  attendanceMonthly: {
    findMany: jest.fn(),
  },
  attendanceDaily: {
    findMany: jest.fn(),
  },
  probation: {
    findMany: jest.fn(),
  },
  payrollRun: {
    findUnique: jest.fn(),
  },
  payrollDetail: {
    findMany: jest.fn(),
  },
  recruitmentCost: {
    findMany: jest.fn(),
    groupBy: jest.fn(),
  },
  trainingCost: {
    findMany: jest.fn(),
    groupBy: jest.fn(),
  },
  $queryRaw: jest.fn(),
};

const mockDataScope: any = {
  visibleScope: jest.fn(),
};

const mockRedis: any = {
  isEnabled: false,
  get: jest.fn(),
  set: jest.fn(),
};

describe('ReportsService', () => {
  let service: ReportsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ReportsService(mockPrisma, mockDataScope, mockRedis);
  });

  describe('employeeStructure', () => {
    function mockStructure(opts: {
      total: number;
      onProbation: number;
      deptGroups?: any[];
      eduGroups?: any[];
      depts?: any[];
      hireDates?: Date[];
    }) {
      mockDataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      mockPrisma.employee.count.mockImplementation(async (args: any) =>
        args?.where?.status === EmployeeStatus.probation ? opts.onProbation : opts.total,
      );
      mockPrisma.employee.groupBy.mockImplementation(async (args: any) =>
        args?.by?.[0] === 'departmentId' ? (opts.deptGroups ?? []) : (opts.eduGroups ?? []),
      );
      mockPrisma.employee.findMany.mockResolvedValue(
        (opts.hireDates ?? []).map((d) => ({ hireDate: d })),
      );
      mockPrisma.department.findMany.mockResolvedValue(opts.depts ?? []);
    }

    it('试用期人数应使用 status=probation 判断，而非入职3个月估算', async () => {
      const oneMonthAgo = new Date();
      oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);
      const sixMonthsAgo = new Date();
      sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
      mockStructure({
        total: 3,
        onProbation: 2,
        deptGroups: [
          { departmentId: 1, _count: { _all: 2 } },
          { departmentId: 2, _count: { _all: 1 } },
        ],
        eduGroups: [
          { education: '本科', _count: { _all: 2 } },
          { education: '硕士', _count: { _all: 1 } },
        ],
        depts: [
          { id: 1, name: '技术部' },
          { id: 2, name: '产品部' },
        ],
        hireDates: [oneMonthAgo, sixMonthsAgo, oneMonthAgo],
      });

      const result = await service.employeeStructure(1);

      expect(mockPrisma.employee.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: EmployeeStatus.probation }),
        }),
      );
      expect(result.onProbation).toBe(2);
    });

    // Employee 表没有 gender 列（性别只登记在 Onboarding 上）。此前 select 里写了
    // `gender: true` 并用 `as any` 掩盖，运行期会抛 PrismaClientValidationError → HTTP 500，
    // 而前端从未消费 byGender。这里锁定「不得再查不存在的列、不再返回该维度」。
    it('不得查询 Employee 上不存在的列（gender/email 等），否则整个报表 500', async () => {
      mockStructure({ total: 2, onProbation: 0, deptGroups: [], eduGroups: [], hireDates: [new Date()] });

      const result = await service.employeeStructure(1);

      const callArgs = mockPrisma.employee.findMany.mock.calls[0][0];
      expect(callArgs.select.gender).toBeUndefined();
      expect(callArgs.select.email).toBeUndefined();
      expect(callArgs.select.bankAccount).toBeUndefined();
      expect(callArgs.select.bankName).toBeUndefined();
      expect(result.byGender).toBeUndefined();
    });

    it('结构维度只含真实存在的列：总人数 / 部门 / 学历 / 工龄', async () => {
      const oneYearAgo = new Date();
      oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
      mockStructure({
        total: 3,
        onProbation: 0,
        deptGroups: [
          { departmentId: 1, _count: { _all: 2 } },
          { departmentId: 2, _count: { _all: 1 } },
        ],
        eduGroups: [
          { education: '本科', _count: { _all: 2 } },
          { education: '硕士', _count: { _all: 1 } },
        ],
        depts: [
          { id: 1, name: '技术部' },
          { id: 2, name: '产品部' },
        ],
        hireDates: [oneYearAgo, oneYearAgo, oneYearAgo],
      });

      const result = await service.employeeStructure(1);

      expect(result.total).toBe(3);
      expect(result.byDepartment).toHaveLength(2);
      expect(result.byDepartment.find((d: any) => d.name === '技术部').count).toBe(2);
      expect(result.byEducation.find((e: any) => e.name === '本科').count).toBe(2);
      expect(result.byEducation.find((e: any) => e.name === '硕士').count).toBe(1);
      expect(Array.isArray(result.byTenure)).toBe(true);
    });

    it('总人数统计应正确', async () => {
      const oneYearAgo = new Date();
      oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
      mockStructure({
        total: 2,
        onProbation: 0,
        deptGroups: [{ departmentId: 1, _count: { _all: 2 } }],
        eduGroups: [],
        depts: [{ id: 1, name: '技术部' }],
        hireDates: [oneYearAgo, oneYearAgo],
      });

      const result = await service.employeeStructure(1);

      expect(result.total).toBe(2);
      expect(result.byDepartment.length).toBe(1);
      expect(result.byDepartment[0].count).toBe(2);
    });
  });

  describe('getApprovalEfficiency', () => {
    const baseParams = {
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      userId: 1,
    };

    function createInstance(id: number, status: string, hoursSinceCreation: number, workflowId = 1, departmentId = 1) {
      const createdAt = new Date('2026-06-01T00:00:00Z');
      const updatedAt = new Date(createdAt.getTime() + hoursSinceCreation * 60 * 60 * 1000);
      return {
        id,
        workflowId,
        workflowCode: 'leave',
        title: `申请 ${id}`,
        applicantId: 1,
        applicantName: '张三',
        departmentId,
        status,
        createdAt,
        updatedAt,
        workflow: { id: workflowId, name: '请假审批', code: 'leave' },
        records: status === 'approved' || status === 'rejected'
          ? [{ status: 'approved', handledAt: updatedAt, order: 1 }]
          : [],
      };
    }

    beforeEach(() => {
      mockDataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    });

    it('撤回的实例不计入 completedCount', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        createInstance(1, 'approved', 24),
        createInstance(2, 'rejected', 12),
        createInstance(3, 'cancelled', 1),
        createInstance(4, 'pending', 100),
      ]);

      const result = await service.getApprovalEfficiency(baseParams);

      expect(result.summary.totalInstances).toBe(4);
      expect(result.summary.completedCount).toBe(2);
      expect(result.summary.approvedCount).toBe(1);
      expect(result.summary.rejectedCount).toBe(1);
    });

    it('通过率计算使用 completedCount 做分母，不是 totalInstances', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        createInstance(1, 'approved', 24),
        createInstance(2, 'approved', 24),
        createInstance(3, 'rejected', 12),
        createInstance(4, 'cancelled', 1),
        createInstance(5, 'cancelled', 1),
      ]);

      const result = await service.getApprovalEfficiency(baseParams);

      expect(result.summary.totalInstances).toBe(5);
      expect(result.summary.completedCount).toBe(3);
      expect(result.summary.approveRate).toBeCloseTo(66.7, 1);
    });

    it('平均时长只计算 approved + rejected 的，不包含 cancelled', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        createInstance(1, 'approved', 24),
        createInstance(2, 'rejected', 12),
        createInstance(3, 'cancelled', 1),
      ]);

      const result = await service.getApprovalEfficiency(baseParams);

      expect(result.summary.avgDurationHours).toBeCloseTo(18.0, 1);
    });

    it('积压数只统计 pending 状态的，超过3天算积压', async () => {
      const mockNow = new Date('2026-06-10T00:00:00Z');
      jest.useFakeTimers().setSystemTime(mockNow);

      const oldPending = {
        id: 1,
        workflowId: 1,
        workflowCode: 'leave',
        title: '申请 1',
        applicantId: 1,
        applicantName: '张三',
        departmentId: 1,
        status: 'pending',
        createdAt: new Date('2026-06-01T00:00:00Z'),
        updatedAt: new Date('2026-06-01T00:00:00Z'),
        workflow: { id: 1, name: '请假审批', code: 'leave' },
        records: [],
      };
      const newPending = {
        id: 2,
        workflowId: 1,
        workflowCode: 'leave',
        title: '申请 2',
        applicantId: 1,
        applicantName: '张三',
        departmentId: 1,
        status: 'pending',
        createdAt: new Date('2026-06-09T00:00:00Z'),
        updatedAt: new Date('2026-06-09T00:00:00Z'),
        workflow: { id: 1, name: '请假审批', code: 'leave' },
        records: [],
      };
      const cancelledOld = {
        id: 3,
        workflowId: 1,
        workflowCode: 'leave',
        title: '申请 3',
        applicantId: 1,
        applicantName: '张三',
        departmentId: 1,
        status: 'cancelled',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        updatedAt: new Date('2026-05-02T00:00:00Z'),
        workflow: { id: 1, name: '请假审批', code: 'leave' },
        records: [],
      };

      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        oldPending,
        newPending,
        cancelledOld,
      ]);

      const result = await service.getApprovalEfficiency(baseParams);

      expect(result.summary.backlogCount).toBe(1);
      expect(result.summary.pendingCount).toBe(2);

      jest.useRealTimers();
    });

    it('按工作流分组时，撤回实例不计入效率统计', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        createInstance(1, 'approved', 24, 1),
        createInstance(2, 'cancelled', 1, 1),
        createInstance(3, 'approved', 48, 2),
        createInstance(4, 'rejected', 24, 2),
        createInstance(5, 'cancelled', 2, 2),
      ]);

      const result = await service.getApprovalEfficiency({ ...baseParams, groupBy: 'workflow' });

      const wf1 = result.byWorkflow!.find((w: any) => w.workflowId === 1)!;
      expect(wf1.totalInstances).toBe(2);
      expect(wf1.completedCount).toBe(1);
      expect(wf1.approveRate).toBeCloseTo(100.0, 1);
      expect(wf1.avgDurationHours).toBeCloseTo(24.0, 1);

      const wf2 = result.byWorkflow!.find((w: any) => w.workflowId === 2)!;
      expect(wf2.totalInstances).toBe(3);
      expect(wf2.completedCount).toBe(2);
      expect(wf2.approveRate).toBeCloseTo(50.0, 1);
      expect(wf2.avgDurationHours).toBeCloseTo(36.0, 1);
    });

    it('按部门分组时，撤回实例不计入效率统计', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        createInstance(1, 'approved', 24, 1, 10),
        createInstance(2, 'cancelled', 1, 1, 10),
        createInstance(3, 'approved', 48, 1, 20),
        createInstance(4, 'rejected', 24, 1, 20),
      ]);
      mockPrisma.department.findMany.mockResolvedValue([
        { id: 10, name: '研发部' },
        { id: 20, name: '市场部' },
      ]);

      const result = await service.getApprovalEfficiency({ ...baseParams, groupBy: 'department' });

      const dept10 = result.byDepartment!.find((d: any) => d.departmentId === 10)!;
      expect(dept10.totalInstances).toBe(2);
      expect(dept10.completedCount).toBe(1);
      expect(dept10.approveRate).toBeCloseTo(100.0, 1);
      expect(dept10.avgDurationHours).toBeCloseTo(24.0, 1);

      const dept20 = result.byDepartment!.find((d: any) => d.departmentId === 20)!;
      expect(dept20.totalInstances).toBe(2);
      expect(dept20.completedCount).toBe(2);
      expect(dept20.approveRate).toBeCloseTo(50.0, 1);
      expect(dept20.avgDurationHours).toBeCloseTo(36.0, 1);
    });

    it('全部为撤回实例时，完成数为0，通过率为0，平均时长为0', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        createInstance(1, 'cancelled', 1),
        createInstance(2, 'cancelled', 2),
      ]);

      const result = await service.getApprovalEfficiency(baseParams);

      expect(result.summary.totalInstances).toBe(2);
      expect(result.summary.completedCount).toBe(0);
      expect(result.summary.approveRate).toBe(0);
      expect(result.summary.avgDurationHours).toBe(0);
    });

    it('createdAt 过滤按北京时间整日区间，不能用 UTC 午夜（否则首尾各偏 8 小时）', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([]);

      await service.getApprovalEfficiency({
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        userId: 1,
      });

      const where = mockPrisma.approvalInstance.findMany.mock.calls[0][0].where;
      // createdAt 是真实时刻列：区间须为北京 2026-09-01 00:00 ~ 2026-10-01 00:00（右开）
      expect(where.createdAt.gte.toISOString()).toBe('2026-08-31T16:00:00.000Z');
      expect(where.createdAt.lt.toISOString()).toBe('2026-09-30T16:00:00.000Z');
    });
  });

  // 同一控制器下的报表接口共用 startDate/endDate 语义：endDate 为**含端点**。
  // @db.Date 列存 UTC 午夜，`lt: new Date(endDate)` 会把 endDate 当天整体排除。
  describe('报表日期区间口径（endDate 含端点）', () => {
    beforeEach(() => {
      mockDataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      mockPrisma.employee.findMany.mockResolvedValue([]);
      mockPrisma.probation.findMany.mockResolvedValue([]);
      mockPrisma.attendanceDaily.findMany.mockResolvedValue([]);
    });

    it('hiringTrend: 入职区间右端含 endDate 当天（SQL 聚合使用 >= 与 <=）', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);
      await service.getHiringTrend({
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        userId: 1,
      });

      const hiredCall = mockPrisma.$queryRaw.mock.calls[0];
      expect(rawValues(hiredCall)).toEqual([new Date('2026-09-01'), new Date('2026-09-30')]);
      expect(JSON.stringify(hiredCall)).toContain('e.hire_date <= ');
    });

    it('hiringTrend: 离职区间右端含 endDate 当天', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);
      await service.getHiringTrend({
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        userId: 1,
      });

      const resignedCall = mockPrisma.$queryRaw.mock.calls[1];
      expect(rawValues(resignedCall)).toEqual([new Date('2026-09-01'), new Date('2026-09-30')]);
      expect(JSON.stringify(resignedCall)).toContain("e.status = 'resigned'");
    });

    it('probationPassRate: probationEndDate 区间右端含 endDate 当天', async () => {
      await service.getProbationPassRate({
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        userId: 1,
      });

      const where = mockPrisma.probation.findMany.mock.calls[0][0].where;
      expect(where.probationEndDate).toEqual({
        gte: new Date('2026-09-01'),
        lte: new Date('2026-09-30'),
      });
    });

    it('attendanceAbnormal: 与上述接口同口径（workDate 右端含 endDate 当天）', async () => {
      await service.getAttendanceAbnormal({
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        userId: 1,
      });

      const where = mockPrisma.attendanceDaily.findMany.mock.calls[0][0].where;
      expect(where.workDate).toEqual({
        gte: new Date('2026-09-01'),
        lte: new Date('2026-09-30'),
      });
    });
  });

  describe('exportEmployeeList — 员工列表导出', () => {
    function mockEmployees() {
      return [
        {
          id: 1,
          employeeNo: 'U1',
          name: '张三',
          status: 'active',
          department: { name: '技术部' },
          position: { name: '工程师' },
          user: { email: 'a@b.com', status: 'active' },
          hireDate: new Date('2024-01-01'),
          education: '本科',
          phone: '13800000000',
        },
        {
          id: 2,
          employeeNo: 'U2',
          name: '李四',
          status: 'probation',
          department: { name: '技术部' },
          position: null,
          user: null,
          hireDate: new Date('2026-08-01'),
          education: null,
          phone: null,
        },
      ];
    }

    beforeEach(() => {
      mockDataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    });

    it('查询员工时应用数据范围（部门维度）', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: false, ids: [10, 20] });
      mockPrisma.employee.findMany.mockResolvedValue(mockEmployees());

      await service.exportEmployeeListXlsx(1);

      const callArgs = mockPrisma.employee.findMany.mock.calls[0][0];
      expect(callArgs.where.departmentId.in).toEqual([10, 20]);
      expect(callArgs.select.department.select.name).toBe(true);
      expect(callArgs.select.position.select.name).toBe(true);
      expect(callArgs.select.user.select.email).toBe(true);
    });

    it('导出 xlsx 返回 Buffer', async () => {
      mockPrisma.employee.findMany.mockResolvedValue(mockEmployees());

      const buf = await service.exportEmployeeListXlsx(1);

      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.length).toBeGreaterThan(0);
    });

    it('导出 csv 包含表头与员工信息', async () => {
      mockPrisma.employee.findMany.mockResolvedValue(mockEmployees());

      const csv = await service.exportEmployeeListCsv(1);

      expect(csv).toContain('工号');
      expect(csv).toContain('张三');
      expect(csv).toContain('技术部');
      expect(csv).toContain('李四');
    });
  });

  describe('数据可见范围与显式部门筛选（越权防护）', () => {
    it('attendanceMonthly: 显式部门不应覆盖可见范围，应与其取交集', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: false, ids: [1, 2] });
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await service.attendanceMonthly({ month: '2026-01', userId: 5, departmentId: 99 });

      const values = rawValues(mockPrisma.$queryRaw.mock.calls[0]);
      // 必须同时保留可见部门集合与显式部门，不能只留下部门 99
      expect(values).toEqual(expect.arrayContaining([1, 2, 99]));
    });

    it('hiringTrend: 显式部门不应覆盖可见范围，应与其取交集', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: false, ids: [1, 2] });
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await service.getHiringTrend({
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        userId: 5,
        departmentId: 99,
      });

      const values = rawValues(mockPrisma.$queryRaw.mock.calls[0]);
      // 必须同时保留可见部门集合与显式部门，不能只留下部门 99
      expect(values).toEqual(expect.arrayContaining([1, 2, 99]));
    });

    it('attendanceMonthly: 可见范围为空集合时，显式部门不能突破范围', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: false, ids: [] });
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await service.attendanceMonthly({ month: '2026-01', userId: 5, departmentId: 99 });

      const values = rawValues(mockPrisma.$queryRaw.mock.calls[0]);
      // 空可见范围映射为 IN (0) 的 fail-closed 条件，仍保留显式部门
      expect(values).toEqual(expect.arrayContaining([0, 99]));
    });

    function mockLaborCostDeps() {
      mockPrisma.payrollRun.findUnique.mockResolvedValue({ id: 7, month: '2026-01' });
      mockPrisma.payrollDetail.findMany.mockResolvedValue([]);
      mockPrisma.$queryRaw.mockResolvedValue([]);
      mockPrisma.recruitmentCost.findMany.mockResolvedValue([]);
      mockPrisma.recruitmentCost.groupBy.mockResolvedValue([]);
      mockPrisma.trainingCost.findMany.mockResolvedValue([]);
      mockPrisma.trainingCost.groupBy.mockResolvedValue([]);
      mockPrisma.department.findMany.mockResolvedValue([]);
    }

    it('laborCost: 显式部门不应覆盖可见范围，招聘/培训成本应与其取交集', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: false, ids: [1, 2] });
      mockLaborCostDeps();

      await service.laborCost({ month: '2026-01', userId: 5, departmentId: 99 });

      const rcJson = JSON.stringify(mockPrisma.recruitmentCost.groupBy.mock.calls[0][0].where);
      const tcJson = JSON.stringify(mockPrisma.trainingCost.groupBy.mock.calls[0][0].where);
      // 必须同时保留可见部门集合与显式部门（交集），不能只留下部门 99
      expect(rcJson).toContain('[1,2]');
      expect(rcJson).toContain('99');
      expect(tcJson).toContain('[1,2]');
      expect(tcJson).toContain('99');
      // 薪资明细聚合 SQL 同样保留范围与显式部门
      const values = rawValues(mockPrisma.$queryRaw.mock.calls[0]);
      expect(values).toEqual(expect.arrayContaining([1, 2, 99]));
    });

    it('laborCost: 仅本人可见范围时不得返回全公司招聘/培训成本', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: false, ids: [], selfEmployeeId: 3 });
      mockLaborCostDeps();

      await service.laborCost({ month: '2026-01', userId: 5 });

      const rcDept = mockPrisma.recruitmentCost.groupBy.mock.calls[0][0].where.departmentId;
      const tcDept = mockPrisma.trainingCost.groupBy.mock.calls[0][0].where.departmentId;
      // 无部门可见范围时不能不加限制地查全公司成本（undefined 即放开全部）
      expect(rcDept).toEqual({ in: [] });
      expect(tcDept).toEqual({ in: [] });
    });

    it('laborCost: 管理员（全量范围）显式部门仍可正常筛选', async () => {
      mockDataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
      mockLaborCostDeps();

      await service.laborCost({ month: '2026-01', userId: 1, departmentId: 99 });

      expect(mockPrisma.recruitmentCost.groupBy.mock.calls[0][0].where.departmentId).toBe(99);
      expect(mockPrisma.trainingCost.groupBy.mock.calls[0][0].where.departmentId).toBe(99);
    });
  });

  /**
   * 全局异常过滤器会用 ERROR_MESSAGES[code] 的「中央文案」覆盖抛出的 message
   * （all-exceptions.filter.ts L53-55）。因此错误码必须与文案一一对应：
   * 复用报销域 4006（明细金额合计与总金额不一致）会让「非失败任务不可重试」
   * 的提示变成一句与导出毫无关系的报错。
   */
  describe('retryTask — 错误码文案必须一一对应', () => {
    it('非失败状态重试时，返回码的中央文案应为「只有失败的任务才能重试」', async () => {
      mockPrisma.exportTask = {
        findUnique: jest.fn().mockResolvedValue({ id: 1, createdBy: 7, status: 'success' }),
      };

      let code: number | undefined;
      try {
        await service.retryTask(1, 7);
      } catch (e: any) {
        code = e.response?.code;
      }

      expect(code).toBeDefined();
      expect(messageOf(code as number)).toBe('只有失败的任务才能重试');
    });
  });

  /**
   * 报表/导出域的报错必须落回 4301~4399 段：全局过滤器会用中央文案覆盖抛出 message，
   * 复用报销域 4001~4005 会让用户看到「缺少参数/不支持的类型/不支持的格式」等
   * 与「导出」无关的文案（4004/4005 只是文案恰好同字，语义仍在报销域）。
   */
  describe('导出任务错误码必须归属报表/导出域 4301~4399', () => {
    async function captureCode(fn: () => Promise<unknown>): Promise<number> {
      try {
        await fn();
      } catch (e: any) {
        return (e.getResponse?.() ?? e.response ?? e).code;
      }
      throw new Error('预期抛错但未抛错');
    }

    it('缺少必要参数应返回 4302「缺少导出参数」', async () => {
      const code = await captureCode(() =>
        service.createExportTask({ type: '', format: '', userId: 7 }),
      );
      expect(code).toBe(ERROR_CODES.REPORT_PARAM_MISSING);
      expect(messageOf(code)).toBe('缺少导出参数');
    });

    it('不支持的导出类型应返回 4303「不支持的导出类型」', async () => {
      const code = await captureCode(() =>
        service.createExportTask({ type: 'unknown-report', format: 'csv', userId: 7 }),
      );
      expect(code).toBe(ERROR_CODES.REPORT_TYPE_UNSUPPORTED);
      expect(messageOf(code)).toBe('不支持的导出类型');
    });

    it('不支持的导出格式应返回 4304「不支持的导出格式」', async () => {
      const code = await captureCode(() =>
        service.createExportTask({ type: 'labor-cost', format: 'pdf', userId: 7 }),
      );
      expect(code).toBe(ERROR_CODES.REPORT_FORMAT_UNSUPPORTED);
      expect(messageOf(code)).toBe('不支持的导出格式');
    });

    it('导出任务不存在应返回 4305「导出任务不存在」，而非报销域的 4004', async () => {
      mockPrisma.exportTask = { findUnique: jest.fn().mockResolvedValue(null) };

      const code = await captureCode(() => service.retryTask(999, 7));
      expect(code).toBe(ERROR_CODES.REPORT_TASK_NOT_FOUND);
      expect(messageOf(code)).toBe('导出任务不存在');
    });

    it('文件未就绪应返回 4306「导出文件未就绪」，而非报销域的 4005', async () => {
      mockPrisma.exportTask = {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 1, createdBy: 7, status: 'pending', filePath: null }),
      };

      const code = await captureCode(() => service.getTaskFilePath(1, 7));
      expect(code).toBe(ERROR_CODES.REPORT_FILE_NOT_READY);
      expect(messageOf(code)).toBe('导出文件未就绪');
    });
  });

  describe('导出任务队列持久化、分页与清理', () => {
    it('listTasks 支持分页并返回 page/pageSize/total', async () => {
      mockPrisma.exportTask = {
        findMany: jest.fn().mockResolvedValue([{ id: 1 }]),
        count: jest.fn().mockResolvedValue(35),
      };

      const result = await service.listTasks(7, 2, 10);

      expect(result).toMatchObject({ total: 35, page: 2, pageSize: 10 });
      expect(mockPrisma.exportTask.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { createdBy: 7 }, skip: 10, take: 10 }),
      );
    });

    it('listTasks 默认第 1 页 20 条，非法分页参数回落默认值', async () => {
      mockPrisma.exportTask = {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      };

      const result = await service.listTasks(7, 0, -1);

      expect(result).toMatchObject({ page: 1, pageSize: 20 });
      expect(mockPrisma.exportTask.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 20 }),
      );
    });

    it('dispatchPendingExportTasks 恢复 pending/processing 任务', async () => {
      mockPrisma.exportTask = {
        findMany: jest.fn().mockResolvedValue([{ id: 1, createdBy: 7 }]),
      };
      const spy = jest
        .spyOn(service as any, 'processExportTask')
        .mockResolvedValue(undefined);

      const dispatched = await service.dispatchPendingExportTasks();
      // setImmediate 异步派发
      await new Promise((r) => setImmediate(r));

      expect(dispatched).toBe(1);
      expect(spy).toHaveBeenCalledWith(1, 7);
      spy.mockRestore();
    });

    it('cleanupExpiredExports 删除过期任务记录（含文件清理调用）', async () => {
      mockPrisma.exportTask = {
        findMany: jest.fn().mockResolvedValue([{ id: 1, filePath: '/tmp/not-exist-export.xlsx' }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      };

      const removed = await service.cleanupExpiredExports(7);

      expect(removed).toBe(1);
      expect(mockPrisma.exportTask.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [1] } },
      });
    });

    it('processExportTask 失败且未超重试次数时重新落库为 pending（不依赖 setTimeout）', async () => {
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const update = jest.fn().mockResolvedValue({});
      mockPrisma.exportTask = {
        updateMany,
        update,
        findUnique: jest.fn().mockResolvedValue({
          id: 5,
          type: 'labor-cost',
          format: 'xlsx',
          month: '2026-01',
          retryCount: 0,
          maxRetries: 3,
          createdBy: 7,
        }),
      };
      jest
        .spyOn(service as any, 'exportLaborCostXlsx')
        .mockRejectedValue(new Error('boom'));

      await (service as any).processExportTask(5, 7);

      const pendingUpdate = update.mock.calls.find(
        (c: any[]) => c[0]?.data?.status === 'pending',
      );
      expect(pendingUpdate).toBeDefined();
      expect(pendingUpdate![0].data.retryCount).toEqual({ increment: 1 });
      expect(pendingUpdate![0].data.errorMsg).toContain('boom');
    });
  });
});

describe('ReportsService - 导出任务错误路径 / 分页极限 / 清理边界', () => {
  let service: ReportsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ReportsService(mockPrisma, mockDataScope, mockRedis);
  });

  it('listTasks 对 Infinity / NaN / 小数分页参数归一化，不把非整数 skip/take 传给 Prisma', async () => {
    mockPrisma.exportTask = {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };

    const inf = await service.listTasks(7, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    expect(inf).toMatchObject({ page: 1, pageSize: 20 });
    expect(mockPrisma.exportTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: 20 }),
    );

    mockPrisma.exportTask.findMany.mockClear();
    const frac = await service.listTasks(7, 2.9, 10.7);
    expect(frac).toMatchObject({ page: 2, pageSize: 10 });
    expect(mockPrisma.exportTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 }),
    );

    mockPrisma.exportTask.findMany.mockClear();
    const nan = await service.listTasks(7, Number.NaN, Number.NaN);
    expect(nan).toMatchObject({ page: 1, pageSize: 20 });
    expect(mockPrisma.exportTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: 20 }),
    );

    const tooLarge = await service.listTasks(7, 1, 250.9);
    expect(tooLarge).toMatchObject({ page: 1, pageSize: 100 });
  });

  it('dispatchPendingExportTasks 跳过正在处理中的任务，避免同任务并发重复导出', async () => {
    mockPrisma.exportTask = {
      findMany: jest.fn().mockResolvedValue([
        { id: 1, createdBy: 7 },
        { id: 2, createdBy: 7 },
      ]),
    };
    (service as any).inFlightExportTasks.add(2);
    const spy = jest.spyOn(service as any, 'processExportTask').mockResolvedValue(undefined);

    try {
      const dispatched = await service.dispatchPendingExportTasks();
      await new Promise((r) => setImmediate(r));

      expect(dispatched).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(1, 7);
    } finally {
      (service as any).inFlightExportTasks.delete(2);
      spy.mockRestore();
    }
  });

  it('dispatchPendingExportTasks 查询异常时返回 0，不抛出', async () => {
    mockPrisma.exportTask = { findMany: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(service.dispatchPendingExportTasks()).resolves.toBe(0);
  });

  it('cleanupExpiredExports 无过期任务时返回 0 且不执行删除', async () => {
    mockPrisma.exportTask = {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    };

    await expect(service.cleanupExpiredExports()).resolves.toBe(0);
    expect(mockPrisma.exportTask.deleteMany).not.toHaveBeenCalled();
  });

  it('cleanupExpiredExports 按保留天数计算截止时间，只清理 completed / failed 任务', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-18T00:00:00.000Z'));
    try {
      mockPrisma.exportTask = {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
      };

      await service.cleanupExpiredExports(7);

      const where = mockPrisma.exportTask.findMany.mock.calls[0][0].where;
      expect(where.createdAt.lt.toISOString()).toBe('2026-12-11T00:00:00.000Z');
      expect(where.status).toEqual({ in: ['completed', 'failed'] });
      expect(mockPrisma.exportTask.findMany.mock.calls[0][0].take).toBe(200);
    } finally {
      jest.useRealTimers();
    }
  });

  it('cleanupExpiredExports 混合空路径与文件删除失败时仍删除全部任务记录', async () => {
    mockPrisma.exportTask = {
      findMany: jest.fn().mockResolvedValue([
        { id: 1, filePath: null },
        { id: 2, filePath: '/tmp/definitely-not-exist-leixi-report.xlsx' },
      ]),
      deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
    };

    await expect(service.cleanupExpiredExports(1)).resolves.toBe(2);
    expect(mockPrisma.exportTask.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 2] } },
    });
  });

  it('processExportTask CAS 抢占失败（count=0）时不读取任务、不更新', async () => {
    const findUnique = jest.fn();
    const update = jest.fn();
    mockPrisma.exportTask = {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findUnique,
      update,
    };

    await (service as any).processExportTask(5, 7);

    expect(findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('processExportTask 抢占后任务被删除时直接返回，不更新状态', async () => {
    const update = jest.fn();
    mockPrisma.exportTask = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue(null),
      update,
    };

    await (service as any).processExportTask(5, 7);

    expect(update).not.toHaveBeenCalled();
  });

  it('processExportTask 失败且重试次数已达上限时置为 failed，不再重新排队', async () => {
    const update = jest.fn().mockResolvedValue({});
    mockPrisma.exportTask = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({
        id: 5,
        type: 'labor-cost',
        format: 'xlsx',
        month: '2026-01',
        retryCount: 3,
        maxRetries: 3,
        createdBy: 7,
      }),
      update,
    };
    jest.spyOn(service as any, 'exportLaborCostXlsx').mockRejectedValue(new Error('render failed'));

    await (service as any).processExportTask(5, 7);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: {
        status: 'failed',
        errorMsg: 'render failed',
      },
    });
  });

  it('processExportTask 成功时写入文件并落库 completed 元数据', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leixi-report-test-'));
    const update = jest.fn().mockResolvedValue({});
    mockPrisma.exportTask = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({
        id: 5,
        type: 'labor-cost',
        format: 'csv',
        month: '2026-01',
        retryCount: 0,
        maxRetries: 3,
        createdBy: 7,
      }),
      update,
    };
    jest.spyOn(service as any, 'exportLaborCostCsv').mockResolvedValue('a,b\n1,2');
    jest.spyOn(service as any, 'ensureExportDir').mockResolvedValue(dir);

    try {
      await (service as any).processExportTask(5, 7);

      const expectedPath = join(dir, '5-labor-cost-2026-01.csv');
      expect(existsSync(expectedPath)).toBe(true);
      expect(update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: {
          status: 'completed',
          fileName: 'labor-cost-2026-01.csv',
          filePath: expectedPath,
          fileSize: Buffer.byteLength('a,b\n1,2', 'utf-8'),
          downloadUrl: '/api/v1/reports/export/5/download',
        },
      });
      expect((service as any).inFlightExportTasks.has(5)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retryTask 成功时重置输出字段、返回递增后的 retryCount 并调度执行', async () => {
    mockPrisma.exportTask = {
      findUnique: jest.fn().mockResolvedValue({
        id: 9,
        createdBy: 7,
        status: 'failed',
        retryCount: 2,
        maxRetries: 3,
        fileName: 'old.xlsx',
        filePath: '/tmp/old.xlsx',
        fileSize: 100,
        downloadUrl: '/old',
      }),
      update: jest.fn().mockResolvedValue({}),
    };
    const spy = jest.spyOn(service as any, 'processExportTask').mockResolvedValue(undefined);

    try {
      const result = await service.retryTask(9, 7);
      await new Promise((r) => setImmediate(r));

      expect(result).toEqual({ taskId: 9, status: 'pending', retryCount: 3 });
      expect(mockPrisma.exportTask.update).toHaveBeenCalledWith({
        where: { id: 9 },
        data: {
          status: 'pending',
          errorMsg: null,
          fileName: null,
          filePath: null,
          fileSize: null,
          downloadUrl: null,
        },
      });
      expect(spy).toHaveBeenCalledWith(9, 7);
    } finally {
      spy.mockRestore();
    }
  });

  it('retryTask 对非本人任务抛「导出任务不存在」', async () => {
    mockPrisma.exportTask = {
      findUnique: jest.fn().mockResolvedValue({ id: 9, createdBy: 8, status: 'failed' }),
    };
    await expect(service.retryTask(9, 7)).rejects.toMatchObject({
      response: { code: ERROR_CODES.REPORT_TASK_NOT_FOUND },
    });
  });
});

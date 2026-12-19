import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { calcFieldWorkDays, FieldWorkService } from './field-work.service';
import { beijingDateTime } from '../common/date.util';

function createMockPrisma() {
  return {
    employee: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
    attendanceFieldWork: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
  } as any;
}

function createMockLock() {
  return {
    withLock: jest.fn((_key: string, _ttl: number, fn: () => Promise<any>) => fn()),
  } as any;
}

function createMockApprovalClient() {
  return {
    startInstance: jest.fn().mockResolvedValue({ id: 88, status: 'pending' }),
    withdraw: jest.fn().mockResolvedValue(undefined),
  } as any;
}

async function catchPayload(fn: () => Promise<any>): Promise<any> {
  try {
    await fn();
  } catch (e: any) {
    return e.getResponse?.() ?? e;
  }
  throw new Error('expected exception');
}

describe('calcFieldWorkDays - 北京业务日天数', () => {
  it('12-06 16:00 到 12-08 00:00 = 2 天', () => {
    const start = beijingDateTime(new Date('2026-12-06'), '16:00');
    const end = beijingDateTime(new Date('2026-12-08'), '00:00');
    expect(calcFieldWorkDays(start, end)).toBe(2);
  });

  it('12-05 16:00 到 12-06 00:00 = 1 天', () => {
    const start = beijingDateTime(new Date('2026-12-05'), '16:00');
    const end = beijingDateTime(new Date('2026-12-06'), '00:00');
    expect(calcFieldWorkDays(start, end)).toBe(1);
  });

  it('同日申请 = 1 天；跨到次日非零点 = 2 天', () => {
    const day = new Date('2026-12-05');
    expect(calcFieldWorkDays(beijingDateTime(day, '12:00'), beijingDateTime(day, '21:00'))).toBe(1);
    expect(calcFieldWorkDays(beijingDateTime(day, '16:00'), beijingDateTime(new Date('2026-12-06'), '16:00'))).toBe(2);
  });
});

describe('FieldWorkService', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let lockService: ReturnType<typeof createMockLock>;
  let approvalClient: ReturnType<typeof createMockApprovalClient>;
  let service: FieldWorkService;

  beforeEach(() => {
    prisma = createMockPrisma();
    lockService = createMockLock();
    approvalClient = createMockApprovalClient();
    const dataScope = { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) } as any;
    service = new FieldWorkService(prisma, dataScope, approvalClient, lockService);
  });

  describe('create', () => {
    it('创建外出申请：状态 pending，按业务日计算天数', async () => {
      prisma.employee.findUnique.mockResolvedValue({ id: 7, employeeNo: 'E007' });
      prisma.attendanceFieldWork.create.mockImplementation(async ({ data }: any) => ({ id: 1, ...data }));

      const result = await service.create(10, {
        type: 'outing',
        startTime: '2026-12-06 16:00',
        endTime: '2026-12-08 00:00',
        reason: '客户拜访',
      });

      expect(result.status).toBe('pending');
      expect(Number(result.days)).toBe(2);
      expect(result.type).toBe('outing');
      expect(prisma.attendanceFieldWork.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            employeeId: 7,
            status: 'pending',
            reason: '客户拜访',
          }),
        }),
      );
    });

    it('结束时间不晚于开始时间 / 事由为空 → 400', async () => {
      const p1 = await catchPayload(() =>
        service.create(10, {
          type: 'outing',
          startTime: '2026-12-08 09:00',
          endTime: '2026-12-08 09:00',
          reason: 'x',
        }),
      );
      expect(p1.code).toBe(4000);

      const p2 = await catchPayload(() =>
        service.create(10, {
          type: 'outing',
          startTime: '2026-12-08 09:00',
          endTime: '2026-12-08 10:00',
          reason: '   ',
        }),
      );
      expect(p2.code).toBe(4000);
    });

    it('当前用户未绑定员工档案 → 400', async () => {
      prisma.employee.findUnique.mockResolvedValue(null);
      const p = await catchPayload(() =>
        service.create(10, {
          type: 'trip',
          startTime: '2026-12-08 09:00',
          endTime: '2026-12-08 10:00',
          reason: '出差',
        }),
      );
      expect(p.code).toBe(1002);
    });
  });

  describe('list', () => {
    it('返回扁平字段（员工姓名/工号/部门/类型文案/状态文案）', async () => {
      prisma.attendanceFieldWork.findMany.mockResolvedValue([
        {
          id: 5,
          employeeId: 7,
          type: 'trip',
          startTime: new Date('2026-12-07T00:00:00Z'),
          endTime: new Date('2026-12-07T16:00:00Z'),
          days: new Prisma.Decimal(2),
          reason: '出差',
          status: 'approved',
          approvalInstanceId: 9,
          approvedAt: new Date(),
          createdAt: new Date(),
          employee: {
            id: 7,
            name: '张三',
            employeeNo: 'E007',
            department: { name: '销售部' },
          },
        },
      ]);
      prisma.attendanceFieldWork.count.mockResolvedValue(1);

      const data = await service.list({ userId: 1, page: 1, pageSize: 10 });

      expect(data.total).toBe(1);
      expect(data.list[0]).toMatchObject({
        id: 5,
        employeeName: '张三',
        employeeNo: 'E007',
        departmentName: '销售部',
        type: 'trip',
        typeLabel: '出差',
        days: 2,
        statusLabel: '已通过',
      });
    });
  });

  describe('submit', () => {
    const baseRecord = {
      id: 1,
      employeeId: 7,
      type: 'trip',
      startTime: new Date('2026-12-07T00:00:00Z'),
      endTime: new Date('2026-12-07T16:00:00Z'),
      reason: '出差',
      status: 'pending',
      approvalInstanceId: null,
      employee: { id: 7, name: '张三', userId: 10, departmentId: 3 },
    };

    it('trip → 使用 business_trip 工作流，CAS pending→approving', async () => {
      prisma.attendanceFieldWork.findUnique
        .mockResolvedValueOnce(baseRecord)
        .mockResolvedValueOnce({ ...baseRecord, status: 'approving', approvalInstanceId: 88 });
      prisma.user.findUnique.mockResolvedValue({ id: 10, realName: '张三' });
      prisma.attendanceFieldWork.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.submit(1, 10);

      expect(approvalClient.startInstance).toHaveBeenCalledWith(
        expect.objectContaining({ workflowCode: 'business_trip', userId: 10 }),
      );
      expect(prisma.attendanceFieldWork.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1, status: 'pending' },
          data: { status: 'approving', approvalInstanceId: 88 },
        }),
      );
      expect(result!.status).toBe('approving');
      expect(lockService.withLock).toHaveBeenCalled();
    });

    it('outing → 使用 outing 工作流', async () => {
      prisma.attendanceFieldWork.findUnique
        .mockResolvedValueOnce({ ...baseRecord, type: 'outing' })
        .mockResolvedValueOnce({ ...baseRecord, type: 'outing', status: 'approving' });
      prisma.user.findUnique.mockResolvedValue({ id: 10, realName: '张三' });
      prisma.attendanceFieldWork.updateMany.mockResolvedValue({ count: 1 });

      await service.submit(1, 10);
      expect(approvalClient.startInstance).toHaveBeenCalledWith(
        expect.objectContaining({ workflowCode: 'outing' }),
      );
    });

    it('非 pending 状态不可提交', async () => {
      prisma.attendanceFieldWork.findUnique.mockResolvedValue({ ...baseRecord, status: 'approved' });
      const p = await catchPayload(() => service.submit(1, 10));
      expect(p.code).toBe(4000);
      expect(approvalClient.startInstance).not.toHaveBeenCalled();
    });

    it('非本人不可提交', async () => {
      prisma.attendanceFieldWork.findUnique.mockResolvedValue(baseRecord);
      const p = await catchPayload(() => service.submit(1, 99));
      expect(p.code).toBe(5003);
    });

    it('CAS 失败（并发重复提交）→ 400', async () => {
      prisma.attendanceFieldWork.findUnique.mockResolvedValue(baseRecord);
      prisma.user.findUnique.mockResolvedValue({ id: 10, realName: '张三' });
      prisma.attendanceFieldWork.updateMany.mockResolvedValue({ count: 0 });
      const p = await catchPayload(() => service.submit(1, 10));
      expect(p.code).toBe(4000);
    });
  });

  describe('cancel', () => {
    it('pending 直接 cancelled，不调 withdraw', async () => {
      prisma.attendanceFieldWork.findUnique
        .mockResolvedValueOnce({
          id: 1,
          employeeId: 7,
          status: 'pending',
          approvalInstanceId: null,
          employee: { userId: 10 },
        })
        .mockResolvedValueOnce({ id: 1, status: 'cancelled' });
      prisma.attendanceFieldWork.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.cancel(1, 10);
      expect(approvalClient.withdraw).not.toHaveBeenCalled();
      expect(prisma.attendanceFieldWork.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'cancelled' } }),
      );
      expect(result!.status).toBe('cancelled');
    });

    it('approving 先 withdraw 再 cancelled', async () => {
      prisma.attendanceFieldWork.findUnique
        .mockResolvedValueOnce({
          id: 1,
          employeeId: 7,
          status: 'approving',
          approvalInstanceId: 88,
          employee: { userId: 10 },
        })
        .mockResolvedValueOnce({ id: 1, status: 'cancelled' });
      prisma.attendanceFieldWork.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.cancel(1, 10);
      expect(approvalClient.withdraw).toHaveBeenCalledWith(
        expect.objectContaining({ instanceId: 88, userId: 10 }),
      );
      expect(result!.status).toBe('cancelled');
    });

    it('已通过状态不可取消', async () => {
      prisma.attendanceFieldWork.findUnique.mockResolvedValue({
        id: 1,
        employeeId: 7,
        status: 'approved',
        approvalInstanceId: 88,
        employee: { userId: 10 },
      });
      const p = await catchPayload(() => service.cancel(1, 10));
      expect(p.code).toBe(4000);
    });
  });
});

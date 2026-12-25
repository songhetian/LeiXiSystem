import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RemoteWorkService } from './remote-work.service';
import { ERROR_CODES } from '../common/error-codes';

function createMockPrisma() {
  return {
    employee: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    department: { findUnique: jest.fn() },
    attendanceRemoteWork: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  } as any;
}

async function catchPayload(fn: () => Promise<any>) {
  try {
    await fn();
  } catch (e: any) {
    return e.getResponse?.() ?? { message: e.message };
  }
  throw new Error('期望抛出异常但未抛出');
}

describe('RemoteWorkService', () => {
  let service: RemoteWorkService;
  let prisma: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new RemoteWorkService(prisma);
  });

  afterEach(() => jest.clearAllMocks());

  describe('create', () => {
    it('按员工创建居家办公授权：保存生效时间段与创建人', async () => {
      prisma.employee.findUnique.mockResolvedValue({ id: 7, name: '张三' });
      prisma.attendanceRemoteWork.create.mockResolvedValue({ id: 1 });

      await service.create(99, {
        scopeType: 'employee',
        employeeId: 7,
        type: 'home',
        startTime: '2026-12-22 09:00',
        endTime: '2026-12-23 18:00',
        note: '家中有事',
      });

      expect(prisma.attendanceRemoteWork.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          scopeType: 'employee',
          employeeId: 7,
          departmentId: null,
          type: 'home',
          // 2026-12-22 09:00 北京时间 = 01:00Z
          startTime: new Date('2026-12-22T01:00:00.000Z'),
          endTime: new Date('2026-12-23T10:00:00.000Z'),
          city: null,
          address: null,
          note: '家中有事',
          status: 'active',
          createdBy: 99,
        }),
      });
    });

    it('按部门创建异地办公授权：保存指定城市与地址', async () => {
      prisma.department.findUnique.mockResolvedValue({ id: 3, name: '运营部' });
      prisma.attendanceRemoteWork.create.mockResolvedValue({ id: 2 });

      await service.create(99, {
        scopeType: 'department',
        departmentId: 3,
        type: 'remote',
        startTime: '2026-12-22 09:00',
        endTime: '2026-12-25 18:00',
        city: '上海市',
        address: '浦东新区张江路 1 号',
      });

      expect(prisma.attendanceRemoteWork.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          scopeType: 'department',
          employeeId: null,
          departmentId: 3,
          type: 'remote',
          city: '上海市',
          address: '浦东新区张江路 1 号',
        }),
      });
    });

    it('按员工授权缺少 employeeId 时报参数错误', async () => {
      const payload = await catchPayload(() =>
        service.create(99, {
          scopeType: 'employee',
          type: 'home',
          startTime: '2026-12-22 09:00',
          endTime: '2026-12-23 18:00',
        }),
      );
      expect(payload.code).toBe(ERROR_CODES.PARAM_INVALID);
      expect(prisma.attendanceRemoteWork.create).not.toHaveBeenCalled();
    });

    it('按部门授权缺少 departmentId 时报参数错误', async () => {
      const payload = await catchPayload(() =>
        service.create(99, {
          scopeType: 'department',
          type: 'home',
          startTime: '2026-12-22 09:00',
          endTime: '2026-12-23 18:00',
        }),
      );
      expect(payload.code).toBe(ERROR_CODES.PARAM_INVALID);
    });

    it('员工不存在时报 EMPLOYEE_NOT_FOUND', async () => {
      prisma.employee.findUnique.mockResolvedValue(null);
      const payload = await catchPayload(() =>
        service.create(99, {
          scopeType: 'employee',
          employeeId: 404,
          type: 'home',
          startTime: '2026-12-22 09:00',
          endTime: '2026-12-23 18:00',
        }),
      );
      expect(payload.code).toBe(ERROR_CODES.EMPLOYEE_NOT_FOUND);
    });

    it('部门不存在时报 DEPARTMENT_NOT_FOUND', async () => {
      prisma.department.findUnique.mockResolvedValue(null);
      const payload = await catchPayload(() =>
        service.create(99, {
          scopeType: 'department',
          departmentId: 404,
          type: 'home',
          startTime: '2026-12-22 09:00',
          endTime: '2026-12-23 18:00',
        }),
      );
      expect(payload.code).toBe(ERROR_CODES.DEPARTMENT_NOT_FOUND);
    });

    it('结束时间不晚于开始时间时报参数错误', async () => {
      prisma.employee.findUnique.mockResolvedValue({ id: 7 });
      const payload = await catchPayload(() =>
        service.create(99, {
          scopeType: 'employee',
          employeeId: 7,
          type: 'home',
          startTime: '2026-12-23 09:00',
          endTime: '2026-12-23 09:00',
        }),
      );
      expect(payload.code).toBe(ERROR_CODES.PARAM_INVALID);
      expect(prisma.attendanceRemoteWork.create).not.toHaveBeenCalled();
    });

    it('同一员工/部门时间段重叠时拒绝创建', async () => {
      prisma.employee.findUnique.mockResolvedValue({ id: 7 });
      prisma.attendanceRemoteWork.findFirst.mockResolvedValue({ id: 88 });
      const payload = await catchPayload(() =>
        service.create(99, {
          scopeType: 'employee',
          employeeId: 7,
          type: 'home',
          startTime: '2026-12-22 09:00',
          endTime: '2026-12-23 18:00',
        }),
      );
      expect(payload.code).toBe(ERROR_CODES.REMOTE_WORK_OVERLAP);
      expect(prisma.attendanceRemoteWork.create).not.toHaveBeenCalled();
      expect(prisma.attendanceRemoteWork.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'active',
            scopeType: 'employee',
            employeeId: 7,
          }),
        }),
      );
    });
  });

  describe('list', () => {
    it('返回分页列表并附带类型/范围中文标签与员工部门名称', async () => {
      // 用相对当前时间构造，避免写死日期在跨天后变成“已过期”导致用例随时间失效
      const now = new Date();
      prisma.attendanceRemoteWork.findMany.mockResolvedValue([
        {
          id: 1,
          scopeType: 'employee',
          employeeId: 7,
          departmentId: null,
          type: 'home',
          startTime: new Date(now.getTime() - 60 * 60 * 1000),
          endTime: new Date(now.getTime() + 24 * 60 * 60 * 1000),
          city: null,
          address: null,
          note: '家中有事',
          status: 'active',
          createdBy: 99,
          createdAt: new Date('2026-12-22T00:00:00.000Z'),
          employee: { name: '张三', employeeNo: 'ABCD2345', department: { name: '运营部' } },
          department: null,
        },
      ]);
      prisma.attendanceRemoteWork.count.mockResolvedValue(1);

      const result = await service.list({ page: 1, pageSize: 20 });

      expect(result.total).toBe(1);
      expect(result.list[0]).toEqual(
        expect.objectContaining({
          id: 1,
          typeLabel: '居家办公',
          scopeLabel: '员工',
          employeeName: '张三',
          employeeNo: 'ABCD2345',
          departmentName: '运营部',
          effectiveStatus: 'active',
          effectiveStatusLabel: '生效中',
        }),
      );
      expect(prisma.attendanceRemoteWork.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 20 }),
      );
    });

    it('按生效状态筛选：生效中/未开始/已过期/已停用', async () => {
      prisma.attendanceRemoteWork.findMany.mockResolvedValue([]);
      prisma.attendanceRemoteWork.count.mockResolvedValue(0);

      await service.list({ page: 1, pageSize: 20, effectiveStatus: 'active' });
      expect(prisma.attendanceRemoteWork.findMany.mock.calls.at(-1)?.[0].where).toEqual(
        expect.objectContaining({ status: 'active', startTime: { lte: expect.any(Date) }, endTime: { gte: expect.any(Date) } }),
      );

      await service.list({ page: 1, pageSize: 20, effectiveStatus: 'upcoming' });
      expect(prisma.attendanceRemoteWork.findMany.mock.calls.at(-1)?.[0].where).toEqual(
        expect.objectContaining({ status: 'active', startTime: { gt: expect.any(Date) } }),
      );

      await service.list({ page: 1, pageSize: 20, effectiveStatus: 'expired' });
      expect(prisma.attendanceRemoteWork.findMany.mock.calls.at(-1)?.[0].where).toEqual(
        expect.objectContaining({ status: 'active', endTime: { lt: expect.any(Date) } }),
      );

      await service.list({ page: 1, pageSize: 20, effectiveStatus: 'cancelled' });
      expect(prisma.attendanceRemoteWork.findMany.mock.calls.at(-1)?.[0].where).toEqual(
        expect.objectContaining({ status: { not: 'active' } }),
      );
    });
  });

  describe('cancel 提前结束授权', () => {
    it('生效中的授权置为 cancelled 且保留记录', async () => {
      prisma.attendanceRemoteWork.findUnique.mockResolvedValue({ id: 1, status: 'active' });
      prisma.attendanceRemoteWork.update.mockResolvedValue({});
      await service.cancel(1);
      expect(prisma.attendanceRemoteWork.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { status: 'cancelled' },
      });
    });

    it('员工授权生效/结束时发送站内通知', async () => {
      const notificationService = { createMany: jest.fn().mockResolvedValue({ count: 1 }) };
      const svc = new RemoteWorkService(prisma, notificationService as any);
      prisma.employee.findUnique.mockResolvedValue({ id: 7, userId: 21 });
      prisma.attendanceRemoteWork.create.mockResolvedValue({
        id: 1,
        status: 'active',
        scopeType: 'employee',
        employeeId: 7,
        departmentId: null,
        type: 'home',
        startTime: new Date('2026-12-22T01:00:00.000Z'),
        endTime: new Date('2026-12-23T10:00:00.000Z'),
      });

      await svc.create(99, {
        scopeType: 'employee',
        employeeId: 7,
        type: 'home',
        startTime: '2026-12-22 09:00',
        endTime: '2026-12-23 18:00',
      });

      expect(notificationService.createMany).toHaveBeenCalledWith(
        [21],
        expect.objectContaining({
          title: '居家办公授权已生效',
          type: 'attendance',
          relatedType: 'remote_work',
        }),
      );
    });

    it('授权不存在时报 REMOTE_WORK_NOT_FOUND', async () => {
      prisma.attendanceRemoteWork.findUnique.mockResolvedValue(null);
      const payload = await catchPayload(() => service.cancel(404));
      expect(payload.code).toBe(ERROR_CODES.REMOTE_WORK_NOT_FOUND);
    });
  });

  describe('remove', () => {
    it('授权不存在时报 REMOTE_WORK_NOT_FOUND', async () => {
      prisma.attendanceRemoteWork.findUnique.mockResolvedValue(null);
      const payload = await catchPayload(() => service.remove(404));
      expect(payload.code).toBe(ERROR_CODES.REMOTE_WORK_NOT_FOUND);
      expect(prisma.attendanceRemoteWork.delete).not.toHaveBeenCalled();
    });

    it('删除已存在的授权', async () => {
      prisma.attendanceRemoteWork.findUnique.mockResolvedValue({ id: 1 });
      prisma.attendanceRemoteWork.delete.mockResolvedValue({ id: 1 });
      await service.remove(1);
      expect(prisma.attendanceRemoteWork.delete).toHaveBeenCalledWith({ where: { id: 1 } });
    });
  });

  describe('resolveActiveGrant', () => {
    const at = new Date('2026-12-22T02:00:00.000Z');

    it('无生效授权时返回 null', async () => {
      prisma.attendanceRemoteWork.findMany.mockResolvedValue([]);
      await expect(service.resolveActiveGrant(7, 3, at)).resolves.toBeNull();
    });

    it('员工授权优先于部门授权', async () => {
      const deptGrant = { id: 2, scopeType: 'department', departmentId: 3, type: 'remote' };
      const empGrant = { id: 1, scopeType: 'employee', employeeId: 7, type: 'home' };
      prisma.attendanceRemoteWork.findMany.mockResolvedValue([deptGrant, empGrant]);

      await expect(service.resolveActiveGrant(7, 3, at)).resolves.toBe(empGrant);
      expect(prisma.attendanceRemoteWork.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'active',
            startTime: { lte: at },
            endTime: { gte: at },
            OR: [
              { scopeType: 'employee', employeeId: 7 },
              { scopeType: 'department', departmentId: 3 },
            ],
          }),
        }),
      );
    });

    it('部门授权在员工无员工级授权时生效', async () => {
      const deptGrant = { id: 2, scopeType: 'department', departmentId: 3, type: 'remote' };
      prisma.attendanceRemoteWork.findMany.mockResolvedValue([deptGrant]);
      await expect(service.resolveActiveGrant(7, 3, at)).resolves.toBe(deptGrant);
    });

    it('员工无部门时只按员工范围匹配', async () => {
      prisma.attendanceRemoteWork.findMany.mockResolvedValue([]);
      await service.resolveActiveGrant(7, null, at);
      expect(prisma.attendanceRemoteWork.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [{ scopeType: 'employee', employeeId: 7 }],
          }),
        }),
      );
    });
  });
});

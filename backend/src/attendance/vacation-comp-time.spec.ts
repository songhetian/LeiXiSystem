/** @jest-environment ./jest-utc-environment */
import { Prisma } from '@prisma/client';
import { VacationService } from './vacation.service';
import { ERROR_CODES } from '../common/error-codes';

function createMockPrisma() {
  const mockTx: any = {
    vacationBalance: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    vacationBalanceChange: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    vacationType: { findUnique: jest.fn() },
  };
  return {
    vacationBalance: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    vacationBalanceChange: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    vacationType: { findUnique: jest.fn() },
    employee: {
      findUnique: jest.fn().mockResolvedValue({
        id: 10,
        status: 'active',
        resignDate: null,
        departmentId: 5,
        hireDate: new Date('2020-01-01T00:00:00.000Z'),
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    overtimeRecord: {
      create: jest.fn().mockResolvedValue({ id: 1 }),
      findUnique: jest.fn(),
    },
    resignSettlement: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    systemSetting: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    overtimeCompensationRule: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    department: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn((fn: any) => fn(mockTx)),
    _mockTx: mockTx,
  } as any;
}

function createService(prisma: any, scope = { all: true, ids: [] as number[] }) {
  const dataScope = { visibleScope: jest.fn().mockResolvedValue(scope) };
  const lockService = {
    withLock: jest.fn((_k: string, _t: number, fn: () => Promise<unknown>) => fn()),
  };
  const service = new VacationService(
    prisma,
    dataScope as any,
    { startInstance: jest.fn(), approve: jest.fn(), reject: jest.fn() } as any,
    { createMany: jest.fn() } as any,
    lockService as any,
  );
  (service as any).__lockService = lockService;
  return service;
}

describe('VacationService · 加班规则与调休来源（ADR-0044）', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let service: VacationService;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = createService(prisma);
  });

  it('createOvertime：未传补偿方式时按员工有效规则兜底（员工级 auto_comp_time 覆盖全局 keep）', async () => {
    prisma.employee.findUnique.mockResolvedValue({
      id: 10,
      hireDate: new Date('2020-01-01T00:00:00.000Z'),
      status: 'active',
      resignDate: null,
      departmentId: 5,
    });
    prisma.employee.findMany.mockResolvedValue([{ id: 10, departmentId: 5 }]);
    prisma.overtimeCompensationRule.findMany.mockResolvedValue([
      { scope: 'employee', targetId: 10, compensationMode: 'auto_comp_time' },
    ]);

    await service.createOvertime(
      {
        employeeId: 10,
        overtimeDate: '2026-12-10',
        startTime: '2026-12-10 18:00',
        endTime: '2026-12-10 20:00',
        hours: 2,
      },
      1,
    );

    expect(prisma.overtimeRecord.create.mock.calls[0][0].data.compensation).toBe('comp_time');
  });

  it('createOvertime：离职日期之后不可申请加班', async () => {
    prisma.employee.findUnique.mockResolvedValue({
      id: 10,
      hireDate: new Date('2020-01-01T00:00:00.000Z'),
      status: 'resigned',
      resignDate: new Date('2026-12-01T00:00:00.000Z'),
      departmentId: 5,
    });

    await expect(
      service.createOvertime(
        {
          employeeId: 10,
          overtimeDate: '2026-12-10',
          startTime: '2026-12-10 18:00',
          endTime: '2026-12-10 20:00',
          hours: 2,
        },
        1,
      ),
    ).rejects.toMatchObject({ response: { code: ERROR_CODES.OVERTIME_STATUS_INVALID } });
    expect(prisma.overtimeRecord.create).not.toHaveBeenCalled();
  });

  it('grantCompTime：正数发放写入额度与 adjustment 流水（带 source）', async () => {
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalance.findUnique.mockResolvedValue(null);
    prisma._mockTx.vacationBalance.create.mockResolvedValue({ id: 11, totalDays: 0, usedDays: 0 });
    prisma._mockTx.vacationBalance.update.mockResolvedValue({ id: 11, totalDays: 1, usedDays: 0 });
    prisma._mockTx.vacationBalanceChange.create.mockResolvedValue({ id: 1 });

    await service.grantCompTime({
      employeeId: 10,
      days: 1,
      source: 'reward',
      reason: '项目奖励',
      effectiveDate: '2026-12-01',
      userId: 1,
    });

    expect(prisma._mockTx.vacationBalance.create).toHaveBeenCalled();
    const change = prisma._mockTx.vacationBalanceChange.create.mock.calls[0][0].data;
    expect(change.changeType).toBe('adjustment');
    expect(change.source).toBe('reward');
    expect(Number(change.amount)).toBe(1);
    expect(change.reason).toBe('项目奖励');
  });

  it('grantCompTime：扣减超过该来源可用余额时拒绝', async () => {
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalance.findUnique.mockResolvedValue({
      id: 11,
      totalDays: new Prisma.Decimal(2),
      usedDays: new Prisma.Decimal(0),
    });
    prisma._mockTx.vacationBalanceChange.findMany.mockResolvedValue([
      { changeType: 'conversion', amount: new Prisma.Decimal(2), source: 'overtime', referenceType: 'overtime_record' },
    ]);

    await expect(
      service.grantCompTime({
        employeeId: 10,
        days: -1,
        source: 'manual',
        reason: '冲减',
        effectiveDate: '2026-12-01',
        userId: 1,
      }),
    ).rejects.toMatchObject({ response: { code: ERROR_CODES.VACATION_BALANCE_INSUFFICIENT } });
  });

  it('grantCompTime：不允许手工指定 overtime 来源', async () => {
    await expect(
      service.grantCompTime({
        employeeId: 10,
        days: 1,
        source: 'overtime',
        reason: '手工补加班',
        userId: 1,
      }),
    ).rejects.toMatchObject({ response: { code: ERROR_CODES.PARAM_INVALID } });
  });

  it('grantCompTime：已离职员工拒绝发放/调整调休', async () => {
    prisma.employee.findUnique.mockResolvedValue({ id: 10, status: 'resigned', resignDate: null });

    await expect(
      service.grantCompTime({
        employeeId: 10,
        days: 1,
        source: 'reward',
        reason: '项目奖励',
        userId: 1,
      }),
    ).rejects.toMatchObject({ response: { code: ERROR_CODES.OVERTIME_STATUS_INVALID } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('grantCompTime：存在有效离职结算单时拒绝发放/调整调休', async () => {
    prisma.resignSettlement.findFirst.mockResolvedValue({ id: 1, employeeId: 10, voidedAt: null });

    await expect(
      service.grantCompTime({
        employeeId: 10,
        days: 1,
        source: 'reward',
        reason: '项目奖励',
        userId: 1,
      }),
    ).rejects.toMatchObject({ response: { code: ERROR_CODES.OVERTIME_STATUS_INVALID } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('grantCompTime：按员工维度加分布式锁串行化额度调整', async () => {
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalance.findUnique.mockResolvedValue(null);
    prisma._mockTx.vacationBalance.create.mockResolvedValue({ id: 11, totalDays: 0, usedDays: 0 });
    prisma._mockTx.vacationBalance.update.mockResolvedValue({ id: 11, totalDays: 1, usedDays: 0 });
    prisma._mockTx.vacationBalanceChange.create.mockResolvedValue({ id: 1 });

    await service.grantCompTime({
      employeeId: 10,
      days: 1,
      source: 'reward',
      reason: '项目奖励',
      effectiveDate: '2026-12-01',
      userId: 1,
    });

    const lockService = (service as any).__lockService;
    expect(lockService.withLock).toHaveBeenCalledWith(
      'vacation:balance:10',
      expect.any(Number),
      expect.any(Function),
    );
  });

  it('createOvertime：复职后结算单已作废（voidedAt 非空）时允许再次申请', async () => {
    prisma.resignSettlement.findFirst.mockResolvedValue(null);
    await service.createOvertime(
      {
        employeeId: 10,
        overtimeDate: '2026-12-10',
        startTime: '2026-12-10 18:00',
        endTime: '2026-12-10 20:00',
        hours: 2,
      },
      1,
    );

    expect(prisma.resignSettlement.findFirst).toHaveBeenCalledWith({
      where: { employeeId: 10, voidedAt: null },
    });
    expect(prisma.overtimeRecord.create).toHaveBeenCalled();
  });
});

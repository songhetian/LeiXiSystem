import { Prisma } from '@prisma/client';
import { ERROR_CODES } from '../common/error-codes';
import { ResignSettlementService } from './resign-settlement.service';

function createMockPrisma() {
  let createdSettlement: any = null;
  const mockTx: any = {
    resignSettlement: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }: any) => {
        createdSettlement = { id: 1, ...data };
        return createdSettlement;
      }),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        createdSettlement = { ...createdSettlement, ...data };
        return createdSettlement;
      }),
    },
    overtimeRecord: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    vacationBalance: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 10, totalDays: 0, usedDays: 0 }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    vacationBalanceChange: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
    },
    vacationType: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
  };

  return {
    employee: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    resignSettlement: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    systemSetting: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    salaryAdjustment: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    overtimeCompensationRule: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    department: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    vacationType: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    overtimeRecord: {
      // 结算会查两次：待确定（approved+pending）与未审批（pending/approving）
      findMany: jest.fn().mockImplementation(async (args: any) =>
        args?.where?.status?.in ? [] : [],
      ),
    },
    $transaction: jest.fn((fn: any) => fn(mockTx)),
    _mockTx: mockTx,
  } as any;
}

/** 设置 overtimeRecord.findMany 仅对「已批保留待选」查询返回指定记录 */
function mockPendingOvertimes(prisma: ReturnType<typeof createMockPrisma>, records: any[]) {
  prisma.overtimeRecord.findMany.mockImplementation(async (args: any) =>
    args?.where?.status?.in ? [] : records,
  );
}

const resignedEmployee = {
  id: 7,
  employeeNo: 'EMP0007',
  name: '张三',
  status: 'resigned',
  resignDate: new Date('2026-12-15T00:00:00.000Z'),
  salary: new Prisma.Decimal(21750),
  departmentId: 3,
};

describe('ResignSettlementService · 离职结算（ADR-0044）', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let service: ResignSettlementService;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new ResignSettlementService(prisma as any);
  });

  it('员工未离职时拒绝结算', async () => {
    prisma.employee.findUnique.mockResolvedValue({ ...resignedEmployee, status: 'active', resignDate: null });
    await expect(service.settle(7, 1)).rejects.toMatchObject({ response: { code: 1005 } });
  });

  it('幂等：已存在有效结算单直接返回，不重复处理', async () => {
    const existing = { id: 99, employeeId: 7, cashoutAmount: new Prisma.Decimal(0), voidedAt: null };
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    prisma.resignSettlement.findFirst.mockResolvedValue(existing);

    const result = await service.settle(7, 1);

    expect(result).toBe(existing);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('保留待选加班：默认按 resignPendingAction 转加班费，计入 overtimePayHours', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    mockPendingOvertimes(prisma, [
      { id: 11, employeeId: 7, overtimeDate: new Date('2026-12-10T00:00:00.000Z'), hours: new Prisma.Decimal(4) },
    ]);

    const result: any = await service.settle(7, 1);

    expect(prisma._mockTx.overtimeRecord.updateMany).toHaveBeenCalledWith({
      where: { id: 11, compensation: 'pending' },
      data: { compensation: 'overtime_pay' },
    });
    expect(Number(result.overtimePayHours)).toBe(4);
    expect(Number(result.cashoutDays)).toBe(0);
  });

  it('存在未审批加班（pending/approving）时阻断结算，不创建结算单', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    prisma.overtimeRecord.findMany.mockImplementation(async (args: any) =>
      args?.where?.status?.in
        ? [{ id: 21, overtimeDate: new Date('2026-12-12T00:00:00.000Z') }]
        : [],
    );

    await expect(service.settle(7, 1)).rejects.toMatchObject({
      response: { code: ERROR_CODES.OVERTIME_STATUS_INVALID },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('剩余调休按来源处理：overtime 可折现、manual 清零，并清空余额写 deduction 流水', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalanceChange.findMany.mockResolvedValue([
      { changeType: 'conversion', amount: new Prisma.Decimal(2), source: 'overtime', referenceType: 'overtime_record' },
      { changeType: 'adjustment', amount: new Prisma.Decimal(1), source: 'manual', referenceType: null },
    ]);
    prisma._mockTx.vacationBalance.findMany.mockResolvedValue([
      { id: 10, totalDays: new Prisma.Decimal(3), usedDays: new Prisma.Decimal(0) },
    ]);

    const result: any = await service.settle(7, 1);

    // 月基本工资 21750 ÷ 21.75 = 1000/天；overtime 2 天折现 = 2000
    expect(Number(result.cashoutDays)).toBe(2);
    expect(Number(result.cashoutAmount)).toBe(2000);
    expect(Number(result.clearedDays)).toBe(1);
    // 余额清零：两次扣减（overtime 2 + manual 1），总 usedDays 变为 3
    const updates = prisma._mockTx.vacationBalance.update.mock.calls;
    expect(updates).toHaveLength(2);
    expect(Number(updates[1][0].data.usedDays)).toBe(3);
    // 流水写 sourceBreakdown 且引用结算单
    const changes = prisma._mockTx.vacationBalanceChange.create.mock.calls.map((c: any) => c[0].data);
    expect(changes).toHaveLength(2);
    expect(changes[0].sourceBreakdown).toEqual({ overtime: 2 });
    expect(changes[0].reason).toBe('离职结算调休折现');
    expect(changes[1].sourceBreakdown).toEqual({ manual: 1 });
    expect(changes[1].reason).toBe('离职结算清零');
    expect(changes[0].referenceType).toBe('resign_settlement');
    expect(changes[0].referenceId).toBe(1);
  });

  it('折现系数可配置：compTimeCashoutRate=0.5 时折现金额减半', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    prisma.systemSetting.findMany.mockResolvedValue([
      { key: 'attendance.comp_time_cashout_rate', value: '0.5' },
    ]);
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalanceChange.findMany.mockResolvedValue([
      { changeType: 'conversion', amount: new Prisma.Decimal(2), source: 'overtime', referenceType: 'overtime_record' },
    ]);
    prisma._mockTx.vacationBalance.findMany.mockResolvedValue([
      { id: 10, totalDays: new Prisma.Decimal(2), usedDays: new Prisma.Decimal(0) },
    ]);

    const result: any = await service.settle(7, 1);

    expect(Number(result.cashoutAmount)).toBe(1000);
  });

  it('折现基数使用离职月生效薪资（salaryAdjustments 优先于员工当前薪资）', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    // 离职月（2026-12）生效薪资 43500 → 2000/天，2 天 = 4000（而非当前薪资 21750 → 2000）
    prisma.salaryAdjustment.findFirst.mockResolvedValue({
      amount: new Prisma.Decimal(43500),
      effectiveMonth: '2026-12',
    });
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalanceChange.findMany.mockResolvedValue([
      { changeType: 'conversion', amount: new Prisma.Decimal(2), source: 'overtime', referenceType: 'overtime_record' },
    ]);
    prisma._mockTx.vacationBalance.findMany.mockResolvedValue([
      { id: 10, totalDays: new Prisma.Decimal(2), usedDays: new Prisma.Decimal(0) },
    ]);

    const result: any = await service.settle(7, 1);

    expect(prisma.salaryAdjustment.findFirst).toHaveBeenCalledWith({
      where: { employeeId: 7, effectiveMonth: { lte: '2026-12' } },
      orderBy: [{ effectiveMonth: 'desc' }, { createdAt: 'desc' }],
    });
    expect(Number(result.cashoutAmount)).toBe(4000);
  });

  it('跨年多余额行清零：按年/月顺序跨行扣减并写正确前后余额', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    prisma.vacationType.findUnique.mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null });
    prisma._mockTx.vacationBalanceChange.findMany.mockResolvedValue([
      { changeType: 'conversion', amount: new Prisma.Decimal(2), source: 'overtime', referenceType: 'overtime_record' },
      { changeType: 'adjustment', amount: new Prisma.Decimal(1), source: 'manual', referenceType: null },
    ]);
    // 2025 年剩余 1 天 + 2026 年剩余 2 天，共 3 天
    prisma._mockTx.vacationBalance.findMany.mockResolvedValue([
      { id: 10, totalDays: new Prisma.Decimal(1), usedDays: new Prisma.Decimal(0) },
      { id: 11, totalDays: new Prisma.Decimal(2), usedDays: new Prisma.Decimal(0) },
    ]);

    const result: any = await service.settle(7, 1);

    expect(Number(result.cashoutDays)).toBe(2);
    expect(Number(result.cashoutAmount)).toBe(2000);
    expect(Number(result.clearedDays)).toBe(1);

    const updates = prisma._mockTx.vacationBalance.update.mock.calls;
    // overtime 2 天：先扣 2025 的 1 天，再扣 2026 的 1 天；manual 1 天再扣 2026 剩余 1 天
    expect(updates.map((c: any) => ({ id: c[0].where.id, used: Number(c[0].data.usedDays) }))).toEqual([
      { id: 10, used: 1 },
      { id: 11, used: 1 },
      { id: 11, used: 2 },
    ]);

    const changes = prisma._mockTx.vacationBalanceChange.create.mock.calls.map((c: any) => c[0].data);
    expect(changes.map((c: any) => ({ before: Number(c.balanceBefore), after: Number(c.balanceAfter) }))).toEqual([
      { before: 1, after: 0 },
      { before: 2, after: 1 },
      { before: 1, after: 0 },
    ]);
    expect(changes[0].sourceBreakdown).toEqual({ overtime: 1 });
    expect(changes[1].sourceBreakdown).toEqual({ overtime: 1 });
    expect(changes[2].sourceBreakdown).toEqual({ manual: 1 });
  });

  it('复职作废有效结算单：写 voidedAt/voidedBy 并保留记录', async () => {
    prisma.resignSettlement.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.voidActiveForRehire(7, 9);

    expect(result).toEqual({ voided: 1 });
    const args = prisma.resignSettlement.updateMany.mock.calls[0][0];
    expect(args.where).toEqual({ employeeId: 7, voidedAt: null });
    expect(args.data.voidedBy).toBe(9);
    expect(args.data.voidedAt).toBeInstanceOf(Date);
  });

  it('查询接口返回员工与有效结算单', async () => {
    prisma.employee.findUnique.mockResolvedValue(resignedEmployee);
    prisma.resignSettlement.findFirst.mockResolvedValue({ id: 1, employeeId: 7, voidedAt: null });

    const data = await service.get(7);

    expect(data.employee.id).toBe(7);
    expect(data.settlement).toEqual({ id: 1, employeeId: 7, voidedAt: null });
  });
});

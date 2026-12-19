import { Prisma } from '@prisma/client';
import { AttendanceMonthlyService } from './attendance-monthly.service';

function createMockPrisma() {
  return {
    vacationType: {
      findUnique: jest.fn().mockResolvedValue({ id: 5, code: 'compensatory', monthlyDays: null }),
    },
    overtimeRecord: { findMany: jest.fn().mockResolvedValue([]) },
    leaveRecord: { findMany: jest.fn().mockResolvedValue([]) },
    vacationBalanceChange: { findMany: jest.fn().mockResolvedValue([]) },
    employee: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  } as any;
}

describe('AttendanceMonthlyService · 调休分来源余额（ADR-0044）', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let service: AttendanceMonthlyService;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new AttendanceMonthlyService(
      prisma,
      { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) } as any,
      { emit: jest.fn() } as any,
      { withLock: jest.fn((_k: string, _t: number, fn: () => Promise<unknown>) => fn()) } as any,
    );
  });

  it('有来源流水时按 source/sourceBreakdown 聚合，并返回 total 与 bySource', async () => {
    prisma.vacationBalanceChange.findMany.mockResolvedValue([
      { changeType: 'conversion', amount: new Prisma.Decimal(2), source: 'overtime', referenceType: 'overtime_record' },
      { changeType: 'adjustment', amount: new Prisma.Decimal(1), source: 'manual', referenceType: null },
      {
        changeType: 'deduction',
        amount: new Prisma.Decimal(0.5),
        source: null,
        sourceBreakdown: { overtime: 0.5 },
        referenceType: 'leave_record',
      },
    ]);

    const data = await service.compTimeBalance({ employeeId: 3, userId: 9 });

    // 总天数 3 − 0.5 = 2.5 天 = 20 小时
    expect(data.accruedHours).toBe(24);
    expect(data.usedHours).toBe(4);
    expect(data.balanceHours).toBe(20);
    const bySource = Object.fromEntries((data.bySource ?? []).map((b) => [b.source, b]));
    expect(bySource.overtime).toMatchObject({ accruedDays: 2, usedDays: 0.5, balanceDays: 1.5 });
    expect(bySource.manual).toMatchObject({ accruedDays: 1, usedDays: 0, balanceDays: 1 });
  });

  it('历史数据无来源流水时回退旧推导口径，全部归入 overtime', async () => {
    prisma.overtimeRecord.findMany.mockResolvedValue([
      { hours: new Prisma.Decimal(8), overtimeDate: new Date('2026-11-01T00:00:00.000Z') },
    ]);
    prisma.leaveRecord.findMany.mockResolvedValue([
      { days: new Prisma.Decimal(0.5), startDate: new Date('2026-11-02T00:00:00.000Z'), vacationType: { name: '调休' } },
    ]);

    const data = await service.compTimeBalance({ employeeId: 3, userId: 9 });

    expect(data.balanceHours).toBe(4);
    const bySource = Object.fromEntries((data.bySource ?? []).map((b) => [b.source, b]));
    expect(bySource.overtime).toMatchObject({ accruedDays: 1, usedDays: 0.5, balanceDays: 0.5 });
    expect(bySource.manual.balanceDays).toBe(0);
  });
});

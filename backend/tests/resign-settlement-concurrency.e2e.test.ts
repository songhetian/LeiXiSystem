// ADR-0044 离职结算并发冲突 e2e（真实 MySQL）
// 运行：cd backend && npx dotenv -e ../.env -- npx jest --config jest.e2e.config.js --runInBand tests/resign-settlement-concurrency.e2e.test.ts
import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals';
import { Prisma, PrismaClient } from '@prisma/client';
import { ResignSettlementService } from '../src/employees/resign-settlement.service';

const prisma = new PrismaClient();
const service = new ResignSettlementService(prisma as any);

const TEST_SETTING_KEYS = [
  'attendance.overtime_compensation_mode',
  'attendance.overtime_keep_expire_action',
  'attendance.resign_pending_action',
  'attendance.comp_time_cashout_rate',
  'attendance.comp_time_cashable_sources',
];

interface Fixture {
  departmentId: number;
  employeeId: number;
  overtimeId?: number;
}

describe('ADR-0044 离职结算并发冲突（真实数据库）', () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const fixtures: Fixture[] = [];
  let vacationTypeId: number | null = null;
  let createdVacationType = false;
  let originalSettings: Array<{
    group: string;
    key: string;
    value: string;
    label: string | null;
    description: string | null;
    isPublic: boolean;
    updatedBy: number | null;
  }> = [];

  beforeAll(async () => {
    // 快照并固定本次测试依赖的全局设置，避免本机其它配置干扰
    originalSettings = await prisma.systemSetting.findMany({
      where: { key: { in: TEST_SETTING_KEYS } },
      select: {
        group: true,
        key: true,
        value: true,
        label: true,
        description: true,
        isPublic: true,
        updatedBy: true,
      },
    });

    const desired: Array<{ key: string; value: string }> = [
      { key: 'attendance.overtime_compensation_mode', value: 'keep' },
      { key: 'attendance.overtime_keep_expire_action', value: 'comp_time' },
      { key: 'attendance.resign_pending_action', value: 'overtime_pay' },
      { key: 'attendance.comp_time_cashout_rate', value: '1' },
      { key: 'attendance.comp_time_cashable_sources', value: 'overtime' },
    ];
    for (const item of desired) {
      await prisma.systemSetting.upsert({
        where: { key: item.key },
        create: { group: 'attendance', key: item.key, value: item.value, isPublic: false },
        update: { value: item.value },
      });
    }

    const existingType = await prisma.vacationType.findUnique({ where: { code: 'compensatory' } });
    if (existingType) {
      vacationTypeId = existingType.id;
    } else {
      const created = await prisma.vacationType.create({
        data: { code: 'compensatory', name: '调休', isPaid: true, countsAsCompTime: true },
      });
      vacationTypeId = created.id;
      createdVacationType = true;
    }
  });

  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop()!;
      await prisma.vacationBalanceChange.deleteMany({ where: { employeeId: fixture.employeeId } });
      await prisma.vacationBalance.deleteMany({ where: { employeeId: fixture.employeeId } });
      await prisma.resignSettlement.deleteMany({ where: { employeeId: fixture.employeeId } });
      await prisma.overtimeRecord.deleteMany({ where: { employeeId: fixture.employeeId } });
      await prisma.employee.deleteMany({ where: { id: fixture.employeeId } });
      await prisma.department.deleteMany({ where: { id: fixture.departmentId } });
    }
  });

  afterAll(async () => {
    // 还原全局设置：原先存在则恢复原值，原先不存在则删除
    const originalKeys = new Set(originalSettings.map((s) => s.key));
    for (const row of originalSettings) {
      await prisma.systemSetting.upsert({
        where: { key: row.key },
        create: row,
        update: {
          group: row.group,
          value: row.value,
          label: row.label,
          description: row.description,
          isPublic: row.isPublic,
          updatedBy: row.updatedBy,
        },
      });
    }
    for (const key of TEST_SETTING_KEYS) {
      if (!originalKeys.has(key)) {
        await prisma.systemSetting.deleteMany({ where: { key } });
      }
    }
    if (createdVacationType && vacationTypeId) {
      await prisma.vacationType.deleteMany({ where: { id: vacationTypeId } });
    }
    await prisma.$disconnect();
  });

  async function createResignedEmployee(salary = 21750) {
    const dept = await prisma.department.create({
      data: { name: `并发结算部门_${suffix}_${fixtures.length}` },
    });
    const emp = await prisma.employee.create({
      data: {
        name: `并发结算员工_${suffix}_${fixtures.length}`,
        employeeNo: `CON${suffix.slice(-10)}${fixtures.length}`,
        departmentId: dept.id,
        hireDate: new Date('2024-01-01T00:00:00.000Z'),
        status: 'resigned',
        resignDate: new Date('2026-12-15T00:00:00.000Z'),
        salary: new Prisma.Decimal(salary),
      },
    });
    const fixture: Fixture = { departmentId: dept.id, employeeId: emp.id };
    fixtures.push(fixture);
    return fixture;
  }

  it('并发触发结算（保留待选转加班费 + 调休折现/清零）：仅生成一张结算单且不重复扣减', async () => {
    const fixture = await createResignedEmployee();

    const overtime = await prisma.overtimeRecord.create({
      data: {
        employeeId: fixture.employeeId,
        overtimeDate: new Date('2026-12-10T00:00:00.000Z'),
        startTime: new Date('2026-12-10T10:00:00.000Z'),
        endTime: new Date('2026-12-10T14:00:00.000Z'),
        hours: new Prisma.Decimal(4),
        compensation: 'pending',
        status: 'approved',
      },
    });
    fixture.overtimeId = overtime.id;

    const balance = await prisma.vacationBalance.create({
      data: {
        employeeId: fixture.employeeId,
        vacationTypeId: vacationTypeId!,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(3),
        usedDays: new Prisma.Decimal(0),
      },
    });
    await prisma.vacationBalanceChange.createMany({
      data: [
        {
          employeeId: fixture.employeeId,
          balanceId: balance.id,
          changeType: 'conversion',
          amount: new Prisma.Decimal(2),
          balanceBefore: new Prisma.Decimal(0),
          balanceAfter: new Prisma.Decimal(2),
          reason: '加班转调休',
          source: 'overtime',
          referenceType: 'overtime_record',
        },
        {
          employeeId: fixture.employeeId,
          balanceId: balance.id,
          changeType: 'adjustment',
          amount: new Prisma.Decimal(1),
          balanceBefore: new Prisma.Decimal(2),
          balanceAfter: new Prisma.Decimal(3),
          reason: '手工发放',
          source: 'manual',
        },
      ],
    });

    // 并发触发两次结算（模拟离职审批事件重投 / HR 重复点击）
    const results = await Promise.all([
      service.settle(fixture.employeeId, 1),
      service.settle(fixture.employeeId, 2),
    ]);

    // 两次均返回同一张结算单，数据库仅一条记录
    expect(results[0].id).toBe(results[1].id);
    const settlements = await prisma.resignSettlement.findMany({
      where: { employeeId: fixture.employeeId },
    });
    expect(settlements).toHaveLength(1);
    const settlement = settlements[0];
    expect(Number(settlement.overtimePayHours)).toBe(4);
    expect(Number(settlement.cashoutDays)).toBe(2);
    expect(Number(settlement.cashoutAmount)).toBe(2000);
    expect(Number(settlement.clearedDays)).toBe(1);

    // 保留待选加班只被转换一次
    const overtimeAfter = await prisma.overtimeRecord.findUniqueOrThrow({
      where: { id: overtime.id },
    });
    expect(overtimeAfter.compensation).toBe('overtime_pay');

    // 余额只被清零一次：usedDays = 3（不是 6）
    const balanceAfter = await prisma.vacationBalance.findUniqueOrThrow({
      where: { id: balance.id },
    });
    expect(Number(balanceAfter.totalDays)).toBe(3);
    expect(Number(balanceAfter.usedDays)).toBe(3);

    // 结算清零流水只有 2 条（overtime 2 + manual 1），无重复
    const deductionChanges = await prisma.vacationBalanceChange.findMany({
      where: {
        employeeId: fixture.employeeId,
        referenceType: 'resign_settlement',
      },
    });
    expect(deductionChanges).toHaveLength(2);
    const sumDeducted = deductionChanges.reduce((sum, c) => sum + Number(c.amount), 0);
    expect(sumDeducted).toBe(3);

    // 再次顺序调用仍幂等返回同一张结算单
    const again = await service.settle(fixture.employeeId, 3);
    expect(again.id).toBe(settlement.id);
    expect(await prisma.resignSettlement.count({ where: { employeeId: fixture.employeeId } })).toBe(1);
  });

  it('并发触发结算（保留待选转调休）：isCompensated 令牌防重复入账，折现按单次入账计算', async () => {
    // 本用例把「离职时保留待选默认处理」改为转调休
    await prisma.systemSetting.upsert({
      where: { key: 'attendance.resign_pending_action' },
      create: {
        group: 'attendance',
        key: 'attendance.resign_pending_action',
        value: 'comp_time',
        isPublic: false,
      },
      update: { value: 'comp_time' },
    });

    const fixture = await createResignedEmployee();

    const overtime = await prisma.overtimeRecord.create({
      data: {
        employeeId: fixture.employeeId,
        overtimeDate: new Date('2026-12-10T00:00:00.000Z'),
        startTime: new Date('2026-12-10T10:00:00.000Z'),
        endTime: new Date('2026-12-10T18:00:00.000Z'),
        hours: new Prisma.Decimal(8),
        compensation: 'pending',
        status: 'approved',
      },
    });
    fixture.overtimeId = overtime.id;

    // 初始手工调休 1 天（不可折现），用于验证与转调休入账叠加后的处理
    const balance = await prisma.vacationBalance.create({
      data: {
        employeeId: fixture.employeeId,
        vacationTypeId: vacationTypeId!,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(1),
        usedDays: new Prisma.Decimal(0),
      },
    });
    await prisma.vacationBalanceChange.create({
      data: {
        employeeId: fixture.employeeId,
        balanceId: balance.id,
        changeType: 'adjustment',
        amount: new Prisma.Decimal(1),
        balanceBefore: new Prisma.Decimal(0),
        balanceAfter: new Prisma.Decimal(1),
        reason: '手工发放',
        source: 'manual',
      },
    });

    const results = await Promise.all([
      service.settle(fixture.employeeId, 1),
      service.settle(fixture.employeeId, 2),
    ]);

    expect(results[0].id).toBe(results[1].id);
    const settlements = await prisma.resignSettlement.findMany({
      where: { employeeId: fixture.employeeId },
    });
    expect(settlements).toHaveLength(1);
    const settlement = settlements[0];
    // 8 小时 = 1 天转调休 → overtime 来源 1 天可折现 1000 元；manual 1 天清零
    expect(Number(settlement.cashoutDays)).toBe(1);
    expect(Number(settlement.cashoutAmount)).toBe(1000);
    expect(Number(settlement.clearedDays)).toBe(1);

    const overtimeAfter = await prisma.overtimeRecord.findUniqueOrThrow({
      where: { id: overtime.id },
    });
    expect(overtimeAfter.compensation).toBe('comp_time');
    expect(overtimeAfter.isCompensated).toBe(true);

    // 只产生一条转调休入账流水（未重复入账）
    const conversionChanges = await prisma.vacationBalanceChange.findMany({
      where: {
        employeeId: fixture.employeeId,
        changeType: 'conversion',
        referenceType: 'overtime_record',
        referenceId: overtime.id,
      },
    });
    expect(conversionChanges).toHaveLength(1);
    expect(Number(conversionChanges[0].amount)).toBe(1);
    expect(conversionChanges[0].source).toBe('overtime');

    // 总余额 2 天全部清零
    const balanceAfter = await prisma.vacationBalance.findUniqueOrThrow({
      where: { id: balance.id },
    });
    expect(Number(balanceAfter.totalDays)).toBe(2);
    expect(Number(balanceAfter.usedDays)).toBe(2);

    // 还原全局设置，避免影响下一个用例/其它测试
    await prisma.systemSetting.upsert({
      where: { key: 'attendance.resign_pending_action' },
      create: {
        group: 'attendance',
        key: 'attendance.resign_pending_action',
        value: 'overtime_pay',
        isPublic: false,
      },
      update: { value: 'overtime_pay' },
    });
  });

  it('跨年多余额行清零：按年份顺序跨行扣减并保留正确前后余额', async () => {
    const fixture = await createResignedEmployee();

    const balance2025 = await prisma.vacationBalance.create({
      data: {
        employeeId: fixture.employeeId,
        vacationTypeId: vacationTypeId!,
        year: 2025,
        month: 0,
        totalDays: new Prisma.Decimal(1),
        usedDays: new Prisma.Decimal(0),
      },
    });
    const balance2026 = await prisma.vacationBalance.create({
      data: {
        employeeId: fixture.employeeId,
        vacationTypeId: vacationTypeId!,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(2),
        usedDays: new Prisma.Decimal(0),
      },
    });
    await prisma.vacationBalanceChange.createMany({
      data: [
        {
          employeeId: fixture.employeeId,
          balanceId: balance2025.id,
          changeType: 'conversion',
          amount: new Prisma.Decimal(2),
          balanceBefore: new Prisma.Decimal(0),
          balanceAfter: new Prisma.Decimal(2),
          reason: '加班转调休',
          source: 'overtime',
          referenceType: 'overtime_record',
        },
        {
          employeeId: fixture.employeeId,
          balanceId: balance2026.id,
          changeType: 'adjustment',
          amount: new Prisma.Decimal(1),
          balanceBefore: new Prisma.Decimal(0),
          balanceAfter: new Prisma.Decimal(1),
          reason: '手工发放',
          source: 'manual',
        },
      ],
    });

    const settlement = await service.settle(fixture.employeeId, 1);

    expect(Number(settlement.cashoutDays)).toBe(2);
    expect(Number(settlement.cashoutAmount)).toBe(2000);
    expect(Number(settlement.clearedDays)).toBe(1);

    const after2025 = await prisma.vacationBalance.findUniqueOrThrow({ where: { id: balance2025.id } });
    const after2026 = await prisma.vacationBalance.findUniqueOrThrow({ where: { id: balance2026.id } });
    expect(Number(after2025.usedDays)).toBe(1);
    expect(Number(after2026.usedDays)).toBe(2);

    const changes = await prisma.vacationBalanceChange.findMany({
      where: { employeeId: fixture.employeeId, referenceType: 'resign_settlement' },
      orderBy: { id: 'asc' },
    });
    expect(changes).toHaveLength(3);
    expect(changes.reduce((sum, c) => sum + Number(c.amount), 0)).toBe(3);
    expect(changes.map((c) => Number(c.balanceBefore))).toEqual([1, 2, 1]);
    expect(changes.map((c) => Number(c.balanceAfter))).toEqual([0, 1, 0]);
  });
});

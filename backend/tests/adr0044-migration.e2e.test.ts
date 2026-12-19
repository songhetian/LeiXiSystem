// ADR-0044 真实数据库迁移校验 e2e
// 运行：cd backend && npx dotenv -e ../.env -- npx jest --config jest.e2e.config.js --runInBand tests/adr0044-migration.e2e.test.ts
import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const MIGRATION_NAME = '20261217120000_overtime_rules_comp_time_ledger_resign_settlement';

describe('ADR-0044 真实数据库迁移校验', () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  let departmentId: number | null = null;
  let employeeId: number | null = null;
  let vacationTypeId: number | null = null;
  let createdVacationType = false;

  beforeAll(async () => {
    const dept = await prisma.department.create({ data: { name: `迁移校验部门_${suffix}` } });
    departmentId = dept.id;
    const emp = await prisma.employee.create({
      data: {
        name: `迁移校验员工_${suffix}`,
        employeeNo: `MIG${suffix.slice(-12)}`,
        departmentId: dept.id,
        hireDate: new Date('2024-01-01T00:00:00.000Z'),
        status: 'active',
        salary: new Prisma.Decimal(5000),
      },
    });
    employeeId = emp.id;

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

  afterAll(async () => {
    if (employeeId) {
      await prisma.vacationBalanceChange.deleteMany({ where: { employeeId } });
      await prisma.vacationBalance.deleteMany({ where: { employeeId } });
      await prisma.resignSettlement.deleteMany({ where: { employeeId } });
      await prisma.overtimeCompensationRule.deleteMany({
        where: { OR: [{ scope: 'employee', targetId: employeeId }, { scope: 'department', targetId: departmentId ?? -1 }] },
      });
      await prisma.employee.deleteMany({ where: { id: employeeId } });
    }
    if (departmentId) {
      await prisma.department.deleteMany({ where: { id: departmentId } });
    }
    if (createdVacationType && vacationTypeId) {
      await prisma.vacationType.deleteMany({ where: { id: vacationTypeId } });
    }
    await prisma.$disconnect();
  });

  it('迁移记录已写入 _prisma_migrations 且执行成功', async () => {
    const rows = await prisma.$queryRaw<
      Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>
    >`
      SELECT migration_name, finished_at, rolled_back_at
      FROM _prisma_migrations
      WHERE migration_name = ${MIGRATION_NAME}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0].finished_at).not.toBeNull();
    expect(rows[0].rolled_back_at).toBeNull();
  });

  it('新增表 overtime_compensation_rules / resign_settlements 存在', async () => {
    const rows = await prisma.$queryRaw<Array<{ tableName: string }>>`
      SELECT TABLE_NAME AS tableName
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN ('overtime_compensation_rules', 'resign_settlements')
    `;
    expect(rows.map((r) => r.tableName).sort()).toEqual([
      'overtime_compensation_rules',
      'resign_settlements',
    ]);
  });

  it('vacation_balance_changes 已新增 source 与 source_breakdown 列', async () => {
    const rows = await prisma.$queryRaw<
      Array<{ columnName: string; dataType: string; isNullable: string }>
    >`
      SELECT COLUMN_NAME AS columnName, DATA_TYPE AS dataType, IS_NULLABLE AS isNullable
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'vacation_balance_changes'
        AND COLUMN_NAME IN ('source', 'source_breakdown')
      ORDER BY COLUMN_NAME
    `;
    expect(rows).toEqual([
      { columnName: 'source', dataType: 'varchar', isNullable: 'YES' },
      { columnName: 'source_breakdown', dataType: 'json', isNullable: 'YES' },
    ]);
  });

  it('overtime_compensation_rules 字段类型与可空性符合设计（倍率 decimal(5,2) 可空）', async () => {
    const rows = await prisma.$queryRaw<
      Array<{
        columnName: string;
        dataType: string;
        numericPrecision: number | bigint | null;
        numericScale: number | bigint | null;
        isNullable: string;
      }>
    >`
      SELECT COLUMN_NAME AS columnName,
             DATA_TYPE AS dataType,
             NUMERIC_PRECISION AS numericPrecision,
             NUMERIC_SCALE AS numericScale,
             IS_NULLABLE AS isNullable
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'overtime_compensation_rules'
        AND COLUMN_NAME IN ('scope', 'target_id', 'compensation_mode', 'overtime_rate', 'weekday_rate', 'weekend_rate', 'holiday_rate')
      ORDER BY COLUMN_NAME
    `;
    const byName = Object.fromEntries(rows.map((r) => [r.columnName, r]));
    expect(byName.scope).toMatchObject({ dataType: 'varchar', isNullable: 'NO' });
    expect(byName.target_id).toMatchObject({ dataType: 'int', isNullable: 'NO' });
    expect(byName.compensation_mode).toMatchObject({ dataType: 'varchar', isNullable: 'YES' });
    expect(byName.overtime_rate).toMatchObject({ dataType: 'decimal', isNullable: 'YES' });
    expect(Number(byName.overtime_rate.numericPrecision)).toBe(5);
    expect(Number(byName.overtime_rate.numericScale)).toBe(2);
    expect(byName.weekday_rate.isNullable).toBe('YES');
    expect(byName.weekend_rate.isNullable).toBe('YES');
    expect(byName.holiday_rate.isNullable).toBe('YES');
  });

  it('resign_settlements 已新增作废字段，唯一约束为 (employee_id, resign_date)', async () => {
    const columns = await prisma.$queryRaw<
      Array<{ columnName: string; isNullable: string }>
    >`
      SELECT COLUMN_NAME AS columnName, IS_NULLABLE AS isNullable
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'resign_settlements'
        AND COLUMN_NAME IN ('voided_at', 'voided_by')
      ORDER BY COLUMN_NAME
    `;
    expect(columns).toEqual([
      { columnName: 'voided_at', isNullable: 'YES' },
      { columnName: 'voided_by', isNullable: 'YES' },
    ]);
  });

  it('唯一约束生效：overtime_compensation_rules(scope,target_id) 与 resign_settlements(employee_id,resign_date)', async () => {
    const ruleIndexes = await prisma.$queryRaw<
      Array<{ indexName: string; nonUnique: number | bigint; cols: string }>
    >`
      SELECT INDEX_NAME AS indexName,
             NON_UNIQUE AS nonUnique,
             GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'overtime_compensation_rules'
      GROUP BY INDEX_NAME, NON_UNIQUE
    `;
    expect(
      ruleIndexes.some(
        (idx) => Number(idx.nonUnique) === 0 && idx.cols === 'scope,target_id',
      ),
    ).toBe(true);

    const settlementIndexes = await prisma.$queryRaw<
      Array<{ indexName: string; nonUnique: number | bigint; cols: string }>
    >`
      SELECT INDEX_NAME AS indexName,
             NON_UNIQUE AS nonUnique,
             GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'resign_settlements'
      GROUP BY INDEX_NAME, NON_UNIQUE
    `;
    expect(
      settlementIndexes.some(
        (idx) => Number(idx.nonUnique) === 0 && idx.cols === 'employee_id,resign_date',
      ),
    ).toBe(true);
  });

  it('Prisma 读写真实表：规则 Decimal、来源拆分明细 JSON、结算单唯一冲突均正常', async () => {
    // 1. 规则表：Decimal 精度与 upsert 唯一键
    const rule = await prisma.overtimeCompensationRule.create({
      data: {
        scope: 'department',
        targetId: departmentId!,
        compensationMode: 'auto_overtime_pay',
        overtimeRate: new Prisma.Decimal('2.5'),
        weekdayRate: new Prisma.Decimal('1.25'),
        remark: '迁移校验规则',
      },
    });
    expect(Number(rule.overtimeRate)).toBe(2.5);
    expect(Number(rule.weekdayRate)).toBe(1.25);
    expect(rule.weekendRate).toBeNull();

    const updated = await prisma.overtimeCompensationRule.upsert({
      where: { scope_targetId: { scope: 'department', targetId: departmentId! } },
      create: { scope: 'department', targetId: departmentId!, overtimeRate: new Prisma.Decimal(1) },
      update: { overtimeRate: new Prisma.Decimal('3.00'), weekendRate: null },
    });
    expect(Number(updated.overtimeRate)).toBe(3);

    // 2. 流水表：source 与 sourceBreakdown JSON 往返
    const balance = await prisma.vacationBalance.create({
      data: {
        employeeId: employeeId!,
        vacationTypeId: vacationTypeId!,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(2),
        usedDays: new Prisma.Decimal(0),
      },
    });
    const breakdown = { overtime: 1.5, manual: 0.5 };
    const change = await prisma.vacationBalanceChange.create({
      data: {
        employeeId: employeeId!,
        balanceId: balance.id,
        changeType: 'deduction',
        amount: new Prisma.Decimal(2),
        balanceBefore: new Prisma.Decimal(2),
        balanceAfter: new Prisma.Decimal(0),
        reason: '迁移校验流水',
        source: 'overtime',
        sourceBreakdown: breakdown,
        referenceType: 'migration_check',
      },
    });
    const reloaded = await prisma.vacationBalanceChange.findUniqueOrThrow({
      where: { id: change.id },
    });
    expect(reloaded.source).toBe('overtime');
    expect(reloaded.sourceBreakdown).toEqual(breakdown);

    // 3. 结算单：employeeId 唯一冲突（幂等约束的真实数据库兜底）
    const settlement = await prisma.resignSettlement.create({
      data: {
        employeeId: employeeId!,
        resignDate: new Date('2026-12-15T00:00:00.000Z'),
        overtimePayHours: new Prisma.Decimal(4),
        cashoutDays: new Prisma.Decimal(2),
        cashoutAmount: new Prisma.Decimal(2000),
        clearedDays: new Prisma.Decimal(1),
        detail: { sources: [{ source: 'overtime', balanceDays: 2 }] },
      },
    });
    expect(Number(settlement.cashoutAmount)).toBe(2000);
    await expect(
      prisma.resignSettlement.create({
        data: {
          employeeId: employeeId!,
          resignDate: new Date('2026-12-15T00:00:00.000Z'),
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});

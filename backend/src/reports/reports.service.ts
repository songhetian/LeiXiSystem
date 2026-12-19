import { Injectable, BadRequestException, Logger, OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { RedisService } from '../common/redis/redis.service';
import { Prisma, ExportTaskStatus, ProbationStatus, EmployeeStatus } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { join } from 'path';
import { mkdir, writeFile, unlink } from 'fs/promises';
import { calculateTenure, formatAvgTenure, beijingDateRangeFilter, monthRangeUtc } from '../common/date.util';
import { createHash } from 'crypto';
import { ERROR_CODES } from '../common/error-codes';
import { errorMessage } from '../common/error.util';
import { getPeriodKey, type GroupByPeriod } from './period-key';

/** 导出任务派发轮询间隔（ms）：补偿进程重启前未完成 / 等待重试的任务 */
const EXPORT_DISPATCH_INTERVAL_MS = 30_000;
/** 导出文件保留天数（超期任务连同文件一起清理，避免 exports 目录无限增长） */
const EXPORT_RETENTION_DAYS = 7;

const REPORT_CACHE_TTL = {
  employeeStructure: 600,
  hiringTrend: 600,
  probationPassRate: 600,
  laborCost: 300,
  attendanceMonthly: 300,
  attendanceAbnormal: 300,
  approvalEfficiency: 300,
};

@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly logger = new Logger(ReportsService.name);
  /** 进程内正在处理的导出任务 id，避免即时触发与轮询重复执行同一任务 */
  private readonly inFlightExportTasks = new Set<number>();

  constructor(
    private prisma: PrismaService,
    private dataScope: DataScopeService,
    private redis: RedisService,
  ) {}

  /** 启动时恢复未完成的导出任务（pending / 进程崩溃遗留的 processing） */
  onModuleInit() {
    void this.dispatchPendingExportTasks();
  }

  /**
   * 定时扫描未完成导出任务并派发：替代进程内 setTimeout 重试，
   * 进程重启后仍能继续执行排队中 / 待重试的任务。
   */
  @Interval(EXPORT_DISPATCH_INTERVAL_MS)
  async dispatchPendingExportTasks(): Promise<number> {
    let tasks: Array<{ id: number; createdBy: number }> = [];
    try {
      tasks = await this.prisma.exportTask.findMany({
        where: { status: { in: [ExportTaskStatus.pending, ExportTaskStatus.processing] } },
        orderBy: { id: 'asc' },
        take: 20,
        select: { id: true, createdBy: true },
      });
    } catch (e) {
      this.logger.warn(`扫描未完成导出任务失败: ${errorMessage(e)}`);
      return 0;
    }
    let dispatched = 0;
    for (const task of tasks ?? []) {
      if (this.inFlightExportTasks.has(task.id)) continue;
      dispatched++;
      setImmediate(() => {
        void this.processExportTask(task.id, task.createdBy).catch(() => {});
      });
    }
    return dispatched;
  }

  /** 清理过期导出任务及其磁盘文件（定时执行，避免 exports 目录与任务表无限增长） */
  @Interval(6 * 60 * 60 * 1000)
  async cleanupExpiredExports(retentionDays: number = EXPORT_RETENTION_DAYS): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const expired = await this.prisma.exportTask.findMany({
      where: {
        status: { in: [ExportTaskStatus.completed, ExportTaskStatus.failed] },
        createdAt: { lt: cutoff },
      },
      select: { id: true, filePath: true },
      take: 200,
    });
    if (!expired || expired.length === 0) return 0;
    for (const task of expired) {
      if (task.filePath) {
        await unlink(task.filePath).catch(() => {});
      }
    }
    const result = await this.prisma.exportTask.deleteMany({
      where: { id: { in: expired.map((t) => t.id) } },
    });
    return result?.count ?? 0;
  }

  private generateCacheKey(reportName: string, params: Record<string, any>): string {
    const sorted = Object.keys(params)
      .sort()
      .reduce((acc, key) => {
        acc[key] = params[key];
        return acc;
      }, {} as Record<string, any>);
    const hash = createHash('md5').update(JSON.stringify(sorted)).digest('hex');
    return `report:${reportName}:${hash}`;
  }

  private async getCache<T>(key: string): Promise<T | null> {
    if (!this.redis.isEnabled) return null;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        return JSON.parse(cached) as T;
      }
      return null;
    } catch (e) {
      this.logger.warn(`读取缓存失败 [${key}]: ${errorMessage(e)}`);
      return null;
    }
  }

  private async setCache(key: string, value: any, ttlSeconds: number): Promise<void> {
    if (!this.redis.isEnabled) return;
    try {
      await this.redis.set(key, JSON.stringify(value), ttlSeconds);
    } catch (e) {
      this.logger.warn(`写入缓存失败 [${key}]: ${errorMessage(e)}`);
    }
  }

  async clearReportCache(pattern: string): Promise<void> {
    if (!this.redis.isEnabled) return;
    try {
      const client = this.redis.getClient();
      // ioredis 的 keyPrefix 只作用于「参数是 key」的命令：KEYS 的入参是匹配模式，
      // 不会被自动加前缀（必须手动拼）；而 KEYS 返回的是带前缀的真实 key，直接交给
      // DEL 会被再加一层前缀，导致一条都删不掉（日志却打印成功）。这里显式拼/剥前缀。
      const keys = await client.keys(this.redis.keyPrefix + pattern);
      if (keys.length === 0) return;
      const logical = keys.map((k) => (k.startsWith(this.redis.keyPrefix) ? k.slice(this.redis.keyPrefix.length) : k));
      const removed = await client.del(...logical);
      this.logger.log(`清除报表缓存: ${removed} 个 key`);
    } catch (e) {
      this.logger.warn(`清除缓存失败: ${errorMessage(e)}`);
    }
  }

  async attendanceMonthly(params: { month: string; userId: number; departmentId?: number }) {
    const cacheKey = this.generateCacheKey('attendance-monthly', params);
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const { month, userId, departmentId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    // 数据库侧聚合（JOIN 员工/部门 + GROUP BY 部门），不再把整月月报行拉进内存逐行累加
    const conditions: Prisma.Sql[] = [Prisma.sql`m.month = ${month}`];
    if (scope.selfEmployeeId) {
      conditions.push(Prisma.sql`m.employee_id = ${scope.selfEmployeeId}`);
    } else if (!scope.all) {
      // 可见范围为空集合时用 IN (0) 保证 fail-closed（不放开全公司）
      const ids = scope.ids.length ? scope.ids : [0];
      conditions.push(Prisma.sql`e.department_id IN (${Prisma.join(ids)})`);
    }
    if (departmentId) {
      // 显式部门是收窄条件，与可见范围 AND 组合（上方已加范围条件，不会互相覆盖）
      conditions.push(Prisma.sql`e.department_id = ${departmentId}`);
    }
    const whereSql = Prisma.join(conditions, ' AND ');

    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT e.department_id AS departmentId,
             d.name AS name,
             COUNT(*) AS employeeCount,
             COALESCE(SUM(m.work_days), 0) AS totalWorkDays,
             COALESCE(SUM(m.late_count), 0) AS totalLateCount,
             COALESCE(SUM(m.early_count), 0) AS totalEarlyCount,
             COALESCE(SUM(m.absent_days), 0) AS totalAbsentDays,
             COALESCE(SUM(m.overtime_hours), 0) AS totalOvertimeHours
      FROM attendance_monthly m
      JOIN employees e ON e.id = m.employee_id
      JOIN departments d ON d.id = e.department_id
      WHERE ${whereSql}
      GROUP BY e.department_id, d.name
      ORDER BY e.department_id ASC
    `;

    let totalEmployees = 0;
    let totalWorkDays = new Prisma.Decimal(0);
    let totalLateCount = 0;
    let totalEarlyCount = 0;
    let totalAbsentDays = new Prisma.Decimal(0);
    let totalOvertimeHours = new Prisma.Decimal(0);

    const departments = (rows ?? []).map((r) => {
      const employeeCount = Number(r.employeeCount ?? 0);
      const workDays = new Prisma.Decimal(r.totalWorkDays ?? 0);
      const lateCount = Number(r.totalLateCount ?? 0);
      const earlyCount = Number(r.totalEarlyCount ?? 0);
      const absentDays = new Prisma.Decimal(r.totalAbsentDays ?? 0);
      const overtimeHours = new Prisma.Decimal(r.totalOvertimeHours ?? 0);

      totalEmployees += employeeCount;
      totalWorkDays = totalWorkDays.plus(workDays);
      totalLateCount += lateCount;
      totalEarlyCount += earlyCount;
      totalAbsentDays = totalAbsentDays.plus(absentDays);
      totalOvertimeHours = totalOvertimeHours.plus(overtimeHours);

      return {
        id: Number(r.departmentId),
        name: r.name,
        employeeCount,
        totalWorkDays: workDays.toString(),
        totalLateCount: lateCount,
        totalEarlyCount: earlyCount,
        totalAbsentDays: absentDays.toString(),
        totalOvertimeHours: overtimeHours.toString(),
      };
    });

    return {
      summary: {
        totalEmployees,
        totalWorkDays: totalWorkDays.toString(),
        totalLateCount,
        totalEarlyCount,
        totalAbsentDays: totalAbsentDays.toString(),
        totalOvertimeHours: totalOvertimeHours.toString(),
      },
      departments,
    };
  }

  async laborCost(params: { month: string; userId: number; departmentId?: number }) {
    const cacheKey = this.generateCacheKey('labor-cost', params);
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const { month, userId, departmentId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const run = await this.prisma.payrollRun.findUnique({
      where: { month },
    });
    if (!run) {
      return {
        summary: {
          totalEmployees: 0,
          totalBaseSalary: '0',
          totalOvertimePay: '0',
          totalDeduction: '0',
          totalSalaryAmount: '0',
          totalRecruitmentCost: '0',
          totalTrainingCost: '0',
          totalAmount: '0',
        },
        departments: [],
      };
    }

    // 薪资明细在数据库侧按部门聚合（GROUP BY），不再把整月明细全部拉进内存
    const detailConditions: Prisma.Sql[] = [Prisma.sql`pd.run_id = ${run.id}`];
    if (scope.selfEmployeeId) {
      detailConditions.push(Prisma.sql`pd.employee_id = ${scope.selfEmployeeId}`);
    } else if (!scope.all) {
      const ids = scope.ids.length ? scope.ids : [0];
      detailConditions.push(Prisma.sql`e.department_id IN (${Prisma.join(ids)})`);
    }
    if (departmentId) {
      detailConditions.push(Prisma.sql`e.department_id = ${departmentId}`);
    }
    const detailRows = await this.prisma.$queryRaw<any[]>`
      SELECT e.department_id AS departmentId,
             COUNT(DISTINCT pd.employee_id) AS employeeCount,
             COALESCE(SUM(CASE WHEN pd.item_code = 'base_salary' THEN pd.amount ELSE 0 END), 0) AS totalBaseSalary,
             COALESCE(SUM(CASE WHEN pd.item_code = 'overtime_pay' THEN pd.amount ELSE 0 END), 0) AS totalOvertimePay,
             COALESCE(SUM(CASE WHEN pd.item_code NOT IN ('base_salary', 'overtime_pay') AND pd.amount < 0 THEN pd.amount ELSE 0 END), 0) AS totalDeduction,
             COALESCE(SUM(pd.amount), 0) AS totalSalaryAmount
      FROM payroll_details pd
      JOIN employees e ON e.id = pd.employee_id
      JOIN departments d ON d.id = e.department_id
      WHERE ${Prisma.join(detailConditions, ' AND ')}
      GROUP BY e.department_id
    `;

    // 可见部门集合：全量范围 → undefined（不限制）；仅本人 → []（无部门成本可见）
    const costScopeDeptIds = scope.all ? undefined : scope.ids;
    // 成本日期列为 @db.Date（UTC 午夜），月区间必须用 UTC 构造：
    // 旧实现用本地时区 setMonth，GMT+8 下区间边界偏移 8 小时，月初/月末当天会漏算
    const { start: costStartDate, end: costEndDate } = monthRangeUtc(month);

    const recruitmentCostWhere: any = {
      costDate: { gte: costStartDate, lt: costEndDate },
    };
    const trainingCostWhere: any = {
      costDate: { gte: costStartDate, lt: costEndDate },
    };

    // 显式部门需与可见范围取交集，不能覆盖（否则越权看到范围外部门的招聘/培训成本）
    const applyCostDeptFilter = (where: any) => {
      if (departmentId !== undefined) {
        if (costScopeDeptIds !== undefined) {
          where.AND = [{ departmentId: { in: costScopeDeptIds } }, { departmentId }];
        } else {
          where.departmentId = departmentId;
        }
      } else if (costScopeDeptIds !== undefined) {
        where.departmentId = { in: costScopeDeptIds };
      }
    };
    applyCostDeptFilter(recruitmentCostWhere);
    applyCostDeptFilter(trainingCostWhere);

    // 招聘/培训成本按部门数据库聚合（无需拉明细行）
    const [recruitmentGroups, trainingGroups] = await Promise.all([
      this.prisma.recruitmentCost.groupBy({
        by: ['departmentId'],
        where: recruitmentCostWhere,
        _sum: { amount: true },
      }),
      this.prisma.trainingCost.groupBy({
        by: ['departmentId'],
        where: trainingCostWhere,
        _sum: { amount: true },
      }),
    ]);

    type DeptStat = {
      id: number;
      name: string;
      employeeCount: number;
      totalBaseSalary: Prisma.Decimal;
      totalOvertimePay: Prisma.Decimal;
      totalDeduction: Prisma.Decimal;
      totalSalaryAmount: Prisma.Decimal;
      totalRecruitmentCost: Prisma.Decimal;
      totalTrainingCost: Prisma.Decimal;
      totalAmount: Prisma.Decimal;
    };

    const deptIds = new Set<number>();
    for (const r of detailRows ?? []) deptIds.add(Number(r.departmentId));
    for (const g of recruitmentGroups ?? []) deptIds.add(Number(g.departmentId));
    for (const g of trainingGroups ?? []) deptIds.add(Number(g.departmentId));
    const deptRows =
      deptIds.size > 0
        ? ((await this.prisma.department.findMany({
            where: { id: { in: [...deptIds] } },
            select: { id: true, name: true },
          })) ?? [])
        : [];
    const deptNameMap = new Map<number, string>(deptRows.map((d: any) => [d.id, d.name]));

    const deptMap = new Map<number, DeptStat>();
    const ensureDept = (id: number): DeptStat => {
      if (!deptMap.has(id)) {
        deptMap.set(id, {
          id,
          name: deptNameMap.get(id) ?? '',
          employeeCount: 0,
          totalBaseSalary: new Prisma.Decimal(0),
          totalOvertimePay: new Prisma.Decimal(0),
          totalDeduction: new Prisma.Decimal(0),
          totalSalaryAmount: new Prisma.Decimal(0),
          totalRecruitmentCost: new Prisma.Decimal(0),
          totalTrainingCost: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(0),
        });
      }
      return deptMap.get(id)!;
    };

    let totalEmployees = 0;
    let totalBaseSalary = new Prisma.Decimal(0);
    let totalOvertimePay = new Prisma.Decimal(0);
    let totalDeduction = new Prisma.Decimal(0);
    let totalSalaryAmount = new Prisma.Decimal(0);
    let totalRecruitmentCost = new Prisma.Decimal(0);
    let totalTrainingCost = new Prisma.Decimal(0);

    for (const r of detailRows ?? []) {
      const stat = ensureDept(Number(r.departmentId));
      stat.employeeCount += Number(r.employeeCount ?? 0);
      totalEmployees += Number(r.employeeCount ?? 0);
      const base = new Prisma.Decimal(r.totalBaseSalary ?? 0);
      const overtime = new Prisma.Decimal(r.totalOvertimePay ?? 0);
      const deduction = new Prisma.Decimal(r.totalDeduction ?? 0);
      const salary = new Prisma.Decimal(r.totalSalaryAmount ?? 0);
      stat.totalBaseSalary = stat.totalBaseSalary.plus(base);
      stat.totalOvertimePay = stat.totalOvertimePay.plus(overtime);
      stat.totalDeduction = stat.totalDeduction.plus(deduction);
      stat.totalSalaryAmount = stat.totalSalaryAmount.plus(salary);
      totalBaseSalary = totalBaseSalary.plus(base);
      totalOvertimePay = totalOvertimePay.plus(overtime);
      totalDeduction = totalDeduction.plus(deduction);
      totalSalaryAmount = totalSalaryAmount.plus(salary);
    }

    for (const g of recruitmentGroups ?? []) {
      const amt = new Prisma.Decimal(g._sum?.amount ?? 0);
      const stat = ensureDept(Number(g.departmentId));
      stat.totalRecruitmentCost = stat.totalRecruitmentCost.plus(amt);
      totalRecruitmentCost = totalRecruitmentCost.plus(amt);
    }

    for (const g of trainingGroups ?? []) {
      const amt = new Prisma.Decimal(g._sum?.amount ?? 0);
      const stat = ensureDept(Number(g.departmentId));
      stat.totalTrainingCost = stat.totalTrainingCost.plus(amt);
      totalTrainingCost = totalTrainingCost.plus(amt);
    }

    for (const stat of deptMap.values()) {
      stat.totalAmount = stat.totalSalaryAmount.plus(stat.totalRecruitmentCost).plus(stat.totalTrainingCost);
    }
    const totalAmount = totalSalaryAmount.plus(totalRecruitmentCost).plus(totalTrainingCost);

    const departments = Array.from(deptMap.values()).map((d) => ({
      id: d.id,
      name: d.name,
      employeeCount: d.employeeCount,
      totalBaseSalary: d.totalBaseSalary.toString(),
      totalOvertimePay: d.totalOvertimePay.toString(),
      totalDeduction: d.totalDeduction.toString(),
      totalSalaryAmount: d.totalSalaryAmount.toString(),
      totalRecruitmentCost: d.totalRecruitmentCost.toString(),
      totalTrainingCost: d.totalTrainingCost.toString(),
      totalAmount: d.totalAmount.toString(),
    }));

    const result = {
      summary: {
        totalEmployees,
        totalBaseSalary: totalBaseSalary.toString(),
        totalOvertimePay: totalOvertimePay.toString(),
        totalDeduction: totalDeduction.toString(),
        totalSalaryAmount: totalSalaryAmount.toString(),
        totalRecruitmentCost: totalRecruitmentCost.toString(),
        totalTrainingCost: totalTrainingCost.toString(),
        totalAmount: totalAmount.toString(),
      },
      departments,
    };

    await this.setCache(cacheKey, result, REPORT_CACHE_TTL.laborCost);
    return result;
  }

  async employeeStructure(userId: number) {
    const cacheKey = this.generateCacheKey('employee-structure', { userId });
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const scope = await this.dataScope.visibleScope(userId);

    const where: Prisma.EmployeeWhereInput = {
      status: { in: [EmployeeStatus.active, EmployeeStatus.probation] },
    };
    if (scope.selfEmployeeId) {
      where.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.departmentId = { in: scope.ids };
    }

    // ⚠️ Employee 表没有 gender 列（性别只在 Onboarding 上）——此前 select 里写了
    // `gender: true` 并用 `as any` 掩盖，运行期会抛 PrismaClientValidationError（HTTP 500）。
    // 前端从未消费该维度，故移除；若日后需要「性别结构」，须先给 Employee 加列（走迁移）。
    // 总人数 / 试用期 / 部门 / 学历均在数据库侧聚合；仅工龄分桶需逐行日期计算，
    // 只取 hireDate 单列，避免整行加载。
    const [total, onProbation, deptGroups, eduGroups, hireRows] = await Promise.all([
      this.prisma.employee.count({ where }),
      this.prisma.employee.count({
        where: { ...where, status: EmployeeStatus.probation },
      }),
      this.prisma.employee.groupBy({
        by: ['departmentId'],
        where,
        _count: { _all: true },
      }),
      this.prisma.employee.groupBy({
        by: ['education'],
        where,
        _count: { _all: true },
      }),
      this.prisma.employee.findMany({
        where,
        select: { hireDate: true },
      }),
    ]);

    const deptIds = (deptGroups ?? [])
      .map((g: any) => g.departmentId)
      .filter((id: any): id is number => id !== null && id !== undefined);
    const deptRows =
      deptIds.length > 0
        ? ((await this.prisma.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          })) ?? [])
        : [];
    const deptNameMap = new Map<number, string>(deptRows.map((d: any) => [d.id, d.name]));

    const byDepartment = (deptGroups ?? [])
      .filter((g: any) => g.departmentId !== null && g.departmentId !== undefined)
      .map((g: any) => ({
        name: deptNameMap.get(Number(g.departmentId)) ?? '',
        count: Number(g._count?._all ?? 0),
      }));

    const byEducation = (eduGroups ?? [])
      .filter((g: any) => !!g.education)
      .map((g: any) => ({
        name: g.education as string,
        count: Number(g._count?._all ?? 0),
      }));

    const tenureBuckets = [
      { name: '0-1年', min: 0, max: 1, count: 0 },
      { name: '1-3年', min: 1, max: 3, count: 0 },
      { name: '3-5年', min: 3, max: 5, count: 0 },
      { name: '5-10年', min: 5, max: 10, count: 0 },
      { name: '10年以上', min: 10, max: Infinity, count: 0 },
    ];

    const now = new Date();
    let totalTenureDays = 0;
    let totalTenureMonths = 0;
    let totalTenureYears = 0;

    for (const row of hireRows ?? []) {
      const tenure = calculateTenure(row.hireDate, now);
      totalTenureDays += tenure.totalDays;
      totalTenureMonths += tenure.totalMonths;
      totalTenureYears += tenure.totalYears;

      const bucket = tenureBuckets.find((b) => tenure.totalYears >= b.min && tenure.totalYears < b.max);
      if (bucket) bucket.count++;
    }

    const totalCount = Number(total ?? 0);
    const avgTenureDays = totalCount > 0 ? Math.floor(totalTenureDays / totalCount) : 0;
    const avgTenureMonths = totalCount > 0 ? Number((totalTenureMonths / totalCount).toFixed(1)) : 0;
    const avgTenureYears = totalCount > 0 ? Number((totalTenureYears / totalCount).toFixed(2)) : 0;

    const result = {
      total: totalCount,
      byDepartment,
      byEducation,
      byTenure: tenureBuckets.map((b) => ({ name: b.name, count: b.count })),
      onProbation: Number(onProbation ?? 0),
      avgTenure: {
        years: avgTenureYears,
        months: avgTenureMonths,
        days: avgTenureDays,
        formatted: formatAvgTenure(avgTenureYears),
      },
    };

    await this.setCache(cacheKey, result, REPORT_CACHE_TTL.employeeStructure);
    return result;
  }

  async getHiringTrend(params: {
    startDate: string;
    endDate: string;
    groupBy?: 'department' | GroupByPeriod;
    departmentId?: number;
    userId: number;
  }) {
    const cacheKey = this.generateCacheKey('hiring-trend', params);
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const { startDate, endDate, groupBy, departmentId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const start = new Date(startDate);
    const end = new Date(endDate);
    const periodGroup = (groupBy === 'department' ? 'month' : groupBy || 'month') as GroupByPeriod;

    const baseWhere: Prisma.EmployeeWhereInput = {};
    if (scope.selfEmployeeId) {
      baseWhere.id = scope.selfEmployeeId;
    }
    // 可见范围与显式部门需取交集，不能相互覆盖
    const deptFilters: Prisma.EmployeeWhereInput[] = [];
    if (!scope.all && !scope.selfEmployeeId) deptFilters.push({ departmentId: { in: scope.ids } });
    if (departmentId) deptFilters.push({ departmentId });
    if (deptFilters.length === 1) Object.assign(baseWhere, deptFilters[0]);
    else if (deptFilters.length > 1) baseWhere.AND = deptFilters;

    const hiredWhere = {
      ...baseWhere,
      // @db.Date 列存 UTC 午夜，右端必须用 lte 才能含 endDate 当天（lt 会丢掉末日）
      hireDate: { gte: start, lte: end },
    };

    const resignedWhere = {
      ...baseWhere,
      resignDate: { gte: start, lte: end },
      status: EmployeeStatus.resigned,
    };

    const openingWhere = {
      ...baseWhere,
      hireDate: { lt: start },
      OR: [
        { resignDate: { gte: start } },
        { resignDate: null },
      ],
    };

    // 数据库侧聚合：按周期用 SQL GROUP BY，按部门用 Prisma groupBy，
    // 不再把区间内全部员工行拉进内存逐行计数
    let totalHired = 0;
    let totalResigned = 0;
    let totalOpening = 0;
    let periods: { period: string; opening: number; hired: number; resigned: number; closing: number; turnoverRate: number }[] = [];
    let byDepartment: { departmentId: number; name: string; opening: number; hired: number; resigned: number; closing: number; turnoverRate: number }[] | undefined;

    if (groupBy === 'department') {
      const [hiredGroups, resignedGroups, openingGroups] = await Promise.all([
        this.prisma.employee.groupBy({ by: ['departmentId'], where: hiredWhere, _count: { _all: true } }),
        this.prisma.employee.groupBy({ by: ['departmentId'], where: resignedWhere, _count: { _all: true } }),
        this.prisma.employee.groupBy({ by: ['departmentId'], where: openingWhere, _count: { _all: true } }),
      ]);

      const deptIds = new Set<number>();
      const collect = (groups: any[]) => {
        for (const g of groups ?? []) {
          if (g.departmentId !== null && g.departmentId !== undefined) deptIds.add(Number(g.departmentId));
        }
      };
      collect(hiredGroups);
      collect(resignedGroups);
      collect(openingGroups);
      const deptRows =
        deptIds.size > 0
          ? ((await this.prisma.department.findMany({
              where: { id: { in: [...deptIds] } },
              select: { id: true, name: true },
            })) ?? [])
          : [];
      const deptNameMap = new Map<number, string>(deptRows.map((d: any) => [d.id, d.name]));

      const deptMap = new Map<number, { departmentId: number; name: string; opening: number; hired: number; resigned: number; closing: number }>();
      const ensureDept = (deptId: number) => {
        if (!deptMap.has(deptId)) {
          deptMap.set(deptId, {
            departmentId: deptId,
            name: deptNameMap.get(deptId) ?? '',
            opening: 0,
            hired: 0,
            resigned: 0,
            closing: 0,
          });
        }
        return deptMap.get(deptId)!;
      };

      for (const g of openingGroups ?? []) {
        if (g.departmentId === null || g.departmentId === undefined) continue;
        const cnt = Number((g as any)._count?._all ?? 0);
        ensureDept(Number(g.departmentId)).opening += cnt;
        totalOpening += cnt;
      }
      for (const g of hiredGroups ?? []) {
        if (g.departmentId === null || g.departmentId === undefined) continue;
        const cnt = Number((g as any)._count?._all ?? 0);
        ensureDept(Number(g.departmentId)).hired += cnt;
        totalHired += cnt;
      }
      for (const g of resignedGroups ?? []) {
        if (g.departmentId === null || g.departmentId === undefined) continue;
        const cnt = Number((g as any)._count?._all ?? 0);
        ensureDept(Number(g.departmentId)).resigned += cnt;
        totalResigned += cnt;
      }

      byDepartment = Array.from(deptMap.values()).map((d) => ({
        ...d,
        closing: d.opening + d.hired - d.resigned,
        turnoverRate: d.opening + d.hired > 0
          ? Number(((d.resigned / (d.opening + d.hired)) * 100).toFixed(1))
          : 0,
      }));
    } else {
      // 周期分组：SQL 侧按 hire_date / resign_date 格式化分组计数
      const baseSql: Prisma.Sql[] = [];
      if (scope.selfEmployeeId) {
        baseSql.push(Prisma.sql`e.id = ${scope.selfEmployeeId}`);
      } else if (!scope.all) {
        const ids = scope.ids.length ? scope.ids : [0];
        baseSql.push(Prisma.sql`e.department_id IN (${Prisma.join(ids)})`);
      }
      if (departmentId) {
        baseSql.push(Prisma.sql`e.department_id = ${departmentId}`);
      }
      const periodExpr = (col: 'hire_date' | 'resign_date'): Prisma.Sql => {
        if (periodGroup === 'year') return Prisma.sql`DATE_FORMAT(e.${Prisma.raw(col)}, '%Y')`;
        if (periodGroup === 'quarter') {
          return Prisma.sql`CONCAT(YEAR(e.${Prisma.raw(col)}), '-Q', QUARTER(e.${Prisma.raw(col)}))`;
        }
        return Prisma.sql`DATE_FORMAT(e.${Prisma.raw(col)}, '%Y-%m')`;
      };

      const [hiredRows, resignedRows, openingRows] = await Promise.all([
        this.prisma.$queryRaw<any[]>`
          SELECT ${periodExpr('hire_date')} AS period, COUNT(*) AS cnt
          FROM employees e
          WHERE ${Prisma.join(
            [...baseSql, Prisma.sql`e.hire_date >= ${start} AND e.hire_date <= ${end}`],
            ' AND ',
          )}
          GROUP BY period
        `,
        this.prisma.$queryRaw<any[]>`
          SELECT ${periodExpr('resign_date')} AS period, COUNT(*) AS cnt
          FROM employees e
          WHERE ${Prisma.join(
            [
              ...baseSql,
              Prisma.sql`e.resign_date >= ${start} AND e.resign_date <= ${end} AND e.status = 'resigned'`,
            ],
            ' AND ',
          )}
          GROUP BY period
        `,
        this.prisma.$queryRaw<any[]>`
          SELECT COUNT(*) AS cnt
          FROM employees e
          WHERE ${Prisma.join(
            [
              ...baseSql,
              Prisma.sql`e.hire_date < ${start} AND (e.resign_date >= ${start} OR e.resign_date IS NULL)`,
            ],
            ' AND ',
          )}
        `,
      ]);

      totalOpening = Number(openingRows?.[0]?.cnt ?? 0);
      const periodMap = new Map<string, { opening: number; hired: number; resigned: number; closing: number }>();
      const ensurePeriod = (key: string) => {
        if (!periodMap.has(key)) {
          periodMap.set(key, { opening: 0, hired: 0, resigned: 0, closing: 0 });
        }
        return periodMap.get(key)!;
      };
      for (const row of hiredRows ?? []) {
        const cnt = Number(row.cnt ?? 0);
        ensurePeriod(row.period).hired += cnt;
        totalHired += cnt;
      }
      for (const row of resignedRows ?? []) {
        const cnt = Number(row.cnt ?? 0);
        ensurePeriod(row.period).resigned += cnt;
        totalResigned += cnt;
      }

      const periodKeys = Array.from(periodMap.keys()).sort();
      let prevClosing = totalOpening;
      for (const key of periodKeys) {
        const data = periodMap.get(key)!;
        data.opening = prevClosing;
        data.closing = data.opening + data.hired - data.resigned;
        prevClosing = data.closing;
      }
      periods = periodKeys.map((key) => ({
        period: key,
        ...periodMap.get(key)!,
        turnoverRate: periodMap.get(key)!.opening + periodMap.get(key)!.hired > 0
          ? Number(((periodMap.get(key)!.resigned / (periodMap.get(key)!.opening + periodMap.get(key)!.hired)) * 100).toFixed(1))
          : 0,
      }));
    }

    const totalClosing = totalOpening + totalHired - totalResigned;
    const turnoverRate = totalOpening + totalHired > 0
      ? Number(((totalResigned / (totalOpening + totalHired)) * 100).toFixed(1))
      : 0;

    const result = {
      periods,
      byDepartment,
      summary: {
        totalOpening,
        totalHired,
        totalResigned,
        totalClosing,
        turnoverRate,
      },
    };

    await this.setCache(cacheKey, result, REPORT_CACHE_TTL.hiringTrend);
    return result;
  }

  async getProbationPassRate(params: {
    startDate: string;
    endDate: string;
    groupBy?: 'department' | GroupByPeriod;
    departmentId?: number;
    userId: number;
  }) {
    const cacheKey = this.generateCacheKey('probation-pass-rate', params);
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const { startDate, endDate, groupBy, departmentId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const start = new Date(startDate);
    const end = new Date(endDate);
    const periodGroup = (groupBy === 'department' ? 'month' : groupBy || 'month') as GroupByPeriod;

    const baseWhere: any = {
      probationEndDate: { gte: start, lte: end },
    };

    if (scope.selfEmployeeId) {
      baseWhere.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      baseWhere.employee = { departmentId: { in: scope.ids } };
    }
    if (departmentId) {
      if (baseWhere.employee && typeof baseWhere.employee === 'object') {
        // 显式部门需与可见范围取交集，不能覆盖
        baseWhere.employee = { AND: [baseWhere.employee, { departmentId }] };
      } else {
        baseWhere.employee = { departmentId };
      }
    }

    const probations = await this.prisma.probation.findMany({
      where: baseWhere,
      include: {
        employee: {
          select: {
            id: true,
            departmentId: true,
            department: { select: { id: true, name: true } },
          },
        },
      },
    });

    const totalDue = probations.length;
    const passed = probations.filter((p) => p.status === ProbationStatus.approved || p.status === ProbationStatus.completed).length;
    const failed = probations.filter((p) => p.status === ProbationStatus.rejected).length;
    const pending = probations.filter((p) =>
      p.status === ProbationStatus.draft || p.status === ProbationStatus.pending
    ).length;
    const passRate = totalDue > 0 ? Number(((passed / totalDue) * 100).toFixed(1)) : 0;

    let periods: { period: string; totalDue: number; passed: number; failed: number; pending: number; passRate: number }[] = [];
    let byDepartment: { departmentId: number; name: string; totalDue: number; passed: number; failed: number; pending: number; passRate: number }[] | undefined;

    if (!groupBy || groupBy !== 'department') {
      const periodMap = new Map<string, { totalDue: number; passed: number; failed: number; pending: number }>();

      for (const p of probations) {
        const key = getPeriodKey(p.probationEndDate, periodGroup);
        if (!periodMap.has(key)) {
          periodMap.set(key, { totalDue: 0, passed: 0, failed: 0, pending: 0 });
        }
        const stat = periodMap.get(key)!;
        stat.totalDue++;
        if (p.status === ProbationStatus.approved || p.status === ProbationStatus.completed) {
          stat.passed++;
        } else if (p.status === ProbationStatus.rejected) {
          stat.failed++;
        } else {
          stat.pending++;
        }
      }

      periods = Array.from(periodMap.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([period, data]) => ({
          period,
          ...data,
          passRate: data.totalDue > 0 ? Number(((data.passed / data.totalDue) * 100).toFixed(1)) : 0,
        }));
    }

    if (groupBy === 'department') {
      const deptMap = new Map<number, { departmentId: number; name: string; totalDue: number; passed: number; failed: number; pending: number }>();

      for (const p of probations) {
        const deptId = p.employee.departmentId;
        const deptName = p.employee.department?.name || '';
        if (!deptMap.has(deptId)) {
          deptMap.set(deptId, { departmentId: deptId, name: deptName, totalDue: 0, passed: 0, failed: 0, pending: 0 });
        }
        const stat = deptMap.get(deptId)!;
        stat.totalDue++;
        if (p.status === ProbationStatus.approved || p.status === ProbationStatus.completed) {
          stat.passed++;
        } else if (p.status === ProbationStatus.rejected) {
          stat.failed++;
        } else {
          stat.pending++;
        }
      }

      byDepartment = Array.from(deptMap.values()).map((d) => ({
        ...d,
        passRate: d.totalDue > 0 ? Number(((d.passed / d.totalDue) * 100).toFixed(1)) : 0,
      }));
    }

    const result = {
      totalDue,
      passed,
      failed,
      pending,
      passRate,
      periods,
      byDepartment,
    };

    await this.setCache(cacheKey, result, REPORT_CACHE_TTL.probationPassRate);
    return result;
  }

  async getAttendanceAbnormal(params: {
    startDate: string;
    endDate: string;
    groupBy?: 'department' | 'employee';
    departmentId?: number;
    userId: number;
  }) {
    const cacheKey = this.generateCacheKey('attendance-abnormal', params);
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const { startDate, endDate, groupBy, departmentId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    const start = new Date(startDate);
    const end = new Date(endDate);

    const baseWhere: any = {
      workDate: { gte: start, lte: end },
      status: { in: ['late', 'early', 'late_early', 'absent', 'half_absent', 'abnormal'] },
    };

    if (scope.selfEmployeeId) {
      baseWhere.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      baseWhere.employee = { departmentId: { in: scope.ids } };
    }
    if (departmentId) {
      if (baseWhere.employee && typeof baseWhere.employee === 'object') {
        // 显式部门需与可见范围取交集，不能覆盖
        baseWhere.employee = { AND: [baseWhere.employee, { departmentId }] };
      } else {
        baseWhere.employee = { departmentId };
      }
    }

    const records = await this.prisma.attendanceDaily.findMany({
      where: baseWhere,
      include: {
        employee: {
          select: {
            id: true,
            name: true,
            departmentId: true,
            department: { select: { id: true, name: true } },
          },
        },
      },
    });

    let lateCount = 0;
    let earlyCount = 0;
    let lateEarlyCount = 0;
    let absentCount = 0;
    let halfAbsentCount = 0;
    let missingCardCount = 0;
    let totalLateMinutes = 0;
    let totalEarlyMinutes = 0;
    let totalAbsentMinutes = 0;

    for (const r of records) {
      if (r.status === 'late') {
        lateCount++;
        totalLateMinutes += r.lateMinutes;
      } else if (r.status === 'early') {
        earlyCount++;
        totalEarlyMinutes += r.earlyMinutes;
      } else if (r.status === 'late_early') {
        lateEarlyCount++;
        totalLateMinutes += r.lateMinutes;
        totalEarlyMinutes += r.earlyMinutes;
      } else if (r.status === 'absent') {
        absentCount++;
        totalAbsentMinutes += r.absentMinutes;
      } else if (r.status === 'half_absent') {
        halfAbsentCount++;
        totalAbsentMinutes += r.absentMinutes;
      } else if (r.status === 'abnormal') {
        missingCardCount++;
      }
    }

    const totalAbnormal = lateCount + earlyCount + lateEarlyCount + absentCount + halfAbsentCount + missingCardCount;
    const totalAbsentDays = Number((totalAbsentMinutes / 480).toFixed(2));
    const totalMissingCards = missingCardCount;

    let byDepartment: { departmentId: number; name: string; lateCount: number; earlyCount: number; lateEarlyCount: number; absentCount: number; halfAbsentCount: number; missingCardCount: number; totalAbnormal: number; totalLateMinutes: number; totalEarlyMinutes: number; totalAbsentDays: number; totalMissingCards: number }[] | undefined;
    let byEmployee: { employeeId: number; name: string; lateCount: number; earlyCount: number; lateEarlyCount: number; absentCount: number; halfAbsentCount: number; missingCardCount: number; totalAbnormal: number; totalLateMinutes: number; totalEarlyMinutes: number; totalAbsentDays: number; totalMissingCards: number }[] | undefined;

    if (groupBy === 'department') {
      const deptMap = new Map<number, { departmentId: number; name: string; lateCount: number; earlyCount: number; lateEarlyCount: number; absentCount: number; halfAbsentCount: number; missingCardCount: number; totalLateMinutes: number; totalEarlyMinutes: number; totalAbsentMinutes: number }>();

      for (const r of records) {
        const deptId = r.employee.departmentId;
        const deptName = r.employee.department?.name || '';
        if (!deptMap.has(deptId)) {
          deptMap.set(deptId, { departmentId: deptId, name: deptName, lateCount: 0, earlyCount: 0, lateEarlyCount: 0, absentCount: 0, halfAbsentCount: 0, missingCardCount: 0, totalLateMinutes: 0, totalEarlyMinutes: 0, totalAbsentMinutes: 0 });
        }
        const stat = deptMap.get(deptId)!;
        if (r.status === 'late') {
          stat.lateCount++;
          stat.totalLateMinutes += r.lateMinutes;
        } else if (r.status === 'early') {
          stat.earlyCount++;
          stat.totalEarlyMinutes += r.earlyMinutes;
        } else if (r.status === 'late_early') {
          stat.lateEarlyCount++;
          stat.totalLateMinutes += r.lateMinutes;
          stat.totalEarlyMinutes += r.earlyMinutes;
        } else if (r.status === 'absent') {
          stat.absentCount++;
          stat.totalAbsentMinutes += r.absentMinutes;
        } else if (r.status === 'half_absent') {
          stat.halfAbsentCount++;
          stat.totalAbsentMinutes += r.absentMinutes;
        } else if (r.status === 'abnormal') {
          stat.missingCardCount++;
        }
      }

      byDepartment = Array.from(deptMap.values())
        .map((d) => ({
          departmentId: d.departmentId,
          name: d.name,
          lateCount: d.lateCount,
          earlyCount: d.earlyCount,
          lateEarlyCount: d.lateEarlyCount,
          absentCount: d.absentCount,
          halfAbsentCount: d.halfAbsentCount,
          missingCardCount: d.missingCardCount,
          totalAbnormal: d.lateCount + d.earlyCount + d.lateEarlyCount + d.absentCount + d.halfAbsentCount + d.missingCardCount,
          totalLateMinutes: d.totalLateMinutes,
          totalEarlyMinutes: d.totalEarlyMinutes,
          totalAbsentDays: Number((d.totalAbsentMinutes / 480).toFixed(2)),
          totalMissingCards: d.missingCardCount,
        }))
        .sort((a, b) => b.totalAbnormal - a.totalAbnormal);
    }

    if (groupBy === 'employee') {
      const empMap = new Map<number, { employeeId: number; name: string; lateCount: number; earlyCount: number; lateEarlyCount: number; absentCount: number; halfAbsentCount: number; missingCardCount: number; totalLateMinutes: number; totalEarlyMinutes: number; totalAbsentMinutes: number }>();

      for (const r of records) {
        const empId = r.employeeId;
        const empName = r.employee.name;
        if (!empMap.has(empId)) {
          empMap.set(empId, { employeeId: empId, name: empName, lateCount: 0, earlyCount: 0, lateEarlyCount: 0, absentCount: 0, halfAbsentCount: 0, missingCardCount: 0, totalLateMinutes: 0, totalEarlyMinutes: 0, totalAbsentMinutes: 0 });
        }
        const stat = empMap.get(empId)!;
        if (r.status === 'late') {
          stat.lateCount++;
          stat.totalLateMinutes += r.lateMinutes;
        } else if (r.status === 'early') {
          stat.earlyCount++;
          stat.totalEarlyMinutes += r.earlyMinutes;
        } else if (r.status === 'late_early') {
          stat.lateEarlyCount++;
          stat.totalLateMinutes += r.lateMinutes;
          stat.totalEarlyMinutes += r.earlyMinutes;
        } else if (r.status === 'absent') {
          stat.absentCount++;
          stat.totalAbsentMinutes += r.absentMinutes;
        } else if (r.status === 'half_absent') {
          stat.halfAbsentCount++;
          stat.totalAbsentMinutes += r.absentMinutes;
        } else if (r.status === 'abnormal') {
          stat.missingCardCount++;
        }
      }

      byEmployee = Array.from(empMap.values())
        .map((e) => ({
          employeeId: e.employeeId,
          name: e.name,
          lateCount: e.lateCount,
          earlyCount: e.earlyCount,
          lateEarlyCount: e.lateEarlyCount,
          absentCount: e.absentCount,
          halfAbsentCount: e.halfAbsentCount,
          missingCardCount: e.missingCardCount,
          totalAbnormal: e.lateCount + e.earlyCount + e.lateEarlyCount + e.absentCount + e.halfAbsentCount + e.missingCardCount,
          totalLateMinutes: e.totalLateMinutes,
          totalEarlyMinutes: e.totalEarlyMinutes,
          totalAbsentDays: Number((e.totalAbsentMinutes / 480).toFixed(2)),
          totalMissingCards: e.missingCardCount,
        }))
        .sort((a, b) => b.totalAbnormal - a.totalAbnormal);
    }

    const result = {
      summary: {
        lateCount,
        earlyCount,
        lateEarlyCount,
        absentCount,
        halfAbsentCount,
        missingCardCount,
        totalAbnormal,
        totalLateMinutes,
        totalEarlyMinutes,
        totalAbsentDays,
        totalMissingCards,
      },
      byDepartment,
      byEmployee,
    };

    await this.setCache(cacheKey, result, REPORT_CACHE_TTL.attendanceAbnormal);
    return result;
  }

  async getApprovalEfficiency(params: {
    startDate: string;
    endDate: string;
    groupBy?: 'workflow' | 'department';
    departmentId?: number;
    userId: number;
  }) {
    const cacheKey = this.generateCacheKey('approval-efficiency', params);
    const cached = await this.getCache<any>(cacheKey);
    if (cached) return cached;

    const { startDate, endDate, groupBy, departmentId, userId } = params;
    const scope = await this.dataScope.visibleScope(userId);

    // createdAt 是真实时刻列，必须按北京时间整日区间过滤：
    // `new Date('YYYY-MM-DD')` 得到的是 UTC 午夜（= 北京 08:00），会让区间首尾各偏 8 小时。
    const baseWhere: Prisma.ApprovalInstanceWhereInput = {
      createdAt: beijingDateRangeFilter(startDate, endDate),
    };

    // 可见范围与显式部门需取交集，不能相互覆盖
    const deptFilters: Prisma.ApprovalInstanceWhereInput[] = [];
    if (!scope.all && !scope.selfEmployeeId) deptFilters.push({ departmentId: { in: scope.ids } });
    if (departmentId) deptFilters.push({ departmentId });
    if (deptFilters.length === 1) Object.assign(baseWhere, deptFilters[0]);
    else if (deptFilters.length > 1) baseWhere.AND = deptFilters;

    const instances = await this.prisma.approvalInstance.findMany({
      where: baseWhere,
      include: {
        workflow: {
          select: { id: true, name: true, code: true },
        },
        records: {
          orderBy: { order: 'asc' },
          select: { status: true, handledAt: true },
        },
      },
    });

    const getCompletedAt = (inst: typeof instances[0]): Date | null => {
      if (inst.status !== 'approved' && inst.status !== 'rejected') return null;
      const handledRecords = inst.records.filter((r) => r.handledAt !== null);
      if (handledRecords.length === 0) return inst.updatedAt;
      return handledRecords.reduce((latest, r) =>
        !latest || r.handledAt! > latest ? r.handledAt! : latest,
        null as Date | null,
      );
    };

    const totalInstances = instances.length;
    const approvedCount = instances.filter((i) => i.status === 'approved').length;
    const rejectedCount = instances.filter((i) => i.status === 'rejected').length;
    const completedCount = approvedCount + rejectedCount;
    const pendingCount = instances.filter((i) => i.status === 'pending').length;
    const approveRate = completedCount > 0 ? Number(((approvedCount / completedCount) * 100).toFixed(1)) : 0;

    let totalDurationHours = 0;
    for (const inst of instances) {
      const completedAt = getCompletedAt(inst);
      if (completedAt) {
        totalDurationHours += (completedAt.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60);
      }
    }
    const avgDurationHours = completedCount > 0
      ? Number((totalDurationHours / completedCount).toFixed(1))
      : 0;

    const now = new Date();
    const backlogCount = instances.filter((i) => {
      if (i.status !== 'pending') return false;
      const days = (now.getTime() - i.createdAt.getTime()) / (1000 * 60 * 60 * 24);
      return days > 3;
    }).length;

    let byWorkflow: { workflowId: number; workflowName: string; totalInstances: number; approvedCount: number; rejectedCount: number; completedCount: number; pendingCount: number; approveRate: number; avgDurationHours: number; backlogCount: number }[] | undefined;
    let byDepartment: { departmentId: number | null; departmentName: string; totalInstances: number; approvedCount: number; rejectedCount: number; completedCount: number; pendingCount: number; approveRate: number; avgDurationHours: number; backlogCount: number }[] | undefined;

    if (groupBy === 'workflow') {
      const wfMap = new Map<number, { workflowId: number; workflowName: string; totalInstances: number; approvedCount: number; rejectedCount: number; pendingCount: number; totalDurationHours: number; backlogCount: number }>();

      for (const inst of instances) {
        const wfId = inst.workflowId;
        const wfName = inst.workflow?.name || '';
        if (!wfMap.has(wfId)) {
          wfMap.set(wfId, { workflowId: wfId, workflowName: wfName, totalInstances: 0, approvedCount: 0, rejectedCount: 0, pendingCount: 0, totalDurationHours: 0, backlogCount: 0 });
        }
        const stat = wfMap.get(wfId)!;
        stat.totalInstances++;
        if (inst.status === 'approved') {
          stat.approvedCount++;
          const completedAt = getCompletedAt(inst);
          if (completedAt) {
            stat.totalDurationHours += (completedAt.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60);
          }
        } else if (inst.status === 'rejected') {
          stat.rejectedCount++;
          const completedAt = getCompletedAt(inst);
          if (completedAt) {
            stat.totalDurationHours += (completedAt.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60);
          }
        } else if (inst.status === 'pending') {
          stat.pendingCount++;
          const days = (now.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60 * 24);
          if (days > 3) stat.backlogCount++;
        }
      }

      byWorkflow = Array.from(wfMap.values()).map((w) => {
        const completed = w.approvedCount + w.rejectedCount;
        return {
          workflowId: w.workflowId,
          workflowName: w.workflowName,
          totalInstances: w.totalInstances,
          approvedCount: w.approvedCount,
          rejectedCount: w.rejectedCount,
          completedCount: completed,
          pendingCount: w.pendingCount,
          approveRate: completed > 0 ? Number(((w.approvedCount / completed) * 100).toFixed(1)) : 0,
          avgDurationHours: completed > 0 ? Number((w.totalDurationHours / completed).toFixed(1)) : 0,
          backlogCount: w.backlogCount,
        };
      });
    }

    if (groupBy === 'department') {
      const deptMap = new Map<string, { departmentId: number | null; departmentName: string; totalInstances: number; approvedCount: number; rejectedCount: number; pendingCount: number; totalDurationHours: number; backlogCount: number }>();
      const deptIds = [...new Set(instances.map((i) => i.departmentId).filter(Boolean))] as number[];
      const depts = deptIds.length > 0 ? await this.prisma.department.findMany({
        where: { id: { in: deptIds } },
        select: { id: true, name: true },
      }) : [];
      const deptNameMap = new Map<number, string>(depts.map((d: { id: number; name: string }) => [d.id, d.name]));

      for (const inst of instances) {
        const deptId = inst.departmentId;
        const key = deptId ? String(deptId) : 'null';
        const deptName = deptId ? deptNameMap.get(deptId) || '' : '未分配部门';
        if (!deptMap.has(key)) {
          deptMap.set(key, { departmentId: deptId || null, departmentName: deptName, totalInstances: 0, approvedCount: 0, rejectedCount: 0, pendingCount: 0, totalDurationHours: 0, backlogCount: 0 });
        }
        const stat = deptMap.get(key)!;
        stat.totalInstances++;
        if (inst.status === 'approved') {
          stat.approvedCount++;
          const completedAt = getCompletedAt(inst);
          if (completedAt) {
            stat.totalDurationHours += (completedAt.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60);
          }
        } else if (inst.status === 'rejected') {
          stat.rejectedCount++;
          const completedAt = getCompletedAt(inst);
          if (completedAt) {
            stat.totalDurationHours += (completedAt.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60);
          }
        } else if (inst.status === 'pending') {
          stat.pendingCount++;
          const days = (now.getTime() - inst.createdAt.getTime()) / (1000 * 60 * 60 * 24);
          if (days > 3) stat.backlogCount++;
        }
      }

      byDepartment = Array.from(deptMap.values()).map((d) => {
        const completed = d.approvedCount + d.rejectedCount;
        return {
          departmentId: d.departmentId,
          departmentName: d.departmentName,
          totalInstances: d.totalInstances,
          approvedCount: d.approvedCount,
          rejectedCount: d.rejectedCount,
          completedCount: completed,
          pendingCount: d.pendingCount,
          approveRate: completed > 0 ? Number(((d.approvedCount / completed) * 100).toFixed(1)) : 0,
          avgDurationHours: completed > 0 ? Number((d.totalDurationHours / completed).toFixed(1)) : 0,
          backlogCount: d.backlogCount,
        };
      });
    }

    const result = {
      summary: {
        totalInstances,
        approvedCount,
        rejectedCount,
        completedCount,
        pendingCount,
        approveRate,
        avgDurationHours,
        backlogCount,
      },
      byWorkflow,
      byDepartment,
    };

    await this.setCache(cacheKey, result, REPORT_CACHE_TTL.approvalEfficiency);
    return result;
  }

  exportAttendanceMonthlyCsv(params: { month: string; userId: number; departmentId?: number }): Promise<string> {
    return this.attendanceMonthly(params).then((data) => {
      const header = '部门,员工数,出勤天数,迟到次数,早退次数,旷工天数,加班时长';
      const rows = data.departments.map((d: any) =>
        [d.name, d.employeeCount, d.totalWorkDays, d.totalLateCount, d.totalEarlyCount, d.totalAbsentDays, d.totalOvertimeHours].join(','),
      );
      return [header, ...rows].join('\n');
    });
  }

  exportLaborCostCsv(params: { month: string; userId: number; departmentId?: number }): Promise<string> {
    return this.laborCost(params).then((data) => {
      const header = '部门,员工数,基本工资,加班费,扣款合计,薪资成本,招聘成本,培训成本,总成本';
      const rows = data.departments.map((d: any) =>
        [d.name, d.employeeCount, d.totalBaseSalary, d.totalOvertimePay, d.totalDeduction, d.totalSalaryAmount, d.totalRecruitmentCost, d.totalTrainingCost, d.totalAmount].join(','),
      );
      return [header, ...rows].join('\n');
    });
  }

  async exportAttendanceMonthlyXlsx(params: { month: string; userId: number; departmentId?: number }): Promise<Buffer> {
    const data = await this.attendanceMonthly(params);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('考勤月报');
    ws.columns = [
      { header: '部门', key: 'name', width: 20 },
      { header: '员工数', key: 'employeeCount', width: 10 },
      { header: '出勤天数', key: 'totalWorkDays', width: 12 },
      { header: '迟到次数', key: 'totalLateCount', width: 12 },
      { header: '早退次数', key: 'totalEarlyCount', width: 12 },
      { header: '旷工天数', key: 'totalAbsentDays', width: 12 },
      { header: '加班时长', key: 'totalOvertimeHours', width: 12 },
    ];
    for (const d of data.departments) {
      ws.addRow(d);
    }
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  async exportLaborCostXlsx(params: { month: string; userId: number; departmentId?: number }): Promise<Buffer> {
    const data = await this.laborCost(params);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('人力成本');
    ws.columns = [
      { header: '部门', key: 'name', width: 20 },
      { header: '员工数', key: 'employeeCount', width: 10 },
      { header: '基本工资', key: 'totalBaseSalary', width: 14 },
      { header: '加班费', key: 'totalOvertimePay', width: 12 },
      { header: '扣款合计', key: 'totalDeduction', width: 12 },
      { header: '薪资成本', key: 'totalSalaryAmount', width: 14 },
      { header: '招聘成本', key: 'totalRecruitmentCost', width: 14 },
      { header: '培训成本', key: 'totalTrainingCost', width: 14 },
      { header: '总成本', key: 'totalAmount', width: 14 },
    ];
    for (const d of data.departments) {
      ws.addRow(d);
    }
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  /** 查询当前用户数据范围内可见的员工，供员工列表导出使用 */
  private async listEmployeesForExport(userId: number): Promise<any[]> {
    const scope = await this.dataScope.visibleScope(userId);

    const where: Prisma.EmployeeWhereInput = {};
    if (scope.selfEmployeeId) {
      where.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.departmentId = { in: scope.ids };
    }

    return this.prisma.employee.findMany({
      where,
      orderBy: { employeeNo: 'asc' },
      select: {
        employeeNo: true,
        name: true,
        status: true,
        hireDate: true,
        education: true,
        phone: true,
        department: { select: { name: true } },
        position: { select: { name: true } },
        user: { select: { email: true, status: true } },
      },
    });
  }

  private static employeeStatusText(status: string): string {
    switch (status) {
      case 'active':
        return '在职';
      case 'probation':
        return '试用期';
      case 'resigned':
        return '离职';
      default:
        return status || '';
    }
  }

  private static dateOnly(value: Date): string {
    // 业务日列（@db.Date）以 UTC 午夜存储：必须用 getUTC* 取年月日，
    // 本地 getFullYear 在负时区会把日期退回前一天
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  async exportEmployeeListXlsx(userId: number): Promise<Buffer> {
    const list = await this.listEmployeesForExport(userId);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('员工列表');
    ws.columns = [
      { header: '工号', key: 'employeeNo', width: 12 },
      { header: '姓名', key: 'name', width: 12 },
      { header: '部门', key: 'department', width: 16 },
      { header: '职位', key: 'position', width: 16 },
      { header: '状态', key: 'status', width: 10 },
      { header: '入职日期', key: 'hireDate', width: 14 },
      { header: '学历', key: 'education', width: 12 },
      { header: '手机号', key: 'phone', width: 16 },
      { header: '邮箱', key: 'email', width: 24 },
    ];
    for (const e of list) {
      ws.addRow({
        employeeNo: e.employeeNo ?? '',
        name: e.name ?? '',
        department: e.department?.name ?? '',
        position: e.position?.name ?? '',
        status: ReportsService.employeeStatusText(e.status),
        hireDate: e.hireDate ? ReportsService.dateOnly(e.hireDate) : '',
        education: e.education ?? '',
        phone: e.phone ?? '',
        email: e.user?.email ?? '',
      });
    }
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  async exportEmployeeListCsv(userId: number): Promise<string> {
    const list = await this.listEmployeesForExport(userId);
    const header = '工号,姓名,部门,职位,状态,入职日期,学历,手机号,邮箱';
    const rows = list.map((e) =>
      [
        e.employeeNo ?? '',
        e.name ?? '',
        e.department?.name ?? '',
        e.position?.name ?? '',
        ReportsService.employeeStatusText(e.status),
        e.hireDate ? ReportsService.dateOnly(e.hireDate) : '',
        e.education ?? '',
        e.phone ?? '',
        e.user?.email ?? '',
      ].join(','),
    );
    return [header, ...rows].join('\n');
  }

  private async ensureExportDir(): Promise<string> {
    const dir = join(process.cwd(), 'exports');
    await mkdir(dir, { recursive: true });
    return dir;
  }

  async createExportTask(params: {
    type: string;
    format: string;
    month?: string;
    userId: number;
  }) {
    const { type, format, month, userId } = params;

    if (!type || !format) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_PARAM_MISSING, message: '缺少导出参数' });
    }

    const validTypes = ['attendance-monthly', 'labor-cost'];
    if (!validTypes.includes(type)) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_TYPE_UNSUPPORTED, message: '不支持的导出类型' });
    }

    const validFormats = ['csv', 'xlsx'];
    if (!validFormats.includes(format)) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_FORMAT_UNSUPPORTED, message: '不支持的导出格式' });
    }

    const task = await this.prisma.exportTask.create({
      data: {
        type,
        format,
        month: month || null,
        status: ExportTaskStatus.pending,
        createdBy: userId,
      },
    });

    setImmediate(() => this.processExportTask(task.id, userId).catch(() => {}));

    return {
      taskId: task.id,
      status: task.status,
    };
  }

  private async processExportTask(taskId: number, userId: number) {
    if (this.inFlightExportTasks.has(taskId)) return;
    this.inFlightExportTasks.add(taskId);
    try {
      // CAS 抢占：只有仍处于 pending / processing 的任务才能被本进程处理，
      // 避免多实例轮询时重复生成同一任务
      const claimed = await this.prisma.exportTask.updateMany({
        where: { id: taskId, status: { in: [ExportTaskStatus.pending, ExportTaskStatus.processing] } },
        data: { status: ExportTaskStatus.processing },
      });
      if (claimed?.count === 0) return;

      const task = await this.prisma.exportTask.findUnique({ where: { id: taskId } });
      if (!task) return;

      const month = task.month || '';
      let buffer: Buffer;
      let fileName: string;

      if (task.type === 'attendance-monthly' && task.format === 'csv') {
        const csv = await this.exportAttendanceMonthlyCsv({ month, userId });
        buffer = Buffer.from(csv, 'utf-8');
        fileName = `attendance-monthly-${month}.csv`;
      } else if (task.type === 'attendance-monthly' && task.format === 'xlsx') {
        buffer = await this.exportAttendanceMonthlyXlsx({ month, userId });
        fileName = `attendance-monthly-${month}.xlsx`;
      } else if (task.type === 'labor-cost' && task.format === 'csv') {
        const csv = await this.exportLaborCostCsv({ month, userId });
        buffer = Buffer.from(csv, 'utf-8');
        fileName = `labor-cost-${month}.csv`;
      } else if (task.type === 'labor-cost' && task.format === 'xlsx') {
        buffer = await this.exportLaborCostXlsx({ month, userId });
        fileName = `labor-cost-${month}.xlsx`;
      } else {
        throw new BadRequestException({ code: 5008, message: '不支持的报表类型' });
      }

      const dir = await this.ensureExportDir();
      const filePath = join(dir, `${taskId}-${fileName}`);
      // 异步写文件，避免大 xlsx 生成期间阻塞事件循环
      await writeFile(filePath, buffer);

      const downloadUrl = `/api/v1/reports/export/${taskId}/download`;

      await this.prisma.exportTask.update({
        where: { id: taskId },
        data: {
          status: ExportTaskStatus.completed,
          fileName,
          filePath,
          fileSize: buffer.length,
          downloadUrl,
        },
      });
    } catch (e) {
      const task = await this.prisma.exportTask.findUnique({ where: { id: taskId } });
      if (!task) return;

      const currentRetryCount = task.retryCount || 0;
      const maxRetries = task.maxRetries || 3;

      if (currentRetryCount < maxRetries) {
        // 失败重排回 pending 并落库重试次数：由定时派发器接手（不依赖进程内 setTimeout，
        // 进程重启后仍会继续重试）
        this.logger.log(`导出任务 ${taskId} 失败，已重新排队 (${currentRetryCount + 1}/${maxRetries})`);
        await this.prisma.exportTask
          .update({
            where: { id: taskId },
            data: {
              status: ExportTaskStatus.pending,
              retryCount: { increment: 1 },
              errorMsg: errorMessage(e) || 'export failed',
            },
          })
          .catch(() => {});
        return;
      }

      await this.prisma.exportTask.update({
        where: { id: taskId },
        data: {
          status: ExportTaskStatus.failed,
          errorMsg: errorMessage(e) || 'export failed',
        },
      }).catch(() => {});
    } finally {
      this.inFlightExportTasks.delete(taskId);
    }
  }

  async retryTask(taskId: number, userId: number) {
    const task = await this.prisma.exportTask.findUnique({ where: { id: taskId } });
    if (!task || task.createdBy !== userId) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_TASK_NOT_FOUND, message: '导出任务不存在' });
    }
    if (task.status !== ExportTaskStatus.failed) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_TASK_NOT_RETRYABLE, message: '只有失败的任务才能重试' });
    }

    await this.prisma.exportTask.update({
      where: { id: taskId },
      data: {
        status: ExportTaskStatus.pending,
        errorMsg: null,
        fileName: null,
        filePath: null,
        fileSize: null,
        downloadUrl: null,
      },
    });

    setImmediate(() => this.processExportTask(taskId, userId).catch(() => {}));

    return {
      taskId: task.id,
      status: ExportTaskStatus.pending,
      retryCount: task.retryCount + 1,
    };
  }

  async getTaskStatus(taskId: number, userId: number) {
    const task = await this.prisma.exportTask.findUnique({ where: { id: taskId } });
    if (!task || task.createdBy !== userId) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_TASK_NOT_FOUND, message: '导出任务不存在' });
    }
    return {
      taskId: task.id,
      status: task.status,
      fileName: task.fileName,
      downloadUrl: task.downloadUrl,
      fileSize: task.fileSize,
      errorMsg: task.errorMsg,
      retryCount: task.retryCount,
      maxRetries: task.maxRetries,
      createdAt: task.createdAt,
    };
  }

  async listTasks(userId: number, page = 1, pageSize = 20) {
    // 分页参数归一化：非有限值 / 非正数回落默认，小数向下取整，避免 skip/take 出现 Infinity/小数
    const normalizePage = (value: number, fallback: number, max?: number): number => {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 1) return fallback;
      const floored = Math.floor(n);
      return max !== undefined && floored > max ? max : floored;
    };
    const safePage = normalizePage(page, 1);
    const safePageSize = normalizePage(pageSize, 20, 100);
    const where = { createdBy: userId };
    const [list, total] = await Promise.all([
      this.prisma.exportTask.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
        select: {
          id: true,
          type: true,
          format: true,
          month: true,
          status: true,
          fileName: true,
          downloadUrl: true,
          retryCount: true,
          maxRetries: true,
          errorMsg: true,
          createdAt: true,
        },
      }),
      this.prisma.exportTask.count({ where }),
    ]);
    return { list, total, page: safePage, pageSize: safePageSize };
  }

  async getTaskFilePath(taskId: number, userId: number) {
    const task = await this.prisma.exportTask.findUnique({ where: { id: taskId } });
    if (!task || task.createdBy !== userId) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_TASK_NOT_FOUND, message: '导出任务不存在' });
    }
    if (task.status !== ExportTaskStatus.completed || !task.filePath) {
      throw new BadRequestException({ code: ERROR_CODES.REPORT_FILE_NOT_READY, message: '导出文件未就绪' });
    }
    return { filePath: task.filePath, fileName: task.fileName! };
  }
}

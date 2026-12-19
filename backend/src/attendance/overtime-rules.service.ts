import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ERROR_CODES } from '../common/error-codes';
import { errorCode } from '../common/error.util';
import { AttendanceSettingsService } from './settings.service';
import { toRuleFields } from './overtime-rules';

/** 设置页「新增覆盖」下拉首屏员工数上限，避免一次加载全量员工 */
const DEFAULT_EMPLOYEE_OPTION_LIMIT = 50;

export interface UpsertOvertimeRuleInput {
  compensationMode?: 'keep' | 'auto_comp_time' | 'auto_overtime_pay' | null;
  overtimeRate?: number | null;
  weekdayRate?: number | null;
  weekendRate?: number | null;
  holidayRate?: number | null;
  remark?: string | null;
}

@Injectable()
export class OvertimeRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settingsService: AttendanceSettingsService,
  ) {}

  /** 全局设置 + 部门覆盖列表 + 员工覆盖列表（员工选项仅返回受限首屏，搜索走 employee-options） */
  async listRules(params?: { keyword?: string; page?: number; pageSize?: number }) {
    const settings = await this.settingsService.getSettings();
    const keyword = params?.keyword?.trim();
    const keywordLower = keyword?.toLowerCase();
    const [rules, departments] = await Promise.all([
      this.prisma.overtimeCompensationRule.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.department.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, parentId: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    const deptMap = new Map(departments.map((d) => [d.id, d]));

    const employeeRuleIds = Array.from(
      new Set(rules.filter((r) => r.scope === 'employee').map((r) => r.targetId)),
    );
    const optionWhere: Prisma.EmployeeWhereInput = keyword
      ? { OR: [{ name: { contains: keyword } }, { employeeNo: { contains: keyword } }] }
      : {};
    const [ruleEmployees, optionEmployees, optionEmployeeTotal] = await Promise.all([
      employeeRuleIds.length > 0
        ? this.prisma.employee.findMany({
            where: { id: { in: employeeRuleIds } },
            select: { id: true, employeeNo: true, name: true, departmentId: true },
            orderBy: { id: 'asc' },
          })
        : Promise.resolve([]),
      this.prisma.employee.findMany({
        where: optionWhere,
        select: { id: true, employeeNo: true, name: true, departmentId: true },
        orderBy: { id: 'asc' },
        take: DEFAULT_EMPLOYEE_OPTION_LIMIT,
      }),
      this.prisma.employee.count({ where: optionWhere }),
    ]);
    const empMap = new Map(ruleEmployees.map((e) => [e.id, e]));

    const matchDept = (name: string) => !keywordLower || name.toLowerCase().includes(keywordLower);
    const matchEmp = (e?: { employeeNo: string; name: string }) =>
      !keywordLower ||
      !e ||
      e.name.toLowerCase().includes(keywordLower) ||
      e.employeeNo.toLowerCase().includes(keywordLower);

    const departmentRules = rules
      .filter((r) => r.scope === 'department')
      .map((r) => ({
        id: r.id,
        scope: r.scope,
        targetId: r.targetId,
        targetName: deptMap.get(r.targetId)?.name ?? `部门#${r.targetId}`,
        parentId: deptMap.get(r.targetId)?.parentId ?? null,
        ...toRuleFields(r),
        remark: r.remark,
        updatedBy: r.updatedBy,
        updatedAt: r.updatedAt,
      }))
      .filter((r) => matchDept(r.targetName));

    const employeeRules = rules
      .filter((r) => r.scope === 'employee')
      .map((r) => {
        const emp = empMap.get(r.targetId);
        return {
          id: r.id,
          scope: r.scope,
          targetId: r.targetId,
          targetName: emp ? `${emp.name}（${emp.employeeNo}）` : `员工#${r.targetId}`,
          departmentId: emp?.departmentId ?? null,
          ...toRuleFields(r),
          remark: r.remark,
          updatedBy: r.updatedBy,
          updatedAt: r.updatedAt,
        };
      })
      .filter((r) => matchEmp(empMap.get(r.targetId)));

    return {
      global: {
        overtimeRate: settings.overtimeRate,
        overtimeWeekdayRate: settings.overtimeWeekdayRate,
        overtimeWeekendRate: settings.overtimeWeekendRate,
        overtimeHolidayRate: settings.overtimeHolidayRate,
        overtimeCompensationMode: settings.overtimeCompensationMode,
        overtimeKeepExpireAction: settings.overtimeKeepExpireAction,
        resignPendingAction: settings.resignPendingAction,
        compTimeCashoutRate: settings.compTimeCashoutRate,
        compTimeCashableSources: settings.compTimeCashableSources,
      },
      departments: departmentRules,
      employees: employeeRules,
      // 供设置页「新增覆盖」下拉选择目标（员工仅首屏，更多通过 employee-options 搜索）
      options: {
        departments: departments.map((d) => ({ id: d.id, name: d.name, parentId: d.parentId })),
        employees: optionEmployees.map((e) => ({
          id: e.id,
          name: e.name,
          employeeNo: e.employeeNo,
          departmentId: e.departmentId,
        })),
        employeeTotal: optionEmployeeTotal,
      },
    };
  }

  /** 员工覆盖目标搜索分页（设置页下拉远程搜索，避免全量加载员工） */
  async listEmployeeOptions(params?: { keyword?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, Number(params?.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params?.pageSize) || 20));
    const keyword = params?.keyword?.trim();
    const where: Prisma.EmployeeWhereInput = keyword
      ? { OR: [{ name: { contains: keyword } }, { employeeNo: { contains: keyword } }] }
      : {};
    const [list, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        select: { id: true, name: true, employeeNo: true, departmentId: true },
        orderBy: { id: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.employee.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  async updateGlobal(data: Record<string, number | boolean | string | null>, userId: number) {
    return this.settingsService.updateSettings(data, userId);
  }

  async upsertRule(
    scope: 'department' | 'employee',
    targetId: number,
    input: UpsertOvertimeRuleInput,
    userId: number,
  ) {
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '目标 ID 无效' });
    }
    if (scope === 'department') {
      const dept = await this.prisma.department.findUnique({ where: { id: targetId } });
      if (!dept) {
        throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '部门不存在' });
      }
    } else if (scope === 'employee') {
      const emp = await this.prisma.employee.findUnique({ where: { id: targetId } });
      if (!emp) {
        throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '员工不存在' });
      }
    } else {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '不支持的配置范围' });
    }

    const toDecimal = (value: number | null | undefined) =>
      value === undefined ? undefined : value === null ? null : new Prisma.Decimal(value);

    const createData = {
      scope,
      targetId,
      compensationMode: input.compensationMode ?? null,
      overtimeRate: toDecimal(input.overtimeRate) ?? null,
      weekdayRate: toDecimal(input.weekdayRate) ?? null,
      weekendRate: toDecimal(input.weekendRate) ?? null,
      holidayRate: toDecimal(input.holidayRate) ?? null,
      remark: input.remark ?? null,
      updatedBy: userId,
    };
    const updateData: Prisma.OvertimeCompensationRuleUpdateInput = {
      ...(input.compensationMode !== undefined ? { compensationMode: input.compensationMode } : {}),
      ...(input.overtimeRate !== undefined ? { overtimeRate: toDecimal(input.overtimeRate) } : {}),
      ...(input.weekdayRate !== undefined ? { weekdayRate: toDecimal(input.weekdayRate) } : {}),
      ...(input.weekendRate !== undefined ? { weekendRate: toDecimal(input.weekendRate) } : {}),
      ...(input.holidayRate !== undefined ? { holidayRate: toDecimal(input.holidayRate) } : {}),
      ...(input.remark !== undefined ? { remark: input.remark } : {}),
      updatedBy: userId,
    };

    // 并发首次创建同一 (scope,targetId) 时，upsert 的 create 分支可能命中 P2002；
    // 此时说明记录已被另一请求创建，回退为 update 保证最终一致。
    let saved;
    try {
      saved = await this.prisma.overtimeCompensationRule.upsert({
        where: { scope_targetId: { scope, targetId } },
        create: createData,
        update: updateData,
      });
    } catch (err) {
      if (errorCode(err) !== 'P2002') throw err;
      saved = await this.prisma.overtimeCompensationRule.update({
        where: { scope_targetId: { scope, targetId } },
        data: updateData,
      });
    }
    return {
      id: saved.id,
      scope: saved.scope,
      targetId: saved.targetId,
      ...toRuleFields(saved),
      remark: saved.remark,
      updatedBy: saved.updatedBy,
      updatedAt: saved.updatedAt,
    };
  }

  async deleteRule(scope: string, targetId: number) {
    if (scope !== 'department' && scope !== 'employee') {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '不支持的配置范围' });
    }
    const result = await this.prisma.overtimeCompensationRule.deleteMany({
      where: { scope, targetId },
    });
    return { deleted: result.count };
  }
}

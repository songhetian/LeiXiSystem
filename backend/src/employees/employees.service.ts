import { Injectable, ConflictException, NotFoundException, ForbiddenException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { Employee, EmployeeStatus, Prisma } from '@prisma/client';
import { ERROR_CODES } from '../common/error-codes';
import { beijingNow } from '../common/date.util';
import * as ExcelJS from 'exceljs';
import { applyExcelWatermark } from '../common/export-watermark.util';
import { errorCode, errorMessage } from '../common/error.util';
import { buildSalaryPreview, type SalaryItemLike } from './salary-preview';
import { generateUniqueEmployeeNo } from '../common/employee-no.util';
import { ResignSettlementService } from './resign-settlement.service';

// 员工聚合根服务（S03）：CRUD + 离职状态机 + 部门数据隔离（ADR-0010，经 DataScopeService 统一注入）
@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    @Optional() private readonly resignSettlementService?: ResignSettlementService,
  ) {}

  // 薪资生效月：默认次月（发薪「本月发上月」，8 月改薪 → 9 月计薪月生效 → 10 月发放）
  // 必须按北京时间取「当前年月」：UTC 容器在北京时间每月 1 日 00:00~08:00 仍停在上月末，
  // 用本地时区 getter 会把生效月算成当月，导致提前一个月生效发薪。
  private nextEffectiveMonth(date = new Date()): string {
    const { year, month } = beijingNow(date);
    // month 为 1-based 当前月，其 0-based 索引正好等于「下个月」的月份索引；
    // 以本地时区构造再以本地 getter 读回，属自洽往返，与服务器时区无关。
    const d = new Date(year, month, 1);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${d.getFullYear()}-${mm}`;
  }

  /** 员工工号自动生成：4 位大写字母 + 4 位数字，排除 I/O/0/1，全局唯一 */
  private async generateEmployeeNo(): Promise<string> {
    return generateUniqueEmployeeNo(async (no) => {
      const exists = await this.prisma.employee.findUnique({
        where: { employeeNo: no },
        select: { id: true },
      });
      return !!exists;
    });
  }

  /** 校验考勤组存在，避免无效 attendanceGroupId 触发 Prisma P2003 变成 500 */
  private async assertAttendanceGroupExists(attendanceGroupId: unknown) {
    if (attendanceGroupId === undefined || attendanceGroupId === null) return;
    const id = Number(attendanceGroupId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '考勤组无效' });
    }
    const group = await this.prisma.attendanceGroup.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!group) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '考勤组不存在' });
    }
  }

  async create(dto: any) {
    const explicitNo = dto.employeeNo?.trim();
    const { employeeNo: _ignored, tagIds, ...rest } = dto;
    if (dto.salary !== undefined && Number(dto.salary) < 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '员工薪资不能为负' });
    }
    await this.assertAttendanceGroupExists(dto.attendanceGroupId);

    // 自动生成工号在并发下可能命中唯一索引冲突（P2002），重新生成并重试；显式传入的工号冲突则直接抛出。
    let employeeNo = explicitNo || (await this.generateEmployeeNo());
    for (let attempt = 0; attempt < 3; attempt++) {
      const exists = await this.prisma.employee.findUnique({ where: { employeeNo } });
      if (exists) {
        if (explicitNo) throw new ConflictException({ code: ERROR_CODES.EMPLOYEE_NO_EXISTS });
        employeeNo = await this.generateEmployeeNo();
        continue;
      }
      try {
        return await this.prisma.employee.create({
          data: {
            ...rest,
            employeeNo,
            hireDate: new Date(dto.hireDate),
            // 标签多对多：嵌套创建员工-标签关联
            ...(Array.isArray(tagIds) && tagIds.length
              ? { tagRelations: { create: (tagIds as number[]).map((tagId) => ({ tagId })) } }
              : {}),
          },
        });
      } catch (err) {
        if (explicitNo || errorCode(err) !== 'P2002') throw err;
        employeeNo = await this.generateEmployeeNo();
      }
    }
    throw new ConflictException({ code: ERROR_CODES.EMPLOYEE_NO_EXISTS });
  }

  async getByUserId(userId: number) {
    const employee = await this.prisma.employee.findFirst({
      where: { userId },
      include: {
        department: { select: { id: true, name: true, parentId: true } },
        position: { select: { id: true, name: true } },
        attendanceGroup: { select: { id: true, name: true } },
        // 邮箱归属 User 模型，随档案一并返回，供「个人资料」页展示（此前前端只能 as any 读）
        user: { select: { email: true } },
      },
    });
    if (!employee) {
      throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND });
    }
    return employee;
  }

  async getMyInfo(userId: number) {
    return this.getByUserId(userId);
  }

  async updateMyProfile(
    userId: number,
    data: {
      phone?: string;
      address?: string;
      email?: string;
      emergencyContact?: string;
      emergencyPhone?: string;
    },
  ) {
    const employee = await this.prisma.employee.findFirst({
      where: { userId },
    });
    if (!employee) {
      throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '未找到员工档案' });
    }

    // Employee 表可自助修改的字段白名单（禁改薪资/部门/职位/状态等敏感项）。
    // ⚠️ 此前白名单误写了 Employee 表并不存在的 `email` / `bankAccount` / `bankName`：
    // 由于入口处用 `as any` 赋值，编译期无感，但提交这些字段时 Prisma 会抛
    // PrismaClientValidationError（HTTP 500）。现按真实表结构调整：
    // `email` 归属 User 模型（与报表导出 `e.user?.email`、入职登记同源），单独更新。
    const ALLOWED_FIELDS = ['phone', 'address', 'emergencyContact', 'emergencyPhone'] as const;

    const updateData: Prisma.EmployeeUpdateInput = {};
    for (const field of ALLOWED_FIELDS) {
      const value = data[field];
      if (value !== undefined) {
        updateData[field] = value;
      }
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (data.email !== undefined) {
          await tx.user.update({ where: { id: userId }, data: { email: data.email } });
        }
        const result = await tx.employee.update({
          where: { id: employee.id },
          data: updateData,
          include: {
            department: { select: { id: true, name: true, parentId: true } },
            position: { select: { id: true, name: true } },
            user: { select: { email: true } },
          },
        });
        await this.recordChangeLogsWithTx(tx, employee.id, employee, updateData, userId, 'self_update');
        return result;
      });

      return updated;
    } catch (e) {
      // User.email 唯一索引冲突 → 明确的业务冲突，而非 500
      if (errorCode(e) === 'P2002') {
        throw new ConflictException({ code: ERROR_CODES.EMPLOYEE_EMAIL_EXISTS, message: '该邮箱已被其他账号使用' });
      }
      throw e;
    }
  }

  /**
   * 在职员工轻量选项（供下拉选择/批量开通等场景）：
   * 不走分页（避免 100 条上限截断），只返回 id/姓名/工号/部门，受数据范围约束。
   */
  async options(userId: number) {
    const scope = await this.visibleScope(userId);
    const where: any = { status: 'active' };
    if (scope.selfEmployeeId) {
      where.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.departmentId = { in: scope.ids };
    }
    return this.prisma.employee.findMany({
      where,
      select: { id: true, name: true, employeeNo: true, departmentId: true },
      orderBy: { id: 'asc' },
      take: 5000,
    });
  }

  async list(userId: number, query: {
    page: number;
    pageSize: number;
    keyword?: string;
    departmentId?: number | string;
    positionId?: number | string;
    attendanceGroupId?: number | string;
    status?: string;
    rating?: number | string;
    dateFrom?: string;
    dateTo?: string;
  }) {
    const scope = await this.visibleScope(userId);
    const where: any = {};
    if (scope.selfEmployeeId) {
      where.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.departmentId = { in: scope.ids };
    }
    // 多维度过滤：与数据范围叠加（AND）；部门过滤越出可视范围时置空查询结果，杜绝越权
    if (query.departmentId !== undefined && query.departmentId !== null && query.departmentId !== '') {
      const fid = Number(query.departmentId);
      if (scope.all || scope.ids.includes(fid)) {
        where.departmentId = fid;
      } else if (!scope.all) {
        where.departmentId = -1;
      }
    }
    if (query.positionId !== undefined && query.positionId !== null && query.positionId !== '') {
      where.positionId = Number(query.positionId);
    }
    if (query.attendanceGroupId !== undefined && query.attendanceGroupId !== null && query.attendanceGroupId !== '') {
      where.attendanceGroupId = Number(query.attendanceGroupId);
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.rating !== undefined && query.rating !== null && query.rating !== '') {
      where.rating = Number(query.rating);
    }
    // 入职时间范围筛选（dateFrom/dateTo，支持单边）
    if (query.dateFrom || query.dateTo) {
      const range: any = {};
      if (query.dateFrom) range.gte = new Date(query.dateFrom);
      if (query.dateTo) range.lte = new Date(query.dateTo);
      where.hireDate = range;
    }
    if (query.keyword) {
      where.OR = [
        { employeeNo: { contains: query.keyword } },
        { name: { contains: query.keyword } },
      ];
    }
    const [list, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        select: {
          id: true,
          employeeNo: true,
          name: true,
          departmentId: true,
          positionId: true,
          attendanceGroupId: true,
          hireDate: true,
          resignDate: true,
          phone: true,
          status: true,
          rating: true,
          createdAt: true,
          updatedAt: true,
          department: {
            select: { id: true, name: true, parentId: true },
          },
          position: {
            select: { id: true, name: true },
          },
          attendanceGroup: {
            select: { id: true, name: true },
          },
          tagRelations: {
            select: { tag: { select: { id: true, name: true, color: true } } },
          },
        },
        orderBy: { id: 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.employee.count({ where }),
    ]);
    // 契约对齐：于嵌套 department/position 之上派生扁平化 name，避免前端读取 undefined
    const formattedList = list.map((emp) => ({
      ...emp,
      departmentName: emp.department?.name || '',
      positionName: emp.position?.name || '',
      attendanceGroupName: emp.attendanceGroup?.name || '',
      tags: emp.tagRelations?.map((r) => r.tag) ?? [],
    }));
    return { list: formattedList, total, page: query.page, pageSize: query.pageSize };
  }

  async detail(userId: number, id: number) {
    const scope = await this.visibleScope(userId);
    const employee = await this.prisma.employee.findUnique({
      where: { id },
      include: {
        department: true,
        position: true,
        attendanceGroup: { select: { id: true, name: true } },
        tagRelations: { include: { tag: true } },
      },
    });
    if (!employee) throw new NotFoundException({ code: 1002, message: '员工不存在' });
    if (scope.selfEmployeeId) {
      if (employee.id !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: 5003, message: '无权限访问该数据' });
      }
    } else if (!scope.all && !scope.ids.includes(employee.departmentId)) {
      // ADR-0010：员工存在但不在调用者数据范围内 → 行级越权，返回 5003（非 1002）
      throw new ForbiddenException({ code: 5003, message: '无权限访问该数据' });
    }
    return { ...employee, tags: employee.tagRelations?.map((r) => r.tag) ?? [] };
  }

  /**
   * 改薪前预览：返回当前工资构成 + 改后预估对比（HR 提交前弹窗确认用）。
   * 只读、不写库；越权校验与 detail 同口径（ADR-0010）。
   * 「改动前」口径优先取最近一条生效薪资调整（计薪月生效值），无则回退员工当前 salary。
   */
  async salaryPreview(
    userId: number,
    id: number,
    dto: { newSalary: number; effectiveMonth?: string },
  ) {
    const scope = await this.visibleScope(userId);
    const employee = await this.prisma.employee.findUnique({ where: { id } });
    if (!employee) throw new NotFoundException({ code: 1002, message: '员工不存在' });
    if (scope.selfEmployeeId) {
      if (employee.id !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: 5003, message: '无权限访问该数据' });
      }
    } else if (!scope.all && !scope.ids.includes((employee as any).departmentId)) {
      throw new ForbiddenException({ code: 5003, message: '无权限访问该数据' });
    }
    if (!Number.isFinite(Number(dto.newSalary)) || Number(dto.newSalary) < 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '新薪资必须是非负数值' });
    }

    // 最近一条生效薪资调整作为「改动前」基本工资口径
    const adjustment = await this.prisma.salaryAdjustment.findFirst({
      where: { employeeId: id },
      orderBy: [{ effectiveMonth: 'desc' }, { createdAt: 'desc' }],
      select: { amount: true },
    });
    const effectiveSalary = adjustment ? Number(adjustment.amount) : null;

    // 最近一期工资条构成：只取 itemsJson，本地解析（{items, meta} 或直接数组）
    const payslip = await this.prisma.payslip.findFirst({
      where: { employeeId: id },
      orderBy: { month: 'desc' },
      select: { itemsJson: true },
    });
    let items: SalaryItemLike[] = [];
    if (payslip?.itemsJson) {
      try {
        const parsed = JSON.parse(payslip.itemsJson);
        const raw = Array.isArray(parsed) ? parsed : parsed?.items;
        if (Array.isArray(raw)) {
          items = raw
            .filter((i: any) => i && typeof i.itemCode === 'string')
            .map((i: any) => ({
              itemCode: String(i.itemCode),
              itemName: String(i.itemName ?? i.itemCode),
              amount: Number(i.amount) || 0,
            }));
        }
      } catch {
        // items_json 损坏时降级为空构成，由纯函数补 base 项，不阻断预览
        items = [];
      }
    }

    return buildSalaryPreview({
      currentSalary: Number((employee as any).salary) || 0,
      effectiveSalary,
      items,
      newSalary: Number(dto.newSalary),
      effectiveMonth: dto.effectiveMonth || this.nextEffectiveMonth(),
    });
  }

  async update(id: number, dto: any, userId: number) {
    const scope = await this.visibleScope(userId);
    const employee = await this.getActive(id);
    // IDOR fix: verify the employee is in the caller's data scope
    if (scope.selfEmployeeId) {
      if (employee.id !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权操作其他员工的数据' });
      }
    } else if (!scope.all && !scope.ids.includes(employee.departmentId)) {
      throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权操作其他员工的数据' });
    }
    if (dto.salary !== undefined && Number(dto.salary) < 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '员工薪资不能为负' });
    }
    await this.assertAttendanceGroupExists(dto.attendanceGroupId);
    // tagIds 不进 employee.update 标量字段，事务内单独重建关联
    // effectiveMonth：薪资生效月，默认次月；不参与 employee.update 标量字段
    const { tagIds, effectiveMonth, ...updateDto } = dto;
    // 判断薪资是否发生变化（需写入薪资调整留痕）
    const salaryChanged =
      updateDto.salary !== undefined &&
      Number(updateDto.salary) !== Number(employee.salary);
    const effMonth = effectiveMonth ?? this.nextEffectiveMonth();
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.employee.update({ where: { id: employee.id }, data: updateDto });
      // 薪资调整留痕：改薪写一条带生效月；8 月改薪 → 9 月计薪月生效 → 10 月发放
      if (salaryChanged) {
        await tx.salaryAdjustment.create({
          data: {
            employeeId: employee.id,
            amount: Number(updateDto.salary),
            effectiveMonth: effMonth,
            remark: effectiveMonth
              ? `指定生效月 ${effMonth}`
              : `默认次月生效（${effMonth}）`,
            changedBy: userId,
          },
        });
      }
      // 标签多对多：未传 tagIds 时保持原样；传入时全量清空重建
      if (Array.isArray(tagIds)) {
        await tx.employeeTagRelation.deleteMany({ where: { employeeId: employee.id } });
        if (tagIds.length > 0) {
          await tx.employeeTagRelation.createMany({
            data: (tagIds as number[]).map((tagId) => ({ employeeId: employee.id, tagId })),
          });
        }
      }
      await this.recordChangeLogsWithTx(tx, employee.id, employee, updateDto, userId, 'admin_update');
      return result;
    });
    return updated;
  }

  async resign(
    id: number,
    userId: number,
    data: { resignDate?: string; reason?: string } = {},
  ) {
    const scope = await this.visibleScope(userId);
    const employee = await this.getActive(id);
    if (scope.selfEmployeeId) {
      if (employee.id !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权操作其他员工的数据' });
      }
    } else if (!scope.all && !scope.ids.includes(employee.departmentId)) {
      throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权操作其他员工的数据' });
    }
    const resignDate = data.resignDate ? new Date(data.resignDate) : new Date();
    const dbData = {
      status: EmployeeStatus.resigned,
      resignDate,
    };
    // 离职原因记入变更流水（字段名 resignReason），便于履历查看离职缘由
    const resignReason = data.reason?.trim();
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.employee.update({
        where: { id: employee.id },
        data: dbData,
      });
      const extraLogs = resignReason
        ? [{
            employeeId: employee.id,
            field: 'resignReason',
            oldValue: null,
            newValue: resignReason,
            changedBy: userId,
            changeType: 'resign',
          }]
        : [];
      await this.recordChangeLogsWithTx(tx, employee.id, employee, dbData, userId, 'resign', extraLogs);
      return result;
    });
    // 办理离职后自动执行离职结算（ADR-0044，幂等）
    if (this.resignSettlementService) {
      await this.resignSettlementService.settle(employee.id, userId);
    }
    return updated;
  }

  async restore(id: number, userId: number) {
    const scope = await this.visibleScope(userId);
    const employee = await this.prisma.employee.findUnique({ where: { id } });
    if (!employee) throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '员工不存在' });
    if (scope.selfEmployeeId) {
      if (employee.id !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权操作其他员工的数据' });
      }
    } else if (!scope.all && !scope.ids.includes(employee.departmentId)) {
      throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权操作其他员工的数据' });
    }
    if (employee.status !== EmployeeStatus.resigned) {
      throw new ConflictException({ code: ERROR_CODES.EMPLOYEE_NOT_RESIGNED, message: '员工未离职，不可恢复' });
    }
    const updateData = { status: EmployeeStatus.active, resignDate: null };
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.employee.update({
        where: { id: employee.id },
        data: updateData,
      });
      await this.recordChangeLogsWithTx(tx, employee.id, employee, updateData, userId, 'restore');
      return result;
    });
    // 复职/重聘：作废原离职结算单（保留历史），恢复员工后续加班/调休申请资格
    if (this.resignSettlementService) {
      await this.resignSettlementService.voidActiveForRehire(employee.id, userId);
    }
    return updated;
  }

  // 批量状态更新（对齐老项目「一键在职/离休」）：仅处理数据范围内的员工，越权自动跳过
  async batchUpdateStatus(
    userId: number,
    input: { ids: number[]; status: 'active' | 'resigned' },
  ): Promise<{ success: number; skipped: number }> {
    const { ids, status } = input;
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '请选择要操作的员工' });
    }
    if (status !== EmployeeStatus.active && status !== EmployeeStatus.resigned) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '不支持的批量状态' });
    }
    const scope = await this.visibleScope(userId);
    const employees = await this.prisma.employee.findMany({ where: { id: { in: ids } } });
    // 数据范围过滤：仅操作可见部门（或本人）内的员工
    const scoped = employees.filter(
      (emp) => scope.all || scope.selfEmployeeId === emp.id || scope.ids.includes(emp.departmentId),
    );
    const changeType = status === EmployeeStatus.resigned ? 'resign' : 'restore';
    await this.prisma.$transaction(async (tx) => {
      for (const emp of scoped) {
        const updateData: any = { status };
        if (status === EmployeeStatus.resigned) {
          updateData.resignDate = new Date();
        } else {
          updateData.resignDate = null;
        }
        const updated = await tx.employee.update({ where: { id: emp.id }, data: updateData });
        await this.recordChangeLogsWithTx(tx, emp.id, emp, updateData, userId, changeType);
        void updated;
      }
    });
    // 批量恢复在职：同样作废原离职结算单
    if (status === EmployeeStatus.active && this.resignSettlementService) {
      for (const emp of scoped) {
        await this.resignSettlementService.voidActiveForRehire(emp.id, userId);
      }
    }
    return { success: scoped.length, skipped: ids.length - scoped.length };
  }

  // 批量调整部门/岗位/职级（仅接受明确允许的字段），逐人校验数据范围并记录变更流水
  async batchUpdate(
    userId: number,
    input: { ids: number[]; data: { departmentId?: number; positionId?: number | null; rating?: number } },
  ): Promise<{ success: number; skipped: number }> {
    const { ids, data } = input;
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '请选择要操作的员工' });
    }
    const ALLOWED = ['departmentId', 'positionId', 'rating'] as const;
    const updateData: any = {};
    for (const key of ALLOWED) {
      if (data[key] !== undefined) updateData[key] = data[key];
    }
    if (Object.keys(updateData).length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '请选择要调整的字段' });
    }

    const scope = await this.visibleScope(userId);
    const employees = await this.prisma.employee.findMany({ where: { id: { in: ids } } });
    const scoped = employees.filter(
      (emp) => scope.all || scope.selfEmployeeId === emp.id || scope.ids.includes(emp.departmentId),
    );

    await this.prisma.$transaction(async (tx) => {
      for (const emp of scoped) {
        const updated = await tx.employee.update({ where: { id: emp.id }, data: updateData });
        await this.recordChangeLogsWithTx(tx, emp.id, emp, updateData, userId, 'batch_update');
        void updated;
      }
    });
    return { success: scoped.length, skipped: ids.length - scoped.length };
  }

  // 离职状态机：仅 active 可修改/离职
  private async getActive(id: number): Promise<Employee> {
    const employee = await this.prisma.employee.findUnique({ where: { id } });
    if (!employee) throw new NotFoundException({ code: 1002, message: '员工不存在' });
    if (employee.status === EmployeeStatus.resigned) {
      throw new ConflictException({ code: 1004, message: '员工已离职，不可操作' });
    }
    return employee;
  }

  // ADR-0010：可见部门范围（统一经 DataScopeService）
  private async visibleScope(userId: number) {
    return this.dataScope.visibleScope(userId);
  }

  async getChangeLogs(userId: number, employeeId: number) {
    const scope = await this.visibleScope(userId);
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) throw new NotFoundException({ code: 1002, message: '员工不存在' });
    if (scope.selfEmployeeId) {
      if (employee.id !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: 5003, message: '无权限访问该数据' });
      }
    } else if (!scope.all && !scope.ids.includes(employee.departmentId)) {
      throw new ForbiddenException({ code: 5003, message: '无权限访问该数据' });
    }
    return this.prisma.employeeChangeLog.findMany({
      where: { employeeId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // 批量变动记录流水（对齐 EmployeeChanges）：全员工分页展示，按 changeType/关键字过滤，经数据范围隔离
  async listChangeLogs(userId: number, query: {
    page: number;
    pageSize: number;
    changeType?: string;
    keyword?: string;
    departmentId?: number | string;
  }) {
    const scope = await this.visibleScope(userId);
    const where: Prisma.EmployeeChangeLogWhereInput = {};
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }
    // 部门过滤与数据范围叠加（AND）；越出可视范围时置空结果，杜绝越权
    if (query.departmentId !== undefined && query.departmentId !== null && query.departmentId !== '') {
      const fid = Number(query.departmentId);
      if (scope.all || scope.ids.includes(fid)) {
        where.employee = { ...(where.employee as object), departmentId: { in: [fid] } };
      } else if (!scope.all) {
        where.employee = { ...(where.employee as object), departmentId: { in: [-1] } };
      }
    }
    if (query.changeType) {
      where.changeType = query.changeType;
    }
    if (query.keyword) {
      where.employee = {
        ...(where.employee as object),
        OR: [
          { name: { contains: query.keyword } },
          { employeeNo: { contains: query.keyword } },
        ],
      };
    }
    const [list, total] = await Promise.all([
      this.prisma.employeeChangeLog.findMany({
        where,
        include: {
          employee: {
            select: {
              employeeNo: true,
              name: true,
              hireDate: true,
              department: { select: { id: true, name: true } },
              position: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.employeeChangeLog.count({ where }),
    ]);
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  private async recordChangeLogs(
    employeeId: number,
    oldEmployee: Employee,
    updateData: Record<string, any>,
    changedBy: number,
    changeType: string,
  ) {
    const changeLogs = this.buildChangeLogs(employeeId, oldEmployee, updateData, changedBy, changeType);
    if (changeLogs.length > 0) {
      await this.prisma.employeeChangeLog.createMany({ data: changeLogs });
    }
  }

  private async recordChangeLogsWithTx(
    tx: any,
    employeeId: number,
    oldEmployee: Employee,
    updateData: Record<string, any>,
    changedBy: number,
    changeType: string,
    extraLogs?: Array<{
      employeeId: number;
      field: string;
      oldValue: string | null;
      newValue: string | null;
      changedBy: number;
      changeType: string;
    }>,
  ) {
    const changeLogs = this.buildChangeLogs(employeeId, oldEmployee, updateData, changedBy, changeType);
    if (extraLogs && extraLogs.length > 0) {
      changeLogs.push(...extraLogs);
    }
    if (changeLogs.length > 0) {
      await tx.employeeChangeLog.createMany({ data: changeLogs });
    }
  }

  private buildChangeLogs(
    employeeId: number,
    oldEmployee: Employee,
    updateData: Record<string, any>,
    changedBy: number,
    changeType: string,
  ): Array<{
    employeeId: number;
    field: string;
    oldValue: string | null;
    newValue: string | null;
    changedBy: number;
    changeType: string;
  }> {
    const changeLogs: Array<{
      employeeId: number;
      field: string;
      oldValue: string | null;
      newValue: string | null;
      changedBy: number;
      changeType: string;
    }> = [];

    for (const [field, newValue] of Object.entries(updateData)) {
      if (newValue === undefined) continue;
      // 字段名来自 updateData 的键（已收敛为 Prisma 入参类型），按索引读取旧值
      const oldValue = (oldEmployee as Record<string, unknown>)[field];
      const oldStr = this.valueToString(oldValue);
      const newStr = this.valueToString(newValue);
      if (oldStr !== newStr) {
        changeLogs.push({
          employeeId,
          field,
          oldValue: oldStr,
          newValue: newStr,
          changedBy,
          changeType,
        });
      }
    }

    return changeLogs;
  }

  private valueToString(value: any): string | null {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  async exportExcel(userId: number): Promise<Buffer> {
    const scope = await this.visibleScope(userId);
    const where: any = { status: EmployeeStatus.active };
    if (scope.selfEmployeeId) {
      where.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.departmentId = { in: scope.ids };
    }
    const employees = await this.prisma.employee.findMany({
      where,
      include: { department: true, position: true },
      orderBy: { id: 'asc' },
    });

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('员工列表');
    sheet.columns = [
      { header: '工号', key: 'employeeNo', width: 15 },
      { header: '姓名', key: 'name', width: 12 },
      { header: '部门', key: 'department', width: 20 },
      { header: '职位', key: 'position', width: 15 },
      { header: '手机号', key: 'phone', width: 15 },
      { header: '入职日期', key: 'hireDate', width: 15 },
      { header: '状态', key: 'status', width: 10 },
    ];
    employees.forEach((e) => {
      sheet.addRow({
        employeeNo: e.employeeNo,
        name: e.name,
        department: e.department?.name || '',
        position: e.position?.name || '',
        phone: e.phone || '',
        hireDate: e.hireDate ? e.hireDate.toISOString().split('T')[0] : '',
        status: e.status === EmployeeStatus.active ? '在职' : '离职',
      });
    });
    // 敏感导出统一加导出水印：导出人姓名/工号 + 导出时间 + 内部资料
    const exporter = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        realName: true,
        username: true,
        employees: { select: { employeeNo: true }, take: 1 },
      },
    });
    applyExcelWatermark(workbook, {
      exporterName: exporter?.realName || exporter?.username || `用户${userId}`,
      exporterEmployeeNo: exporter?.employees?.[0]?.employeeNo ?? null,
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  async importExcel(userId: number, buffer: Buffer): Promise<{ success: number; failed: number; errors: string[] }> {
    const workbook = new ExcelJS.Workbook();
    // exceljs 的 index.d.ts 首行 `declare interface Buffer extends ArrayBuffer {}` 在全局
    // 覆盖了 Node 的 Buffer 类型，两边结构不兼容；此处按 load 的入参类型精确断言，
    // 而不是 `as any`（运行期 exceljs 确实接受 Node Buffer）。
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new BadRequestException({ code: 4000, message: 'Excel 为空' });

    const departments = await this.prisma.department.findMany();
    const positions = await this.prisma.position.findMany();
    const deptMap = new Map(departments.map((d) => [d.name, d.id]));
    const posMap = new Map(positions.map((p) => [p.name, p.id]));

    let success = 0;
    let failed = 0;
    const errors: string[] = [];

    const rows = sheet.getRows(2, sheet.rowCount - 1) || [];
    const parsed: Array<{
      rowNumber: number;
      data: {
        employeeNo: string;
        name: string;
        departmentId: number;
        positionId?: number;
        phone: string | null;
        hireDate: Date;
        status: EmployeeStatus;
      };
    }> = [];
    const seenEmployeeNos = new Set<string>();
    for (const row of rows) {
      const employeeNo = String(row.getCell(1).value || '').trim();
      const name = String(row.getCell(2).value || '').trim();
      const deptName = String(row.getCell(3).value || '').trim();
      const posName = String(row.getCell(4).value || '').trim();
      const phone = String(row.getCell(5).value || '').trim();
      const hireDateStr = String(row.getCell(6).value || '').trim();

      if (!employeeNo || !name) {
        failed++;
        errors.push(`第 ${row.number} 行：工号和姓名必填`);
        continue;
      }
      if (seenEmployeeNos.has(employeeNo)) {
        failed++;
        errors.push(`第 ${row.number} 行：工号「${employeeNo}」在文件中重复`);
        continue;
      }
      const departmentId = deptMap.get(deptName);
      if (!departmentId) {
        failed++;
        errors.push(`第 ${row.number} 行：部门「${deptName}」不存在`);
        continue;
      }
      const positionId = posMap.get(posName) || undefined;
      const hireDate = hireDateStr ? new Date(hireDateStr) : new Date();
      if (Number.isNaN(hireDate.getTime())) {
        failed++;
        errors.push(`第 ${row.number} 行：入职日期格式不正确`);
        continue;
      }
      seenEmployeeNos.add(employeeNo);
      parsed.push({
        rowNumber: row.number,
        data: {
          employeeNo,
          name,
          departmentId,
          positionId,
          phone: phone || null,
          hireDate,
          status: EmployeeStatus.active,
        },
      });
    }

    // 一次查出已存在的工号，避免逐行 create 触发唯一键错误（N+1 写入）
    const existingNos = parsed.length
      ? await this.prisma.employee.findMany({
          where: { employeeNo: { in: parsed.map((p) => p.data.employeeNo) } },
          select: { employeeNo: true },
        })
      : [];
    const existingSet = new Set<string>(existingNos.map((e: any) => e.employeeNo));
    const toCreate: typeof parsed = [];
    for (const item of parsed) {
      if (existingSet.has(item.data.employeeNo)) {
        failed++;
        errors.push(`第 ${item.rowNumber} 行：工号「${item.data.employeeNo}」已存在`);
        continue;
      }
      toCreate.push(item);
    }

    // 批量写入，避免每行一次 INSERT 往返
    const BATCH_SIZE = 500;
    for (let i = 0; i < toCreate.length; i += BATCH_SIZE) {
      const chunk = toCreate.slice(i, i + BATCH_SIZE);
      try {
        const result = await this.prisma.employee.createMany({
          data: chunk.map((item) => item.data),
          skipDuplicates: true,
        });
        const inserted = result?.count ?? 0;
        success += inserted;
        if (inserted < chunk.length) {
          const skipped = chunk.length - inserted;
          failed += skipped;
          errors.push(`有 ${skipped} 条工号并发重复，已跳过`);
        }
      } catch (e) {
        failed += chunk.length;
        errors.push(`批量导入失败：${errorMessage(e) || '导入失败'}`);
      }
    }
    return { success, failed, errors };
  }

  async generateImportTemplate(): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('员工导入模板');

    sheet.columns = [
      { header: '工号', key: 'employeeNo', width: 15 },
      { header: '姓名', key: 'name', width: 12 },
      { header: '部门', key: 'department', width: 20 },
      { header: '职位', key: 'position', width: 15 },
      { header: '手机号', key: 'phone', width: 15 },
      { header: '入职日期', key: 'hireDate', width: 15 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE8EEF7' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

    const exampleRow = sheet.addRow({
      employeeNo: 'E001',
      name: '张三',
      department: '技术部',
      position: '工程师',
      phone: '13800138000',
      hireDate: '2026-01-01',
    });
    exampleRow.font = { color: { argb: 'FF999999' }, italic: true };
    exampleRow.alignment = { vertical: 'middle' };

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }
}

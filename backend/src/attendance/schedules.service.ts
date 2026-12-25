import { Injectable, ConflictException, Logger, UnprocessableEntityException, BadRequestException, NotFoundException, ForbiddenException, Optional, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as ExcelJS from 'exceljs';
import { DataScopeService } from '../common/data-scope.service';
import { applyExcelWatermark } from '../common/export-watermark.util';
import { ERROR_CODES } from '../common/error-codes';
import { ACTIVE_EMPLOYEE_STATUSES } from '../common/employee-status';
import { errorCode } from '../common/error.util';
import { beijingBusinessDate } from '../common/date.util';
import { AttendanceDailyService } from './attendance-daily.service';
import {
  crossDayOverlapMessage,
  dateKey,
  isCrossDayOverlap,
  MAX_SCHEDULE_BATCH_ITEMS,
  MAX_SCHEDULE_BATCH_SPAN_DAYS,
  previousDate,
  spanDays,
  type ShiftWindow,
} from './engine/schedule-conflict';
import { resolveRotationShift } from './engine/rotation';
import { DistributedLockService, LockAcquisitionError } from '../common/distributed-lock.service';

/** 排班写入三元组（单条创建 / 批量 / 编辑统一入参） */
type ScheduleInput = { employeeId: number; shiftId: number; workDate: Date };

// 排班聚合（S04）：员工×日期×班次，uk(employee, workDate)；重复 → 2002（含批量原子性）
@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    private readonly dailyService: AttendanceDailyService,
    @Optional() private readonly lockService?: DistributedLockService,
  ) {}

  /**
   * 排班写操作统一串行化：跨天重叠校验是「读前一天排班 → 判冲突 → 写今天」，
   * 两个并发请求（如同时排 12-05 和 12-06 的跨天班）可能都读到旧数据而同时通过校验。
   * 与班次删除共用同一把 schedule:write 锁；抢锁短暂等待重试，避免高并发直接失败。
   */
  private async withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.lockService) return fn();
    let lastErr: LockAcquisitionError | null = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        return await this.lockService.withLock('schedule:write', 30_000, fn);
      } catch (err) {
        if (!(err instanceof LockAcquisitionError)) throw err;
        lastErr = err;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    throw new HttpException(
      { code: lastErr!.code, message: lastErr!.message },
      HttpStatus.CONFLICT,
    );
  }

  /** 导出排班明细（带导出水印 + 操作审计日志，数据范围与排班日历一致） */
  async exportSchedules(params: {
    userId: number;
    startDate: string;
    endDate: string;
    departmentId?: number;
    keyword?: string;
    ip?: string;
  }): Promise<Buffer> {
    const { userId, startDate, endDate, departmentId, keyword, ip } = params;
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (!startDate || !endDate || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '导出日期区间不合法' });
    }
    const scope = await this.dataScope.visibleScope(userId);
    const empWhere: any = { status: { in: [...ACTIVE_EMPLOYEE_STATUSES] } };
    if (scope.selfEmployeeId) {
      empWhere.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      if (departmentId !== undefined && !scope.ids.includes(departmentId)) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权导出该部门排班' });
      }
      empWhere.departmentId = departmentId !== undefined ? departmentId : { in: scope.ids };
    } else if (departmentId !== undefined) {
      empWhere.departmentId = departmentId;
    }
    const kw = keyword?.trim();
    if (kw) {
      empWhere.OR = [{ name: { contains: kw } }, { employeeNo: { contains: kw } }];
    }
    const employees = await this.prisma.employee.findMany({
      where: empWhere,
      select: { id: true, employeeNo: true, name: true, department: { select: { name: true } } },
      orderBy: { id: 'asc' },
    });
    const empIds = employees.map((e: any) => e.id);
    const schedules = empIds.length
      ? await this.prisma.schedule.findMany({
          where: { employeeId: { in: empIds }, workDate: { gte: start, lte: end } },
          include: { shift: true },
          orderBy: [{ employeeId: 'asc' }, { workDate: 'asc' }],
        })
      : [];
    const empMap = new Map<number, any>(employees.map((e: any) => [e.id, e]));

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('排班');
    sheet.columns = [
      { header: '工号', key: 'employeeNo', width: 15 },
      { header: '姓名', key: 'name', width: 12 },
      { header: '部门', key: 'department', width: 18 },
      { header: '日期', key: 'date', width: 14 },
      { header: '班次', key: 'shift', width: 14 },
      { header: '班次时间', key: 'time', width: 20 },
    ];
    for (const s of schedules as any[]) {
      const emp = empMap.get(s.employeeId);
      const d = new Date(s.workDate);
      const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      sheet.addRow({
        employeeNo: emp?.employeeNo ?? '',
        name: emp?.name ?? '',
        department: emp?.department?.name ?? '',
        date: dateStr,
        shift: s.shift?.name ?? '',
        time: s.shift ? `${s.shift.startTime}-${s.shift.endTime}${s.shift.isNextDay ? ' 次日' : ''}` : '',
      });
    }

    const exporter = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        realName: true,
        username: true,
        employees: { select: { employeeNo: true }, take: 1 },
      },
    });
    applyExcelWatermark(wb, {
      exporterName: exporter?.realName || exporter?.username || `用户${userId}`,
      exporterEmployeeNo: exporter?.employees?.[0]?.employeeNo ?? null,
    });
    const buffer = Buffer.from((await wb.xlsx.writeBuffer()) as any);

    // 导出审计留痕：谁在什么时间导出了哪个范围、多少条
    await this.prisma.operationLog
      .create({
        data: {
          userId,
          username: exporter?.username ?? '',
          module: '考勤管理',
          action: '导出排班表',
          method: 'GET',
          url: '/api/v1/schedules/export',
          ip: ip ?? null,
          params: JSON.stringify({
            startDate,
            endDate,
            departmentId: departmentId ?? null,
            keyword: kw ?? null,
          }),
          result: JSON.stringify({ employees: employees.length, count: schedules.length }),
          status: 'success',
        },
      })
      .catch(() => {});
    return buffer;
  }

  /**
   * 并发 upsert 同一 (employeeId, workDate) 时，双方都可能走 create 分支，
   * 后提交者撞唯一键 P2002；此时退化为 update 覆盖，语义与 upsert 一致。
   */
  private async upsertSchedule(db: any, item: ScheduleInput) {
    const where = {
      employeeId_workDate: { employeeId: item.employeeId, workDate: item.workDate },
    };
    try {
      return await db.schedule.upsert({
        where,
        create: {
          employeeId: item.employeeId,
          shiftId: item.shiftId,
          workDate: item.workDate,
        },
        update: { shiftId: item.shiftId },
      });
    } catch (e) {
      if (errorCode(e) === 'P2002') {
        return db.schedule.update({
          where,
          data: { shiftId: item.shiftId },
        });
      }
      throw e;
    }
  }

  /**
   * 批量写排班：一次查出现有行 → createMany 批量新增 + 按班次分组 updateMany。
   * 原来事务内逐条 upsert，500 条就是 500 次数据库往返；现在固定 1 次查询 + 少量写入。
   * 调用方已持有 schedule:write 锁，并已做跨天重叠校验。
   */
  private async bulkUpsertSchedules(db: any, rows: ScheduleInput[]): Promise<number> {
    if (rows.length === 0) return 0;
    const employeeIds = [...new Set(rows.map((r) => r.employeeId))];
    const workDates = [
      ...new Map(rows.map((r) => [dateKey(r.workDate), r.workDate])).values(),
    ];
    const existing = await db.schedule.findMany({
      where: { employeeId: { in: employeeIds }, workDate: { in: workDates } },
      select: { id: true, employeeId: true, workDate: true, shiftId: true },
    });
    const existingMap = new Map<string, { id: number; shiftId: number }>(
      (existing ?? []).map((r: any) => [
        `${r.employeeId}:${dateKey(r.workDate)}`,
        { id: r.id, shiftId: r.shiftId },
      ]),
    );

    const toCreate: ScheduleInput[] = [];
    const updateIdsByShift = new Map<number, number[]>();
    for (const row of rows) {
      const hit = existingMap.get(`${row.employeeId}:${dateKey(row.workDate)}`);
      if (!hit) {
        toCreate.push(row);
      } else if (hit.shiftId !== row.shiftId) {
        const ids = updateIdsByShift.get(row.shiftId) ?? [];
        ids.push(hit.id);
        updateIdsByShift.set(row.shiftId, ids);
      }
    }
    if (toCreate.length) {
      await db.schedule.createMany({
        data: toCreate.map((row) => ({
          employeeId: row.employeeId,
          shiftId: row.shiftId,
          workDate: row.workDate,
        })),
        skipDuplicates: true,
      });
    }
    for (const [shiftId, ids] of updateIdsByShift) {
      await db.schedule.updateMany({
        where: { id: { in: ids } },
        data: { shiftId },
      });
    }
    return rows.length;
  }

  /** 批量写入（含写锁 + 跨天重叠校验 + 事务），供 batch 与 batchByGroup 复用 */
  private async persistBatchRows(rows: ScheduleInput[]): Promise<number> {
    if (rows.length === 0) return 0;
    return this.withWriteLock(async () => {
      await this.assertNoCrossDayOverlap(rows);
      try {
        return await this.prisma.$transaction(async (tx) => {
          return this.bulkUpsertSchedules(tx, rows);
        });
      } catch (e) {
        if (errorCode(e) === 'P2003') {
          throw new UnprocessableEntityException({
            code: ERROR_CODES.SCHEDULE_TARGET_NOT_FOUND,
            message: '员工或班次不存在',
          });
        }
        throw e;
      }
    });
  }

  async create(dto: { employeeId: number; shiftId: number; workDate: string }, userId: number) {
    // 数据隔离：经理只能给本部门员工排班（ADR-0010）
    await this.assertInScope(dto.employeeId, userId);
    const workDate = new Date(dto.workDate);
    const saved = await this.withWriteLock(async () => {
      await this.assertNoCrossDayOverlap([
        { employeeId: dto.employeeId, shiftId: dto.shiftId, workDate },
      ]);
      try {
        // upsert：同一员工同一天已有排班则覆盖为本次班次，而非抛出“排班重复”
        return await this.upsertSchedule(this.prisma, {
          employeeId: dto.employeeId,
          shiftId: dto.shiftId,
          workDate,
        });
      } catch (e) {
        if (errorCode(e) === 'P2003') {
          throw new UnprocessableEntityException({
            code: ERROR_CODES.SCHEDULE_TARGET_NOT_FOUND,
            message: '员工或班次不存在',
          });
        }
        throw e;
      }
    });
    const recalcSkipped = await this.recalcAffected(
      [{ employeeId: dto.employeeId, workDate }],
      userId,
    );
    return { ...saved, recalcSkipped };
  }

  // 批量排班：事务内逐条 upsert，冲突覆盖而非报错（幂等）
  async batch(items: { employeeId: number; shiftId: number; workDate: string }[], userId: number) {
    // 条数 / 日期跨度上限：事务内逐条 upsert，超大批量会把连接池占满并超时
    this.assertBatchWithinLimits(items);
    // 权限校验一次查全：逐条 assertInScope 会按人数放大成 N 次 employee 查询
    await this.assertManyInScope(items.map((item) => item.employeeId), userId);

    // 同 (员工, 日期) 以最后一条为准（与 upsert 覆盖语义一致），顺带把重复条目合并
    const deduped = new Map<string, ScheduleInput>();
    for (const item of items) {
      const workDate = new Date(item.workDate);
      deduped.set(`${item.employeeId}:${dateKey(workDate)}`, {
        employeeId: item.employeeId,
        shiftId: item.shiftId,
        workDate,
      });
    }
    const rows = Array.from(deduped.values());
    const count = await this.persistBatchRows(rows);
    const recalcSkipped = await this.recalcAffected(
      rows.map((item) => ({ employeeId: item.employeeId, workDate: item.workDate })),
      userId,
    );
    return { count, recalcSkipped };
  }

  /**
   * 按考勤组批量排班（一次给整组排一个月/一周）。
   *
   * 为什么需要它：公司真实报表里同一部门拆成 6 个考勤组（林内销售部/雀巢/POP…），
   * 逐人点选排班在这一量级上不可操作；钉钉同样是「选考勤组 + 选日期区间 + 选班次」。
   *
   * 分块：单次 batch 上限 500 条（见 MAX_SCHEDULE_BATCH_ITEMS），而 120 人 × 22 个工作日
   * 就是 2600 条，故这里按 500 分块提交。块间不保证整体原子（跨块可能部分成功），
   * 但每条 upsert 本身幂等，重跑同一区间不会产生重复排班。
   */
  async batchByGroup(
    dto: {
      groupId: number;
      shiftId?: number;
      startDate: string;
      endDate: string;
      /** 只排这些星期（1=周一 … 7=周日），缺省排周一至周五 */
      weekdays?: number[];
    },
    userId: number,
  ) {
    const group = await this.prisma.attendanceGroup.findUnique({
      where: { id: dto.groupId },
      include: {
        employees: { select: { id: true, status: true } },
        shift: { select: { id: true } },
      },
    });
    if (!group) {
      throw new NotFoundException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '考勤组不存在',
      });
    }
    if (group.status !== 'active') {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '考勤组已停用，不能排班',
      });
    }
    // 轮转序列（钉钉「排班周期」）：考勤组配了 [早,中,晚] 就按周期轮着排。
    // 优先级：请求显式班次 > 轮转序列 > 组默认班次。
    const rotationShiftIds = Array.isArray(group.rotationShiftIds)
      ? (group.rotationShiftIds as number[])
      : [];
    const rotationPlan = rotationShiftIds.length
      ? { shiftIds: rotationShiftIds, cycleDays: group.rotationCycleDays }
      : null;
    // 班次优先级：请求显式指定 > 轮转序列 > 考勤组默认班次；都没有则不猜，直接报错
    const shiftId = dto.shiftId ?? rotationPlan?.shiftIds[0] ?? group.shift?.id;
    if (!dto.shiftId && !rotationPlan && !group.shift?.id) {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '该考勤组未设置默认班次或轮转班次，请指定班次后再排班',
      });
    }
    const employees = group.employees.filter((e) =>
      (ACTIVE_EMPLOYEE_STATUSES as readonly string[]).includes(e.status),
    );
    if (employees.length === 0) {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '考勤组没有在职成员，无法排班',
      });
    }
    // 数据范围校验：主管只能给负责部门的考勤组排班，防止通过 groupId 越权排其他部门
    await this.assertManyInScope(employees.map((e) => e.id), userId);

    const weekdays = new Set(dto.weekdays?.length ? dto.weekdays : [1, 2, 3, 4, 5]);
    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '排班日期区间不合法',
      });
    }
    if (spanDays(end, start) > MAX_SCHEDULE_BATCH_SPAN_DAYS) {
      throw new BadRequestException({
        code: ERROR_CODES.SCHEDULE_BATCH_LIMIT_EXCEEDED,
        message: `一次排班的日期跨度不能超过 ${MAX_SCHEDULE_BATCH_SPAN_DAYS} 天`,
      });
    }

    const items: { employeeId: number; shiftId: number; workDate: string }[] = [];
    // dayIndex 按「自然日距区间首日」计算（含被跳过的周末），
    // 这样同一区间重跑得到完全相同的轮转结果，不会因为跳过周末而错位
    let dayIndex = 0;
    for (let cursor = new Date(start); cursor <= end; cursor = new Date(cursor.getTime() + 86_400_000)) {
      // workDate 是 UTC 午夜，星期几必须按 UTC 取，否则会差一天
      const isoDow = cursor.getUTCDay() === 0 ? 7 : cursor.getUTCDay();
      const currentDayIndex = dayIndex;
      dayIndex++;
      if (!weekdays.has(isoDow)) continue;
      const workDate = cursor.toISOString().slice(0, 10);
      // 每天单独选班次：配了轮转序列就按周期轮，否则整组统一
      const dayShiftId = dto.shiftId ?? resolveRotationShift(rotationPlan, currentDayIndex) ?? shiftId;
      for (const emp of employees) {
        items.push({ employeeId: emp.id, shiftId: dayShiftId!, workDate });
      }
    }
    if (items.length === 0) {
      return { count: 0, employees: employees.length, items: 0, recalcSkipped: 0 };
    }

    let count = 0;
    const allRows: ScheduleInput[] = [];
    for (let i = 0; i < items.length; i += MAX_SCHEDULE_BATCH_ITEMS) {
      const chunk = items.slice(i, i + MAX_SCHEDULE_BATCH_ITEMS);
      const deduped = new Map<string, ScheduleInput>();
      for (const item of chunk) {
        const workDate = new Date(item.workDate);
        deduped.set(`${item.employeeId}:${dateKey(workDate)}`, {
          employeeId: item.employeeId,
          shiftId: item.shiftId,
          workDate,
        });
      }
      const rows = Array.from(deduped.values());
      count += await this.persistBatchRows(rows);
      allRows.push(...rows);
    }
    // 分块写入后统一重算一次：避免每 500 条就触发一轮全员日报重算
    const recalcSkipped = await this.recalcAffected(
      allRows.map((item) => ({ employeeId: item.employeeId, workDate: item.workDate })),
      userId,
    );
    return { count, employees: employees.length, items: items.length, recalcSkipped };
  }

  async list(
    userId: number,
    query: { employeeId?: number; startDate?: string; endDate?: string; page: number; pageSize: number },
  ) {
    const scope = await this.dataScope.visibleScope(userId);
    const where: any = {};
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }
    if (query.employeeId) {
      if (scope.selfEmployeeId && scope.selfEmployeeId !== Number(query.employeeId)) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权查看其他员工的记录' });
      }
      if (!scope.selfEmployeeId) {
        where.employeeId = Number(query.employeeId);
      }
    }
    if (query.startDate || query.endDate) {
      where.workDate = {};
      if (query.startDate) where.workDate.gte = new Date(query.startDate);
      if (query.endDate) where.workDate.lte = new Date(query.endDate);
    }
    const [list, total] = await Promise.all([
      this.prisma.schedule.findMany({
        where,
        include: { employee: { select: { id: true, employeeNo: true, name: true } }, shift: true },
        orderBy: { workDate: 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.schedule.count({ where }),
    ]);
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  /** 部门×月份排班矩阵：返回指定部门在职员工 + 范围内排班（含班次），用于矩阵视图 */
  async matrix(userId: number, query: { departmentId?: number; startDate?: string; endDate?: string }) {
    const scope = await this.dataScope.visibleScope(userId);
    const selfEmployeeId = scope.selfEmployeeId;

    /**
     * 部门口径：「所选部门 + 全部子部门」∩ 可见范围（与工作台、考勤月报一致，ADR-0037）。
     *
     * 旧实现是 `departmentId: query.departmentId` 的精确匹配：选了「研发部」只看到
     * 直属于研发部的几个人，而工作台同一个部门名是含子部门的 —— 两个页面人数不同，
     * 用户没法判断哪个是真数。交集为空则整体拒绝（fail-closed），绝不退化成全公司。
     */
    let departmentIds: number[] | null = null;
    if (query.departmentId && !selfEmployeeId) {
      const withChildren = await this.dataScope.descendantsOf([query.departmentId]);
      departmentIds = scope.all
        ? withChildren
        : withChildren.filter((id) => scope.ids.includes(id));
      if (departmentIds.length === 0) {
        throw new ForbiddenException({ code: 5003, message: '无权查看该部门排班' });
      }
    }

    const employeeWhere: any = { status: { in: ACTIVE_EMPLOYEE_STATUSES } };
    if (selfEmployeeId) {
      // 本人：仅返回本人矩阵
      employeeWhere.id = selfEmployeeId;
    } else if (departmentIds) {
      employeeWhere.departmentId = { in: departmentIds };
    } else if (!scope.all) {
      employeeWhere.departmentId = { in: scope.ids };
    }

    const employees = await this.prisma.employee.findMany({
      where: employeeWhere,
      select: { id: true, employeeNo: true, name: true, departmentId: true },
      orderBy: { id: 'asc' },
    });

    const empIds = employees.map((e: any) => e.id);
    let schedules: any[] = [];
    if (empIds.length) {
      const where: any = { employeeId: { in: empIds } };
      if (query.startDate || query.endDate) {
        where.workDate = {};
        if (query.startDate) where.workDate.gte = new Date(query.startDate);
        if (query.endDate) where.workDate.lte = new Date(query.endDate);
      }
      schedules = await this.prisma.schedule.findMany({
        where,
        include: { shift: true },
        orderBy: { workDate: 'asc' },
      });
    }

    return { employees, schedules };
  }

  /** 我的排班：仅返回当前登录用户本人（其绑定员工）在时间范围内的排班，含班次信息 */
  async mySchedule(userId: number, range: { startDate?: string; endDate?: string; page: number; pageSize: number }) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { employees: { select: { id: true } } },
    });
    const myEmployeeId = user?.employees?.[0]?.id;
    if (!myEmployeeId) {
      return { list: [], total: 0, page: range.page, pageSize: range.pageSize };
    }
    const where: any = { employeeId: myEmployeeId };
    if (range.startDate || range.endDate) {
      where.workDate = {};
      if (range.startDate) where.workDate.gte = new Date(range.startDate);
      if (range.endDate) where.workDate.lte = new Date(range.endDate);
    }
    const [list, total] = await Promise.all([
      this.prisma.schedule.findMany({
        where,
        include: { shift: true },
        orderBy: { workDate: 'asc' },
        skip: (range.page - 1) * range.pageSize,
        take: range.pageSize,
      }),
      this.prisma.schedule.count({ where }),
    ]);
    return { list, total, page: range.page, pageSize: range.pageSize };
  }

  async update(id: number, dto: { employeeId?: number; shiftId?: number; workDate?: string }, userId: number) {
    const schedule = await this.prisma.schedule.findUnique({ where: { id } });
    if (!schedule) {
      throw new NotFoundException({ code: ERROR_CODES.SCHEDULE_NOT_FOUND, message: '排班不存在' });
    }

    const targetEmployeeId = dto.employeeId ?? schedule.employeeId;
    await this.assertInScope(targetEmployeeId, userId);

    const data: any = {};
    if (dto.employeeId !== undefined) data.employeeId = dto.employeeId;
    if (dto.shiftId !== undefined) data.shiftId = dto.shiftId;
    if (dto.workDate !== undefined) data.workDate = new Date(dto.workDate);

    const saved = await this.withWriteLock(async () => {
      // 换成夜班 / 挪到别的日期都可能与前一天跨天班次撞车，编辑同样要过重叠校验
      await this.assertNoCrossDayOverlap([
        {
          employeeId: targetEmployeeId,
          shiftId: dto.shiftId ?? schedule.shiftId,
          workDate: dto.workDate ? new Date(dto.workDate) : schedule.workDate,
        },
      ]);
      try {
        return await this.prisma.schedule.update({ where: { id }, data });
      } catch (e) {
        if (errorCode(e) === 'P2002') {
          throw new ConflictException({ code: 2002, message: '该员工当日已排班' });
        }
        if (errorCode(e) === 'P2003') {
          throw new UnprocessableEntityException({
            code: ERROR_CODES.SCHEDULE_TARGET_NOT_FOUND,
            message: '员工或班次不存在',
          });
        }
        throw e;
      }
    });
    // 原日期与新日期都要重算：把排班挪走后，原日期可能变成缺勤/休息
    const recalcSkipped = await this.recalcAffected(
      [
        { employeeId: schedule.employeeId, workDate: schedule.workDate },
        { employeeId: targetEmployeeId, workDate: saved.workDate },
      ],
      userId,
    );
    return { ...saved, recalcSkipped };
  }

  async remove(id: number, userId: number) {
    const schedule = await this.prisma.schedule.findUnique({ where: { id } });
    if (!schedule) {
      throw new NotFoundException({ code: ERROR_CODES.SCHEDULE_NOT_FOUND, message: '排班不存在' });
    }
    await this.assertInScope(schedule.employeeId, userId);

    await this.withWriteLock(() => this.prisma.schedule.delete({ where: { id } }));
    const recalcSkipped = await this.recalcAffected(
      [{ employeeId: schedule.employeeId, workDate: schedule.workDate }],
      userId,
    );
    return { success: true, recalcSkipped };
  }

  /**
   * 批量清除：一次查存在性/越权 + 一次 deleteMany。
   * 前端「清除当日」可能一次删几十上百条，逐条 remove 就是 N 次查询 + N 次删除。
   * 整体校验：任一记录不存在或越权即整体拒绝（不半删），保持与 batch 写一样的原子语义。
   */
  async batchRemove(ids: number[], userId: number) {
    // 去重：重复 id 会让「查到的行数 ≠ 传入条数」误判成记录不存在
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) return { count: 0 };
    const rows = await this.prisma.schedule.findMany({ where: { id: { in: uniqueIds } } });
    if (rows.length !== uniqueIds.length) {
      throw new NotFoundException({ code: ERROR_CODES.SCHEDULE_NOT_FOUND, message: '排班不存在' });
    }
    await this.assertManyInScope(
      rows.map((r) => r.employeeId),
      userId,
    );
    const { count } = await this.withWriteLock(() =>
      this.prisma.schedule.deleteMany({ where: { id: { in: uniqueIds } } }),
    );
    const recalcSkipped = await this.recalcAffected(
      rows.map((r) => ({ employeeId: r.employeeId, workDate: r.workDate })),
      userId,
    );
    return { count, recalcSkipped };
  }

  /**
   * 排班变更后重算受影响的日报（仅「过去」的业务日）。
   *
   * 日报行的 shiftId / 迟到早退分钟数是生成那一刻的排班快照：改完排班若不重算，
   * 历史日报仍是旧班次口径（比如把缺勤改成休息，日报里仍记缺勤）——而且过去日期
   * 不会有定时任务再碰（每日 02:00 的重算只覆盖「昨天」一天），只能靠管理员手动
   * 「重新计算」修复，极易遗漏。
   *
   * 打卡侧不受此影响：PunchService 每次打卡都实时查排班，迟到/早退/准入立即
   * 按新班次判定。
   *
   * 只重算 workDate < 今天的日期：当天的日报行可能只有一张上班卡，引擎按首末卡
   * 推算会把「还在上班中」重写成 early/absent 之类的瞬时值；当天的口径以打卡路径
   * 为准（打卡实时查排班），次日凌晨的定时重算会兜底修正。
   *
   * 每个 (员工, 日期) 独立 try/catch：某天月报已确认（重算被拒）不应阻断排班写入
   * 本身 —— 排班是主操作，重算是尽力而为的同步。
   */
  private async recalcAffected(
    pairs: { employeeId: number; workDate: Date }[],
    userId: number,
  ): Promise<number> {
    const today = beijingBusinessDate();
    // 按「月份」合并：一次把该月所有受影响员工交给日报服务批量重算。
    // 原来按员工逐人调用（120 人 = 120 次全量查源表），现在每月只需 1 次。
    const grouped = new Map<
      string,
      { employeeIds: Set<number>; dates: Set<string>; pairs: Set<string> }
    >();
    for (const p of pairs) {
      if (p.workDate.getTime() >= today.getTime()) continue;
      const dateStr = p.workDate.toISOString().slice(0, 10);
      const key = dateStr.slice(0, 7);
      const group =
        grouped.get(key) ?? { employeeIds: new Set<number>(), dates: new Set<string>(), pairs: new Set<string>() };
      group.employeeIds.add(p.employeeId);
      group.dates.add(dateStr);
      group.pairs.add(`${p.employeeId}:${dateStr}`);
      grouped.set(key, group);
    }

    let skipped = 0;
    for (const [month, group] of grouped.entries()) {
      const dates = [...group.dates].sort();
      const startDate = dates[0];
      const endDate = dates[dates.length - 1];
      try {
        await this.dailyService.recalculate({
          employeeIds: [...group.employeeIds],
          startDate,
          endDate,
          userId,
        });
      } catch (e) {
        // 最常见的原因是「该月月报已确认，不可回写日报」。排班本身必须写成功
        // （主操作），但**不能静默**：调用方要把这个数量回传给前端提示用户，
        // 否则用户会以为"改了排班，日报/月报自然就跟着变了"。
        skipped += group.pairs.size;
        this.logger.warn(
          `排班变更后重算日报失败（month=${month}, employees=${group.employeeIds.size}, range=${startDate}~${endDate}）: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }
    return skipped;
  }

  /**
   * 批量排班参数护栏：条数上限 + 日期跨度上限。
   *
   * 旧实现直接把请求体里的 items 全量塞进事务逐条 upsert，既不限条数也不限日期跨度：
   * 前端误传「某员工整年 × 全部门」会生成上万条 upsert（单事务数十秒，连接池被占满，
   * 期间所有人打不了卡）。这里挡在写库之前，与 controller 的 zod 上限口径一致。
   */
  private assertBatchWithinLimits(items: { workDate: string }[]): void {
    if (items.length > MAX_SCHEDULE_BATCH_ITEMS) {
      throw new BadRequestException({
        code: ERROR_CODES.SCHEDULE_BATCH_LIMIT_EXCEEDED,
        message: `一次最多排班 ${MAX_SCHEDULE_BATCH_ITEMS} 条`,
      });
    }
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const item of items) {
      const time = new Date(item.workDate).getTime();
      if (!Number.isFinite(time)) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '排班日期格式错误' });
      }
      if (time < min) min = time;
      if (time > max) max = time;
    }
    if (min === Number.POSITIVE_INFINITY) return;
    if (spanDays(new Date(max), new Date(min)) > MAX_SCHEDULE_BATCH_SPAN_DAYS) {
      throw new BadRequestException({
        code: ERROR_CODES.SCHEDULE_BATCH_LIMIT_EXCEEDED,
        message: `一次排班的日期跨度不能超过 ${MAX_SCHEDULE_BATCH_SPAN_DAYS} 天`,
      });
    }
  }

  /**
   * 跨天重叠校验（单条 / 批量 / 编辑共用）。
   *
   * 只需比「前一天」：当天班次即便 isNextDay 也不可能压到后一天 —— 后一天班次最早的
   * 上班时刻（次日 00:00，时间轴 2880）永远不早于当天跨天班次最晚的下班时刻（次日 23:59，2879）。
   * 查询恒为 2 次（班次一次 + 前一天排班一次），不随条数放大。
   */
  private async assertNoCrossDayOverlap(items: ScheduleInput[]): Promise<void> {
    if (items.length === 0) return;
    const shiftMap = await this.loadShiftWindows(items.map((item) => item.shiftId));

    // 同 (员工, 日期) 以最后一条为准，与 upsert 覆盖语义一致
    const latest = new Map<string, ScheduleInput>();
    for (const item of items) latest.set(`${item.employeeId}:${dateKey(item.workDate)}`, item);

    const employeeIds = Array.from(new Set(items.map((item) => item.employeeId)));
    const prevDates = new Map<string, Date>();
    for (const item of items) {
      const prev = previousDate(item.workDate);
      prevDates.set(dateKey(prev), prev);
    }
    const prevRows = await this.prisma.schedule.findMany({
      where: {
        employeeId: { in: employeeIds },
        workDate: { in: Array.from(prevDates.values()) },
      },
      include: { shift: true },
    });
    const prevFromDb = new Map<string, ShiftWindow>();
    for (const row of prevRows) {
      if (!row.shift) continue;
      prevFromDb.set(`${row.employeeId}:${dateKey(row.workDate)}`, row.shift as ShiftWindow);
    }

    for (const item of latest.values()) {
      const current = shiftMap.get(item.shiftId);
      if (!current) continue; // 班次不存在交给写库时的 P2003 统一提示
      const prevKey = `${item.employeeId}:${dateKey(previousDate(item.workDate))}`;
      // 批内数据优先于库中旧数据：一次批量排一整周时，冲突发生在批内两条之间
      const batchPrev = latest.get(prevKey);
      const prev = batchPrev
        ? shiftMap.get(batchPrev.shiftId)
        : prevFromDb.get(prevKey);
      if (!prev) continue;
      if (isCrossDayOverlap(prev, current)) {
        throw new ConflictException({
          code: ERROR_CODES.SCHEDULE_TIME_OVERLAP,
          message: crossDayOverlapMessage(prev, current),
        });
      }
    }
  }

  /** 载入班次时间窗口（一次查询，不按条数放大） */
  private async loadShiftWindows(shiftIds: number[]): Promise<Map<number, ShiftWindow>> {
    const unique = Array.from(new Set(shiftIds));
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.shift.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true, startTime: true, endTime: true, isNextDay: true, isRest: true },
    });
    return new Map(rows.map((row) => [row.id, row as ShiftWindow]));
  }

  private async assertInScope(employeeId: number, userId: number) {
    const scope = await this.dataScope.visibleScope(userId);
    if (scope.selfEmployeeId) {
      if (employeeId !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: 5003, message: '无权限为该员工排班' });
      }
      return;
    }
    if (scope.all) return;
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee || !scope.ids.includes(employee.departmentId)) {
      throw new ForbiddenException({ code: 5003, message: '无权限为该员工排班' });
    }
  }

  /**
   * 批量权限校验：一次 visibleScope + 一次 employee.findMany。
   * 与 assertInScope 语义一致（自助用户只能排自己、主管只能排负责部门），但不按人数放大查询。
   */
  private async assertManyInScope(employeeIds: number[], userId: number) {
    const unique = Array.from(new Set(employeeIds));
    if (unique.length === 0) return;
    const scope = await this.dataScope.visibleScope(userId);
    if (scope.selfEmployeeId) {
      if (unique.some((id) => id !== scope.selfEmployeeId)) {
        throw new ForbiddenException({ code: 5003, message: '无权限为该员工排班' });
      }
      return;
    }
    if (scope.all) return;
    const employees = await this.prisma.employee.findMany({
      where: { id: { in: unique } },
      select: { id: true, departmentId: true },
    });
    const allowed = new Set(
      employees.filter((e) => scope.ids.includes(e.departmentId)).map((e) => e.id),
    );
    if (unique.some((id) => !allowed.has(id))) {
      throw new ForbiddenException({ code: 5003, message: '无权限为该员工排班' });
    }
  }
}

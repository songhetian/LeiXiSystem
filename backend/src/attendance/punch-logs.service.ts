import { Injectable, Logger, UnprocessableEntityException, BadRequestException, ForbiddenException, Optional, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { AttendanceDailyService } from './attendance-daily.service';
import { employeeNoSchema } from '@lei/shared';
import { Prisma, $Enums } from '@prisma/client';
import { ERROR_CODES } from '../common/error-codes';
import { beijingDateRangeFilter, beijingDateTime, beijingDateTimeStr, parseBeijingDateTime } from '../common/date.util';
import { errorMessage } from '../common/error.util';
import { DistributedLockService, LockAcquisitionError } from '../common/distributed-lock.service';

interface PunchLogRow {
  employeeNo: string;
  punchTime: string;
  deviceNo: string;
}

/** 过渡期导入的默认设备号：打卡机未安装时，Excel 只有工号 + 打卡时间也能导入 */
const DEFAULT_IMPORT_DEVICE = 'IMPORT';

@Injectable()
export class PunchLogsService {
  private readonly logger = new Logger(PunchLogsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    private readonly dailyService: AttendanceDailyService,
    @Optional() private readonly lockService?: DistributedLockService,
  ) {}

  /** 管理员改卡同一员工同一天的锁冲突统一转 409，避免并发请求落到 500 */
  private async withModifyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (!this.lockService) return fn();
    try {
      return await this.lockService.withLock(key, 30_000, fn);
    } catch (err) {
      if (err instanceof LockAcquisitionError) {
        throw new HttpException({ code: err.code, message: err.message }, HttpStatus.CONFLICT);
      }
      throw err;
    }
  }

  /**
   * 打卡导入（打卡机未安装时的过渡方案）：CSV/Excel 文本 → PunchLog → 自动重算对应日期日报。
   * - 打卡时间按北京时间解析（`2026-09-28 09:00:00` 是北京 09:00，不是 UTC 09:00）
   * - 重复行由唯一约束跳过（skipDuplicates），不再整批回滚，重复导入同一份文件是幂等的
   * - 导入成功后自动重算「最早~最晚」北京业务日的日报，无需用户再去手动重算
   */
  async importCsv(csvText: string, userId: number) {
    const rows = this.parseCsv(csvText);
    if (rows.length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: 'CSV 无有效数据' });
    }

    // 一次解析成真实时刻，校验与落库共用同一结果（避免两处分别解析时口径漂移）
    const parsedRows: Array<PunchLogRow & { punchDate: Date }> = [];
    for (const row of rows) {
      const result = employeeNoSchema.safeParse(row.employeeNo);
      if (!result.success) {
        throw new UnprocessableEntityException({ code: ERROR_CODES.PARAM_INVALID, message: `工号格式错误：${row.employeeNo}` });
      }
      const punchDate = parseBeijingDateTime(row.punchTime);
      if (!punchDate) {
        throw new UnprocessableEntityException({ code: ERROR_CODES.PARAM_INVALID, message: `时间格式错误：${row.punchTime}` });
      }
      parsedRows.push({ ...row, punchDate });
    }

    const scope = await this.dataScope.visibleScope(userId);
    const validNos = await this.getValidEmployeeNos(rows.map(r => r.employeeNo), scope);
    for (const row of rows) {
      if (!validNos.has(row.employeeNo)) {
        throw new UnprocessableEntityException({ code: ERROR_CODES.PARAM_INVALID, message: `工号不存在或无权限：${row.employeeNo}` });
      }
    }

    // 单条 createMany 本身原子，配 skipDuplicates 让重复行跳过而不是整批失败
    const created = await this.prisma.punchLog.createMany({
      data: parsedRows.map((row) => ({
        employeeNo: row.employeeNo,
        deviceNo: row.deviceNo,
        punchTime: row.punchDate,
        source: 'import',
        status: 'pending',
        rawData: JSON.stringify({ employeeNo: row.employeeNo, punchTime: row.punchTime, deviceNo: row.deviceNo }),
      })),
      skipDuplicates: true,
    });
    const count = created.count ?? 0;
    const skipped = parsedRows.length - count;

    // 导入涉及的北京业务日范围（最早~最晚）
    const dates = parsedRows.map((r) => beijingDateTimeStr(r.punchDate).slice(0, 10)).filter(Boolean).sort();
    const startDate = dates[0];
    const endDate = dates[dates.length - 1];

    let recalculated = false;
    try {
      await this.dailyService.recalculate({ startDate, endDate, userId });
      recalculated = true;
    } catch (e) {
      // 打卡已入库，重算失败不回滚：前端据 recalculated=false 提示用户手动「重新计算」
      this.logger.warn(`打卡导入后自动重算失败 [${startDate}~${endDate}]: ${errorMessage(e)}`);
    }

    return { count, skipped, startDate, endDate, recalculated };
  }

  async list(
    userId: number,
    query: { employeeNo?: string; startDate?: string; endDate?: string; status?: string; page: number; pageSize: number },
  ) {
    const scope = await this.dataScope.visibleScope(userId);
    // PunchLog 只有 employeeNo 字符串，没有 employee 关系，因此可见范围必须先落成
    // 工号集合再过滤（此前直接写 where.employee 是非法过滤键，非 admin 必 500）。
    // 此处用真实 Prisma 类型而非 any：将来再写错键名会被 tsc 直接拦下。
    const where: Prisma.PunchLogWhereInput = {};

    const visibleNos = await this.visibleEmployeeNos(scope);
    // null 表示全量（admin/hr）；数组表示可见工号（可能为空 = 无任何可见数据）
    const allowedNos: string[] | null = visibleNos
      ? query.employeeNo
        ? visibleNos.has(query.employeeNo)
          ? [query.employeeNo]
          : []
        : [...visibleNos]
      : query.employeeNo
        ? [query.employeeNo]
        : null;
    if (allowedNos) where.employeeNo = { in: allowedNos };

    // punchTime 是真实时刻列，前端按北京时间业务日传 'YYYY-MM-DD'。
    // 不能用 `new Date(str + ' 00:00:00')`：那按服务器本地时区解析，UTC 容器下
    // 会把北京当日 00:00~08:00 的打卡排除、并混入次日凌晨的记录。
    const punchRange = beijingDateRangeFilter(query.startDate, query.endDate);
    if (punchRange) where.punchTime = punchRange;
    if (query.status) where.status = query.status as $Enums.PunchLogStatus;

    const [list, total] = await Promise.all([
      this.prisma.punchLog.findMany({
        where,
        orderBy: { punchTime: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.punchLog.count({ where }),
    ]);
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  /**
   * 管理员修改打卡：旧记录全部置 ignored（保留原记录并标记「已被更新」），
   * 生成一条设备为「管理员修改」的新 PunchLog，并写审计表、触发当日日报重算。
   */
  async adminModify(
    userId: number,
    body: {
      employeeId: number;
      workDate: string;
      punchType: 'in' | 'out';
      newTime: string;
      result: 'normal' | 'outing' | 'trip';
      reason: string;
      note?: string;
    },
  ) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.workDate)) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '日期格式应为 YYYY-MM-DD' });
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.newTime)) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '时间格式应为 HH:mm' });
    }
    if (body.punchType !== 'in' && body.punchType !== 'out') {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '打卡类型无效' });
    }
    if (!['normal', 'outing', 'trip'].includes(body.result)) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '打卡结果无效' });
    }
    const reason = (body.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '修改原因必填' });
    }

    // 同一员工同一天的改卡串行化：防止两个人同时改卡时旧记录被并发作废、
    // 生成两条有效管理员卡、审计重复，以及日报重算互相覆盖。
    const lockKey = `punch:admin-modify:${body.employeeId}:${body.workDate}`;
    return this.withModifyLock(lockKey, async () => {
      const employee = await this.prisma.employee.findUnique({
        where: { id: body.employeeId },
        select: { id: true, employeeNo: true, name: true, departmentId: true },
      });
      if (!employee) {
        throw new BadRequestException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '员工不存在' });
      }
      // 数据范围校验：主管只能改负责部门员工的卡，员工只能改自己的卡（防止按 employeeId 越权改卡）
      const scope = await this.dataScope.visibleScope(userId);
      if (scope.selfEmployeeId) {
        if (employee.id !== scope.selfEmployeeId) {
          throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权修改该员工的打卡记录' });
        }
      } else if (!scope.all && !scope.ids.includes(employee.departmentId)) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权修改该员工的打卡记录' });
      }
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { realName: true },
      });
      const operatorName = user?.realName || '管理员';
      const operatorEmployee = await this.prisma.employee.findUnique({
        where: { userId },
        select: { id: true },
      });

      const workDate = new Date(body.workDate);
      const newPunchTime = beijingDateTime(workDate, body.newTime);
      const dayStart = beijingDateTime(workDate, '00:00');
      const dayEnd = new Date(dayStart.getTime() + 86_400_000);

      const existing = await this.prisma.punchLog.findMany({
        where: {
          employeeNo: employee.employeeNo,
          punchType: body.punchType,
          punchTime: { gte: dayStart, lt: dayEnd },
        },
        orderBy: { punchTime: 'asc' },
        select: { id: true, punchTime: true, status: true },
      });
      // 审计里的原打卡时间取改卡前仍有效的那条（matched），没有则回退最早记录
      const originalPunchTime =
        existing.find((e: any) => e.status === 'matched')?.punchTime ??
        existing.find((e: any) => e.status !== 'ignored')?.punchTime ??
        existing[0]?.punchTime ??
        null;

      const resultText =
        body.result === 'normal' ? '正常' : body.result === 'outing' ? '外出' : '出差';
      // 超管账号 realName 可能就叫“管理员”，避免生成“管理员管理员改为正常”
      const operatorLabel = operatorName === '管理员' ? '' : operatorName;
      const resultLabel = `管理员${operatorLabel}改为${resultText}`;
      const note = body.note?.trim() || null;
      const fieldWorkType =
        body.result === 'outing' ? 'outing' : body.result === 'trip' ? 'trip' : null;

      // 旧记录作废、新记录写入、审计留痕必须在同一事务里：任何一步失败整体回滚，
      // 不会出现“旧卡已作废但新卡没写进去”的半截数据。
      const modification = await this.prisma.$transaction(async (tx) => {
        if (existing.length) {
          await tx.punchLog.updateMany({
            where: { id: { in: existing.map((e) => e.id) } },
            data: { status: 'ignored', resultLabel: '打卡无效:此记录已被更新' },
          });
        }

        // 唯一键 (employeeNo, punchTime, deviceNo)：同一时间重复改卡（含并发/重试）
        // 复用已有的管理员修改记录，避免 P2002 导致旧记录已作废但新记录写入失败。
        const reusable = await tx.punchLog.findFirst({
          where: {
            employeeNo: employee.employeeNo,
            punchTime: newPunchTime,
            deviceNo: '管理员修改',
          },
          select: { id: true },
        });
        if (reusable) {
          await tx.punchLog.update({
            where: { id: reusable.id },
            data: {
              punchType: body.punchType,
              source: 'manual',
              status: 'matched',
              resultLabel,
              locationNote: note,
              fieldWorkType,
            },
          });
        } else {
          await tx.punchLog.create({
            data: {
              employeeNo: employee.employeeNo,
              deviceNo: '管理员修改',
              punchTime: newPunchTime,
              punchType: body.punchType,
              source: 'manual',
              status: 'matched',
              resultLabel,
              locationNote: note,
              fieldWorkType,
            },
          });
        }

        return tx.attendancePunchModification.create({
          data: {
            employeeId: employee.id,
            workDate,
            punchType: body.punchType,
            originalPunchTime,
            newPunchTime,
            result: body.result,
            reason,
            note,
            operatorId: userId,
            operatorName,
            operatorEmployeeId: operatorEmployee?.id ?? null,
          },
        });
      });

      // 改卡后触发该员工当日日报重算（失败不回滚改卡：改卡已落库，仅提示重算失败）
      try {
        await this.dailyService.recalculate({
          employeeId: employee.id,
          startDate: body.workDate,
          endDate: body.workDate,
          userId,
        });
      } catch (e) {
        this.logger.warn(`管理员改卡后重算日报失败 [${body.workDate}]: ${errorMessage(e)}`);
      }

      return modification;
    });
  }

  /** 管理员改卡记录查询（含操作人、员工信息） */
  async listModifications(
    userId: number,
    query: {
      employeeId?: number;
      startDate?: string;
      endDate?: string;
      page: number;
      pageSize: number;
    },
  ) {
    const scope = await this.dataScope.visibleScope(userId);
    const where: Prisma.AttendancePunchModificationWhereInput = {};
    if (scope.selfEmployeeId) {
      if (query.employeeId && query.employeeId !== scope.selfEmployeeId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权查看其他员工的记录' });
      }
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      const emps = await this.prisma.employee.findMany({
        where: { departmentId: { in: scope.ids } },
        select: { id: true },
      });
      const allowed = emps.map((e) => e.id);
      where.employeeId = {
        in: query.employeeId ? allowed.filter((id) => id === query.employeeId) : allowed,
      };
    } else if (query.employeeId) {
      where.employeeId = query.employeeId;
    }
    if (query.startDate || query.endDate) {
      const range: { gte?: Date; lte?: Date } = {};
      if (query.startDate) range.gte = new Date(query.startDate);
      if (query.endDate) range.lte = new Date(query.endDate);
      where.workDate = range;
    }

    const [rows, total] = await Promise.all([
      this.prisma.attendancePunchModification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.attendancePunchModification.count({ where }),
    ]);

    const employeeIds = [...new Set(rows.map((r) => r.employeeId))];
    const employees = employeeIds.length
      ? await this.prisma.employee.findMany({
          where: { id: { in: employeeIds } },
          select: { id: true, name: true, employeeNo: true },
        })
      : [];
    const empMap = new Map(employees.map((e) => [e.id, e]));

    return {
      list: rows.map((r) => ({
        id: r.id,
        employeeId: r.employeeId,
        employeeName: empMap.get(r.employeeId)?.name ?? null,
        employeeNo: empMap.get(r.employeeId)?.employeeNo ?? null,
        workDate: r.workDate,
        punchType: r.punchType,
        originalPunchTime: r.originalPunchTime,
        newPunchTime: r.newPunchTime,
        result: r.result,
        reason: r.reason,
        note: r.note,
        operatorName: r.operatorName,
        createdAt: r.createdAt,
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private parseCsv(text: string): PunchLogRow[] {
    const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
    if (lines.length < 2) return [];
    const header = lines[0].split(',').map(h => h.trim());
    const idxNo = header.findIndex(h => h.includes('工号') || h === 'employee_no');
    const idxTime = header.findIndex(h => h.includes('时间') || h === 'punch_time');
    const idxDev = header.findIndex(h => h.includes('设备') || h === 'device_no');
    if (idxNo < 0 || idxTime < 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: 'CSV 表头缺少必要字段（工号/打卡时间）' });
    }
    const rows: PunchLogRow[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map(c => c.trim());
      if (cols.length <= Math.max(idxNo, idxTime)) continue;
      if (!cols[idxNo] && !cols[idxTime]) continue;
      rows.push({
        employeeNo: cols[idxNo] ?? '',
        punchTime: cols[idxTime] ?? '',
        // 设备号列可缺省：打卡机未安装的过渡期只有工号+时间
        deviceNo: (idxDev >= 0 ? cols[idxDev] : '') || DEFAULT_IMPORT_DEVICE,
      });
    }
    return rows;
  }

  private async getValidEmployeeNos(nos: string[], scope: { all: boolean; ids: number[]; selfEmployeeId?: number }): Promise<Set<string>> {
    const where: Prisma.EmployeeWhereInput = { employeeNo: { in: nos } };
    if (scope.selfEmployeeId) {
      where.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.departmentId = { in: scope.ids };
    }
    const emps = await this.prisma.employee.findMany({ where, select: { employeeNo: true } });
    return new Set(emps.map(e => e.employeeNo));
  }

  /**
   * 把数据范围解析成「可见工号集合」。
   * - 全量（admin/hr）→ 返回 null，调用方不加过滤
   * - 员工本人 → 仅本人工号
   * - 部门范围 → 范围内所有员工的工号
   * 注意：部门范围为空集合时返回空 Set（而非 null），保证 fail-closed 而不是放行全量。
   */
  private async visibleEmployeeNos(
    scope: { all: boolean; ids: number[]; selfEmployeeId?: number },
  ): Promise<Set<string> | null> {
    if (scope.all) return null;
    if (scope.selfEmployeeId) {
      const emps = await this.prisma.employee.findMany({
        where: { id: scope.selfEmployeeId },
        select: { employeeNo: true },
      });
      return new Set(emps.map((e) => e.employeeNo));
    }
    const emps = await this.prisma.employee.findMany({
      where: { departmentId: { in: scope.ids } },
      select: { employeeNo: true },
    });
    return new Set(emps.map((e) => e.employeeNo));
  }
}

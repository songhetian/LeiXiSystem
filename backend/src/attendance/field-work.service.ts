import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Inject,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { DistributedLockService, LockAcquisitionError } from '../common/distributed-lock.service';
import { ApprovalClientInterface } from '../approval/approval-client.interface';
import { ERROR_CODES } from '../common/error-codes';
import { beijingBusinessDate, beijingDateTime, parseBeijingDateTime } from '../common/date.util';
import { Prisma } from '@prisma/client';

export type FieldWorkType = 'outing' | 'trip';

const FIELD_WORK_TYPE_LABELS: Record<string, string> = {
  outing: '外出',
  trip: '出差',
};

const FIELD_WORK_STATUS_LABELS: Record<string, string> = {
  pending: '待提交',
  approving: '审批中',
  approved: '已通过',
  rejected: '已驳回',
  cancelled: '已取消',
};

/**
 * 计算外出/出差覆盖的北京业务日天数。
 *
 * 口径对齐公司考勤报表：按 [startTime, endTime) 覆盖到的北京时间日历日计数，
 * 结束时刻恰为某日 00:00 时不计入该日。
 * 例：12-06 16:00 → 12-08 00:00 = 2 天；12-05 12:00 → 12-05 21:00 = 1 天。
 */
export function calcFieldWorkDays(start: Date, end: Date): number {
  const startDay = beijingBusinessDate(start);
  const endDay = beijingBusinessDate(end);
  const diff = Math.round((endDay.getTime() - startDay.getTime()) / 86_400_000);
  const endAtMidnight = end.getTime() === beijingDateTime(endDay, '00:00').getTime();
  return Math.max(1, diff + (endAtMidnight ? 0 : 1));
}

@Injectable()
export class FieldWorkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    @Inject('APPROVAL_CLIENT') private readonly approvalClient: ApprovalClientInterface,
    private readonly lockService: DistributedLockService,
  ) {}

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.lockService.withLock(key, 30_000, fn).catch((err) => {
      if (err instanceof LockAcquisitionError) {
        throw new HttpException({ code: err.code, message: err.message }, HttpStatus.CONFLICT);
      }
      throw err;
    });
  }

  private toListItem(record: any) {
    return {
      id: record.id,
      employeeId: record.employeeId,
      employeeName: record.employee?.name ?? null,
      employeeNo: record.employee?.employeeNo ?? null,
      departmentName: record.employee?.department?.name ?? null,
      type: record.type,
      typeLabel: FIELD_WORK_TYPE_LABELS[record.type] ?? record.type,
      startTime: record.startTime,
      endTime: record.endTime,
      days: Number(record.days),
      reason: record.reason,
      status: record.status,
      statusLabel: FIELD_WORK_STATUS_LABELS[record.status] ?? record.status,
      approvalInstanceId: record.approvalInstanceId ?? null,
      approvedAt: record.approvedAt ?? null,
      createdAt: record.createdAt,
    };
  }

  async list(params: {
    userId: number;
    page: number;
    pageSize: number;
    type?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
    employeeId?: number;
  }) {
    const { userId, page, pageSize, type, status, startDate, endDate, employeeId } = params;
    const scope = await this.dataScope.visibleScope(userId);
    const where: Prisma.AttendanceFieldWorkWhereInput = {};
    if (scope.selfEmployeeId) {
      where.employeeId = scope.selfEmployeeId;
    } else if (!scope.all) {
      where.employee = { departmentId: { in: scope.ids } };
    }
    if (employeeId) {
      if (scope.selfEmployeeId && scope.selfEmployeeId !== employeeId) {
        throw new ForbiddenException({
          code: ERROR_CODES.DATA_NO_PERMISSION,
          message: '无权查看其他员工的记录',
        });
      }
      if (!scope.selfEmployeeId) where.employeeId = employeeId;
    }
    if (type) where.type = type;
    if (status) where.status = status;

    const and: Prisma.AttendanceFieldWorkWhereInput[] = [];
    if (startDate) {
      const boundary = parseBeijingDateTime(`${startDate.slice(0, 10)} 00:00:00`);
      if (boundary) and.push({ endTime: { gt: boundary } });
    }
    if (endDate) {
      const boundary = parseBeijingDateTime(`${endDate.slice(0, 10)} 00:00:00`);
      if (boundary) and.push({ startTime: { lt: new Date(boundary.getTime() + 86_400_000) } });
    }
    if (and.length) where.AND = and;

    const [rows, total] = await Promise.all([
      this.prisma.attendanceFieldWork.findMany({
        where,
        include: {
          employee: {
            select: {
              id: true,
              name: true,
              employeeNo: true,
              department: { select: { name: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.attendanceFieldWork.count({ where }),
    ]);

    return { list: rows.map((row) => this.toListItem(row)), total, page, pageSize };
  }

  async create(
    userId: number,
    body: { type: string; startTime: string; endTime: string; reason: string },
  ) {
    if (body.type !== 'outing' && body.type !== 'trip') {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '申请类型无效' });
    }
    const reason = (body.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '申请事由不能为空' });
    }
    const startTime = parseBeijingDateTime(body.startTime ?? '');
    const endTime = parseBeijingDateTime(body.endTime ?? '');
    if (!startTime || !endTime) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '开始/结束时间格式无效' });
    }
    if (endTime.getTime() <= startTime.getTime()) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '结束时间必须晚于开始时间' });
    }

    const employee = await this.prisma.employee.findUnique({ where: { userId } });
    if (!employee) {
      throw new BadRequestException({
        code: ERROR_CODES.EMPLOYEE_NOT_FOUND,
        message: '当前账号未绑定员工档案',
      });
    }

    const days = calcFieldWorkDays(startTime, endTime);
    return this.prisma.attendanceFieldWork.create({
      data: {
        employeeId: employee.id,
        type: body.type,
        startTime,
        endTime,
        days: new Prisma.Decimal(days),
        reason,
        status: 'pending',
      },
    });
  }

  async submit(id: number, userId: number) {
    return this.withLock(`field-work:submit:${id}`, async () => {
      const record = await this.prisma.attendanceFieldWork.findUnique({
        where: { id },
        include: {
          employee: { select: { id: true, name: true, userId: true, departmentId: true } },
        },
      });
      if (!record) {
        throw new NotFoundException({ code: ERROR_CODES.PARAM_INVALID, message: '外出/出差申请不存在' });
      }
      if (record.employee?.userId !== userId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权限操作' });
      }
      if (record.status !== 'pending') {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '仅待提交状态可提交审批' });
      }

      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      const workflowCode = record.type === 'trip' ? 'business_trip' : 'outing';
      const typeLabel = FIELD_WORK_TYPE_LABELS[record.type] ?? '外出';
      const instance = await this.approvalClient.startInstance({
        workflowCode,
        title: `${typeLabel}申请 - ${record.employee?.name ?? ''}`,
        formData: {
          fieldWorkId: record.id,
          type: record.type,
          startTime: record.startTime.toISOString(),
          endTime: record.endTime.toISOString(),
          reason: record.reason,
        },
        userId,
        userName: user?.realName ?? '',
        departmentId: record.employee?.departmentId ?? undefined,
      });

      // CAS：仅 pending → approving，防止并发重复发起审批
      const claimed = await this.prisma.attendanceFieldWork.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'approving', approvalInstanceId: instance.id },
      });
      if (claimed.count === 0) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '当前状态不可提交' });
      }
      return this.prisma.attendanceFieldWork.findUnique({ where: { id } });
    });
  }

  async cancel(id: number, userId: number) {
    return this.withLock(`field-work:cancel:${id}`, async () => {
      const record = await this.prisma.attendanceFieldWork.findUnique({
        where: { id },
        include: { employee: { select: { userId: true } } },
      });
      if (!record) {
        throw new NotFoundException({ code: ERROR_CODES.PARAM_INVALID, message: '外出/出差申请不存在' });
      }
      if (record.employee?.userId !== userId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权限操作' });
      }
      if (record.status === 'pending') {
        await this.prisma.attendanceFieldWork.updateMany({
          where: { id, status: 'pending' },
          data: { status: 'cancelled' },
        });
        return this.prisma.attendanceFieldWork.findUnique({ where: { id } });
      }
      if (record.status === 'approving') {
        if (record.approvalInstanceId) {
          await this.approvalClient.withdraw({
            instanceId: record.approvalInstanceId,
            userId,
            reason: '取消外出/出差申请',
          });
        }
        await this.prisma.attendanceFieldWork.updateMany({
          where: { id, status: { in: ['pending', 'approving'] } },
          data: { status: 'cancelled' },
        });
        return this.prisma.attendanceFieldWork.findUnique({ where: { id } });
      }
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '当前状态不可取消' });
    });
  }

  async detail(id: number, userId: number) {
    const record = await this.prisma.attendanceFieldWork.findUnique({
      where: { id },
      include: {
        employee: {
          select: {
            id: true,
            name: true,
            employeeNo: true,
            departmentId: true,
            department: { select: { name: true } },
          },
        },
      },
    });
    if (!record) {
      throw new NotFoundException({ code: ERROR_CODES.PARAM_INVALID, message: '外出/出差申请不存在' });
    }
    const scope = await this.dataScope.visibleScope(userId);
    if (scope.selfEmployeeId) {
      if (scope.selfEmployeeId !== record.employeeId) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权查看其他员工的记录' });
      }
    } else if (!scope.all) {
      const deptId = record.employee?.departmentId;
      if (deptId == null || !scope.ids.includes(deptId)) {
        throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权查看其他员工的记录' });
      }
    }
    return this.toListItem(record);
  }
}

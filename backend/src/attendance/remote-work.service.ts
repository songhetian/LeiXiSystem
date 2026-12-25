import { Injectable, BadRequestException, NotFoundException, Optional, Logger, Inject } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationClientInterface } from '../notification/notification-client.interface';
import { ERROR_CODES } from '../common/error-codes';
import { beijingDateTimeStr, parseBeijingDateTime } from '../common/date.util';

export type RemoteWorkType = 'home' | 'remote';
export type RemoteWorkScopeType = 'employee' | 'department';

export const REMOTE_WORK_TYPE_LABELS: Record<string, string> = {
  home: '居家办公',
  remote: '异地办公',
};

export type RemoteWorkEffectiveStatus = 'active' | 'upcoming' | 'expired' | 'cancelled';

export const REMOTE_WORK_EFFECTIVE_LABELS: Record<RemoteWorkEffectiveStatus, string> = {
  active: '生效中',
  upcoming: '未开始',
  expired: '已过期',
  cancelled: '已停用',
};

/** 根据授权状态与生效时间段推导展示/筛选用状态 */
export function resolveEffectiveStatus(
  record: { status: string; startTime: Date; endTime: Date },
  now: Date = new Date(),
): RemoteWorkEffectiveStatus {
  if (record.status !== 'active') return 'cancelled';
  if (now.getTime() < record.startTime.getTime()) return 'upcoming';
  if (now.getTime() > record.endTime.getTime()) return 'expired';
  return 'active';
}

export interface CreateRemoteWorkInput {
  scopeType: RemoteWorkScopeType;
  employeeId?: number;
  departmentId?: number;
  type: RemoteWorkType;
  startTime: string;
  endTime: string;
  city?: string;
  address?: string;
  note?: string;
}

export interface RemoteWorkGrant {
  id: number;
  scopeType: string;
  employeeId: number | null;
  departmentId: number | null;
  type: string;
  startTime: Date;
  endTime: Date;
  city: string | null;
  address: string | null;
  status: string;
}

/**
 * 查询员工在指定时刻生效的居家/异地办公授权（员工级优先于部门级）。
 * 独立导出便于打卡服务直接复用，不依赖 Nest 注入。
 */
export async function findActiveRemoteWorkGrant(
  prisma: Pick<PrismaService, 'attendanceRemoteWork'>,
  employeeId: number,
  departmentId: number | null | undefined,
  at: Date = new Date(),
): Promise<RemoteWorkGrant | null> {
  const or: Prisma.AttendanceRemoteWorkWhereInput[] = [
    { scopeType: 'employee', employeeId },
  ];
  if (departmentId != null) {
    or.push({ scopeType: 'department', departmentId });
  }
  const grants = await prisma.attendanceRemoteWork.findMany({
    where: {
      status: 'active',
      startTime: { lte: at },
      endTime: { gte: at },
      OR: or,
    },
    orderBy: [{ id: 'desc' }],
  });
  if (!grants.length) return null;
  return (grants.find((g) => g.scopeType === 'employee') ?? grants[0]) as RemoteWorkGrant;
}

/**
 * 居家/异地办公授权：
 * - 管理员/HR 可按员工或部门设置，生效时间段内允许围栏外打卡；
 * - 居家不限地址（忽略 city/address），异地可指定城市/地址（仅留档，不做地址校验）；
 * - 授权只影响打卡位置校验与标记，不改迟到/早退/出勤口径，也不计入外勤/出差。
 */
@Injectable()
export class RemoteWorkService {
  private static readonly logger = new Logger(RemoteWorkService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject('NOTIFICATION_CLIENT')
    private readonly notificationService?: NotificationClientInterface,
  ) {}

  /** 授权生效/取消时给员工发站内通知；通知失败不影响授权主流程 */
  private async notifyEmployees(
    record: {
      scopeType: string;
      employeeId: number | null;
      departmentId: number | null;
      type: string;
      startTime: Date;
      endTime: Date;
      city?: string | null;
      address?: string | null;
    },
    kind: 'created' | 'cancelled',
  ) {
    if (!this.notificationService) return;
    try {
      const userIds: number[] = [];
      if (record.scopeType === 'employee' && record.employeeId) {
        const emp = await this.prisma.employee.findUnique({
          where: { id: record.employeeId },
          select: { userId: true },
        });
        if (emp?.userId) userIds.push(emp.userId);
      } else if (record.scopeType === 'department' && record.departmentId) {
        const emps = await this.prisma.employee.findMany({
          where: { departmentId: record.departmentId, status: 'active', userId: { gt: 0 } },
          select: { userId: true },
        });
        for (const e of emps) if (e.userId) userIds.push(e.userId);
      }
      if (!userIds.length) return;

      const label = REMOTE_WORK_TYPE_LABELS[record.type] ?? '居家/异地办公';
      const range = `${beijingDateTimeStr(record.startTime).slice(0, 16)} ~ ${beijingDateTimeStr(record.endTime).slice(0, 16)}`;
      const extra =
        record.type === 'remote'
          ? [record.city, record.address].filter(Boolean).join(' ')
          : '';
      const title = kind === 'created' ? `${label}授权已生效` : `${label}授权已结束`;
      const content =
        kind === 'created'
          ? `您已获得${label}授权（${range}${extra ? `，地点：${extra}` : ''}），授权期间可在围栏外打卡，正常计入出勤。`
          : `您的${label}授权（${range}）已被管理员结束，此后需按公司打卡规则打卡。`;

      await this.notificationService.createMany(userIds, {
        title,
        content,
        type: 'attendance',
        relatedType: 'remote_work',
      });
    } catch (e) {
      RemoteWorkService.logger.warn(
        `发送居家/异地办公通知失败: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private toListItem(record: any, now: Date = new Date()) {
    const employee = record.employee ?? null;
    const department = record.department ?? null;
    const effectiveStatus = resolveEffectiveStatus(record, now);
    return {
      id: record.id,
      scopeType: record.scopeType,
      scopeLabel: record.scopeType === 'department' ? '部门' : '员工',
      employeeId: record.employeeId,
      employeeName: employee?.name ?? null,
      employeeNo: employee?.employeeNo ?? null,
      departmentId: record.departmentId,
      departmentName: department?.name ?? employee?.department?.name ?? null,
      type: record.type,
      typeLabel: REMOTE_WORK_TYPE_LABELS[record.type] ?? record.type,
      startTime: record.startTime,
      endTime: record.endTime,
      city: record.city ?? null,
      address: record.address ?? null,
      note: record.note ?? null,
      status: record.status,
      effectiveStatus,
      effectiveStatusLabel: REMOTE_WORK_EFFECTIVE_LABELS[effectiveStatus],
      createdBy: record.createdBy ?? null,
      createdAt: record.createdAt,
    };
  }

  async list(params: {
    page: number;
    pageSize: number;
    scopeType?: string;
    type?: string;
    status?: string;
    effectiveStatus?: string;
    employeeId?: number;
    departmentId?: number;
  }) {
    const { page, pageSize, scopeType, type, status, effectiveStatus, employeeId, departmentId } = params;
    const now = new Date();
    const where: Prisma.AttendanceRemoteWorkWhereInput = {};
    if (scopeType) where.scopeType = scopeType;
    if (type) where.type = type;
    if (status) where.status = status;
    if (effectiveStatus === 'active') {
      where.status = 'active';
      where.startTime = { lte: now };
      where.endTime = { gte: now };
    } else if (effectiveStatus === 'upcoming') {
      where.status = 'active';
      where.startTime = { gt: now };
    } else if (effectiveStatus === 'expired') {
      where.status = 'active';
      where.endTime = { lt: now };
    } else if (effectiveStatus === 'cancelled') {
      where.status = { not: 'active' };
    }
    if (employeeId) where.employeeId = employeeId;
    if (departmentId) where.departmentId = departmentId;

    const [rows, total] = await Promise.all([
      this.prisma.attendanceRemoteWork.findMany({
        where,
        include: {
          employee: {
            select: {
              name: true,
              employeeNo: true,
              department: { select: { name: true } },
            },
          },
          department: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.attendanceRemoteWork.count({ where }),
    ]);

    return { list: rows.map((row) => this.toListItem(row, now)), total, page, pageSize };
  }

  async create(operatorId: number, input: CreateRemoteWorkInput) {
    if (input.scopeType !== 'employee' && input.scopeType !== 'department') {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '授权范围无效' });
    }
    if (input.type !== 'home' && input.type !== 'remote') {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '办公类型无效' });
    }
    const startTime = parseBeijingDateTime(input.startTime ?? '');
    const endTime = parseBeijingDateTime(input.endTime ?? '');
    if (!startTime || !endTime) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '开始/结束时间格式无效' });
    }
    if (endTime.getTime() <= startTime.getTime()) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '结束时间必须晚于开始时间' });
    }

    let employeeId: number | null = null;
    let departmentId: number | null = null;
    if (input.scopeType === 'employee') {
      if (!input.employeeId) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '请选择员工' });
      }
      const employee = await this.prisma.employee.findUnique({ where: { id: input.employeeId } });
      if (!employee) {
        throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '员工不存在' });
      }
      employeeId = input.employeeId;
    } else {
      if (!input.departmentId) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '请选择部门' });
      }
      const department = await this.prisma.department.findUnique({
        where: { id: input.departmentId },
      });
      if (!department) {
        throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '部门不存在' });
      }
      departmentId = input.departmentId;
    }

    // 同一员工/部门在重叠时间段内不允许重复授权（先结束原授权或调整时间）
    const overlap = await this.prisma.attendanceRemoteWork.findFirst({
      where: {
        status: 'active',
        scopeType: input.scopeType,
        ...(input.scopeType === 'employee' ? { employeeId } : { departmentId }),
        startTime: { lt: endTime },
        endTime: { gt: startTime },
      },
      select: { id: true },
    });
    if (overlap) {
      throw new BadRequestException({
        code: ERROR_CODES.REMOTE_WORK_OVERLAP,
        message: '所选时间段内该员工/部门已有生效授权，请调整时间或先结束原授权',
      });
    }

    // 居家不限地址：city/address 仅对异地办公有意义
    const isRemote = input.type === 'remote';
    const created = await this.prisma.attendanceRemoteWork.create({
      data: {
        scopeType: input.scopeType,
        employeeId,
        departmentId,
        type: input.type,
        startTime,
        endTime,
        city: isRemote ? input.city?.trim() || null : null,
        address: isRemote ? input.address?.trim() || null : null,
        note: input.note?.trim() || null,
        status: 'active',
        createdBy: operatorId,
      },
    });
    await this.notifyEmployees(
      { ...created, scopeType: input.scopeType, employeeId, departmentId, type: input.type, startTime, endTime },
      'created',
    );
    return created;
  }

  async remove(id: number) {
    const existing = await this.prisma.attendanceRemoteWork.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException({
        code: ERROR_CODES.REMOTE_WORK_NOT_FOUND,
        message: '居家/异地办公授权不存在',
      });
    }
    await this.prisma.attendanceRemoteWork.delete({ where: { id } });
    return { success: true };
  }

  /** 提前结束授权：置为 cancelled，保留记录便于追溯 */
  async cancel(id: number) {
    const existing = await this.prisma.attendanceRemoteWork.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException({
        code: ERROR_CODES.REMOTE_WORK_NOT_FOUND,
        message: '居家/异地办公授权不存在',
      });
    }
    if (existing.status === 'active') {
      await this.prisma.attendanceRemoteWork.update({
        where: { id },
        data: { status: 'cancelled' },
      });
      await this.notifyEmployees(existing as any, 'cancelled');
    }
    return { success: true };
  }

  /**
   * 解析员工在指定时刻生效的居家/异地办公授权。
   * 同时命中员工级与部门级时，员工级优先。
   */
  async resolveActiveGrant(
    employeeId: number,
    departmentId: number | null | undefined,
    at: Date = new Date(),
  ): Promise<RemoteWorkGrant | null> {
    return findActiveRemoteWorkGrant(this.prisma, employeeId, departmentId, at);
  }
}

import { Injectable, NotFoundException, ConflictException, BadRequestException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { ERROR_CODES } from '../common/error-codes';
import { errorCode } from '../common/error.util';

// 工单创建入参
export interface HelpdeskTicketCreateDto {
  title: string;
  description?: string;
  category?: string;
  priority?: string;
  requesterId?: number;
  assigneeId?: number | null;
}

// 工单更新入参（状态/指派等）
export interface HelpdeskTicketUpdateDto {
  title?: string;
  description?: string;
  category?: string;
  priority?: string;
  status?: string;
  assigneeId?: number | null;
}

// SLA 创建/更新入参
export interface HelpdeskSlaUpsertDto {
  name: string;
  priority: string;
  firstResponseMinutes?: number;
  resolutionMinutes?: number;
  enabled?: boolean;
}

@Injectable()
export class HelpdeskService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly dataScope?: DataScopeService,
  ) {}

  // ===== 工单（ticket） =====

  // 创建工单：自动生成 ticketNo，并按 priority 匹配启用的 SLA 设置 dueAt
  async createTicket(dto: HelpdeskTicketCreateDto) {
    const ticketNo = `TK${Date.now()}${Math.floor(Math.random() * 1000)}`;
    // 按优先级匹配启用的 SLA（取第一个命中的）
    const sla = await this.prisma.helpdeskSla.findFirst({
      where: { priority: dto.priority ?? 'medium', enabled: true },
      orderBy: { id: 'asc' },
    });

    const data: Prisma.HelpdeskTicketUncheckedCreateInput = {
      ticketNo,
      title: dto.title,
      description: dto.description,
      category: dto.category,
      priority: dto.priority ?? 'medium',
      status: 'open',
      requesterId: dto.requesterId,
      assigneeId: dto.assigneeId,
    };
    if (sla) {
      // 按 SLA 解决时限计算截止时间
      data.slaId = sla.id;
      data.dueAt = new Date(Date.now() + sla.resolutionMinutes * 60 * 1000);
    }

    try {
      const ticket = await this.prisma.helpdeskTicket.create({ data });
      return await this.findTicketById(ticket.id);
    } catch (e) {
      if (errorCode(e) === 'P2002') {
        throw new ConflictException({ code: ERROR_CODES.HELPDESK_TICKET_NO_CONFLICT, message: '工单编号重复' });
      }
      throw e;
    }
  }

  // 工单列表：可按 status / priority / assigneeId 过滤，服务端分页，并附带 requester / assignee 关联
  async listTickets(query: {
    status?: string;
    priority?: string;
    assigneeId?: number;
    page?: number;
    pageSize?: number;
    userId?: number;
  }) {
    const where: Record<string, any> = {};
    if (query.status) where.status = query.status;
    if (query.priority) where.priority = query.priority;
    if (query.assigneeId !== undefined && query.assigneeId !== null) where.assigneeId = query.assigneeId;

    // 数据范围隔离：工单按「我提交的 / 指派给我的 / 可见部门成员的」收窄，
    // 与其它业务模块一致（全量范围不过滤；无可见范围时 fail-closed 返回空集）
    if (this.dataScope && query.userId !== undefined) {
      const scope = await this.dataScope.visibleScope(query.userId);
      if (!scope.all) {
        let allowedUserIds: number[] = [];
        if (scope.selfEmployeeId !== undefined) {
          allowedUserIds = [query.userId];
        } else if (scope.ids.length > 0) {
          const users = await this.prisma.user.findMany({
            where: { departmentId: { in: scope.ids } },
            select: { id: true },
          });
          allowedUserIds = Array.from(new Set([query.userId, ...(users ?? []).map((u: any) => u.id)]));
        }
        if (allowedUserIds.length === 0) {
          return { list: [], total: 0, page: 1, pageSize: query.pageSize && query.pageSize > 0 ? query.pageSize : 10 };
        }
        where.AND = [
          ...(where.AND ?? []),
          { OR: [{ requesterId: { in: allowedUserIds } }, { assigneeId: { in: allowedUserIds } }] },
        ];
      }
    }

    // 分页参数兜底：非法值（0 / 负数）回落默认，避免出现负数 skip
    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize = query.pageSize && query.pageSize > 0 ? query.pageSize : 10;

    // count 与 findMany 共用同一 where，保证 total 与当前页口径一致
    const [total, list] = await Promise.all([
      this.prisma.helpdeskTicket.count({ where }),
      this.prisma.helpdeskTicket.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        // 列表只取前端展示所需列；description 供工单编辑弹窗回填，故保留
        select: {
          id: true,
          ticketNo: true,
          title: true,
          description: true,
          category: true,
          priority: true,
          status: true,
          requesterId: true,
          assigneeId: true,
          dueAt: true,
          createdAt: true,
        },
      }),
    ]);
    return { list: await this.enrichTicketPeople(list), total, page, pageSize };
  }

  // 查询单个工单（带关联人员信息）
  private async findTicketById(id: number) {
    const ticket = await this.prisma.helpdeskTicket.findUnique({ where: { id } });
    if (!ticket) throw new NotFoundException({ code: ERROR_CODES.HELPDESK_TICKET_NOT_FOUND, message: '工单不存在' });
    const enriched = await this.enrichTicketPeople([ticket]);
    return enriched[0];
  }

  // 为工单补充 requester / assignee 关联（关联到 User 的员工信息）
  private async enrichTicketPeople(tickets: any[]) {
    const ids = new Set<number>();
    for (const t of tickets) {
      if (t.requesterId) ids.add(t.requesterId);
      if (t.assigneeId) ids.add(t.assigneeId);
    }
    const peopleMap: Record<number, { id: number; name: string | null; employeeNo: string | null }> = {};
    if (ids.size) {
      const employees = await this.prisma.employee.findMany({
        where: { userId: { in: [...ids] } },
        select: { id: true, userId: true, name: true, employeeNo: true },
      });
      for (const emp of employees) {
        if (emp.userId) peopleMap[emp.userId] = { id: emp.id, name: emp.name, employeeNo: emp.employeeNo };
      }
    }
    return tickets.map((t) => ({
      ...t,
      requester: t.requesterId ? peopleMap[t.requesterId] ?? null : null,
      assignee: t.assigneeId ? peopleMap[t.assigneeId] ?? null : null,
    }));
  }

  // 更新工单：状态 / 指派等
  async updateTicket(id: number, dto: HelpdeskTicketUpdateDto) {
    await this.findTicketById(id);
    const data: Record<string, any> = {};
    for (const key of Object.keys(dto)) {
      if (dto[key as keyof HelpdeskTicketUpdateDto] !== undefined) {
        data[key] = dto[key as keyof HelpdeskTicketUpdateDto];
      }
    }
    await this.prisma.helpdeskTicket.update({ where: { id }, data });
    return await this.findTicketById(id);
  }

  // 关闭工单：写入 resolvedAt
  async resolveTicket(id: number) {
    await this.findTicketById(id);
    const data: Record<string, any> = { status: 'resolved', resolvedAt: new Date() };
    await this.prisma.helpdeskTicket.update({ where: { id }, data });
    return await this.findTicketById(id);
  }

  async removeTicket(id: number) {
    await this.findTicketById(id);
    await this.prisma.helpdeskTicket.delete({ where: { id } });
    return { success: true };
  }

  // ===== SLA =====
  async listSlas() {
    const list = await this.prisma.helpdeskSla.findMany({ orderBy: [{ priority: 'asc' }, { id: 'asc' }] });
    return { list, total: list.length };
  }

  async createSla(dto: HelpdeskSlaUpsertDto) {
    try {
      return await this.prisma.helpdeskSla.create({
        data: {
          name: dto.name,
          priority: dto.priority,
          firstResponseMinutes: dto.firstResponseMinutes ?? 60,
          resolutionMinutes: dto.resolutionMinutes ?? 480,
          enabled: dto.enabled ?? true,
        },
      });
    } catch (e) {
      if (errorCode(e) === 'P2002') {
        throw new ConflictException({ code: ERROR_CODES.HELPDESK_SLA_NAME_EXISTS, message: 'SLA 名称已存在' });
      }
      throw e;
    }
  }

  async updateSla(id: number, dto: Partial<HelpdeskSlaUpsertDto>) {
    const sla = await this.prisma.helpdeskSla.findUnique({ where: { id } });
    if (!sla) throw new NotFoundException({ code: ERROR_CODES.HELPDESK_SLA_NOT_FOUND, message: 'SLA 不存在' });
    const data: Record<string, any> = {};
    for (const key of Object.keys(dto)) {
      if (dto[key as keyof HelpdeskSlaUpsertDto] !== undefined) {
        data[key] = dto[key as keyof HelpdeskSlaUpsertDto];
      }
    }
    try {
      return await this.prisma.helpdeskSla.update({ where: { id }, data });
    } catch (e) {
      if (errorCode(e) === 'P2002') {
        throw new ConflictException({ code: ERROR_CODES.HELPDESK_SLA_NAME_EXISTS, message: 'SLA 名称已存在' });
      }
      throw e;
    }
  }

  async removeSla(id: number) {
    const sla = await this.prisma.helpdeskSla.findUnique({ where: { id } });
    if (!sla) throw new NotFoundException({ code: ERROR_CODES.HELPDESK_SLA_NOT_FOUND, message: 'SLA 不存在' });
    // 如果 SLA 已被工单使用则不允许删除
    const used = await this.prisma.helpdeskTicket.count({ where: { slaId: id }, take: 1 });
    if (used > 0) {
      throw new BadRequestException({ code: ERROR_CODES.HELPDESK_SLA_IN_USE, message: '该 SLA 已被工单使用，无法删除' });
    }
    await this.prisma.helpdeskSla.delete({ where: { id } });
    return { success: true };
  }
}
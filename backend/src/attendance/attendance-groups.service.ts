import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ERROR_CODES } from '../common/error-codes';

/**
 * 考勤组（ADR-0030）：钉钉式「一组共享默认班次的人」。
 *
 * 与部门的关系：**两条正交维度**。公司真实的考勤报表里同时存在
 * 「部门 = 客服部」与「考勤组 = 林内销售部 / 雀巢 / 童年时光 / POP / 林内自营 / 剑灵科技」，
 * 说明按业务线分组排班/统计是刚性需求，而部门树只能表达一条主维度。
 * 因此考勤组独立成表，员工可选挂一个组，排班与月报都能按组聚合。
 */
@Injectable()
export class AttendanceGroupsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 负责人存在性校验：表上 leaderId 没有外键约束，坏 id 原本会以
   * Prisma P2003 外键违例（若某天加了约束）或静默落库（现状）的方式失败。
   * 在职口径：active / probation 可任负责人，resigned / retired 不可。
   */
  private async assertLeaderExists(leaderId: number) {
    const emp = await this.prisma.employee.findUnique({
      where: { id: leaderId },
      select: { id: true, status: true },
    });
    if (!emp || emp.status === 'resigned' || emp.status === 'retired') {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.PARAM_INVALID,
        detail: '考勤组负责人不存在',
      });
    }
  }

  async list(params: { departmentId?: number; keyword?: string; status?: string }) {
    const where: Prisma.AttendanceGroupWhereInput = {};
    if (params.departmentId) where.departmentId = params.departmentId;
    if (params.status) where.status = params.status;
    if (params.keyword) {
      where.OR = [
        { name: { contains: params.keyword } },
        { code: { contains: params.keyword } },
      ];
    }

    const rows = await this.prisma.attendanceGroup.findMany({
      where,
      include: {
        department: { select: { id: true, name: true } },
        shift: { select: { id: true, name: true, startTime: true, endTime: true } },
        _count: { select: { employees: true } },
      },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
    return {
      list: rows.map((row) => ({
        ...row,
        employeeCount: row._count.employees,
        _count: undefined,
      })),
      total: rows.length,
    };
  }

  async create(dto: {
    code: string;
    name: string;
    departmentId?: number | null;
    shiftId?: number | null;
    leaderId?: number | null;
    rotationShiftIds?: number[] | null;
    rotationCycleDays?: number;
    description?: string | null;
  }) {
    if (!dto.code?.trim() || !dto.name?.trim()) {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '考勤组编码与名称不能为空',
      });
    }
    if (dto.leaderId != null) await this.assertLeaderExists(dto.leaderId);
    try {
      return await this.prisma.attendanceGroup.create({
        data: {
          code: dto.code.trim(),
          name: dto.name.trim(),
          departmentId: dto.departmentId ?? null,
          shiftId: dto.shiftId ?? null,
          leaderId: dto.leaderId ?? null,
          rotationShiftIds: dto.rotationShiftIds?.length ? dto.rotationShiftIds : undefined,
          rotationCycleDays: dto.rotationCycleDays ?? 1,
          description: dto.description ?? null,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          code: ERROR_CODES.PARAM_INVALID,
          detail: '考勤组编码已存在',
        });
      }
      throw err;
    }
  }

  async update(
    id: number,
    dto: {
      code?: string;
      name?: string;
      departmentId?: number | null;
      shiftId?: number | null;
      leaderId?: number | null;
      status?: string;
      rotationShiftIds?: number[] | null;
      rotationCycleDays?: number;
      description?: string | null;
    },
  ) {
    await this.ensureExists(id);
    const data: Prisma.AttendanceGroupUpdateInput = {};
    if (dto.code !== undefined) data.code = dto.code.trim();
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.departmentId !== undefined) {
      data.department = dto.departmentId ? { connect: { id: dto.departmentId } } : { disconnect: true };
    }
    if (dto.shiftId !== undefined) {
      data.shift = dto.shiftId ? { connect: { id: dto.shiftId } } : { disconnect: true };
    }
    if (dto.leaderId !== undefined && dto.leaderId !== null) {
      await this.assertLeaderExists(dto.leaderId);
    }
    if (dto.leaderId !== undefined) data.leaderId = dto.leaderId;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.rotationShiftIds !== undefined) {
      // 空数组等价于「取消轮转」，写成 Prisma.DbNull 才能把 JSON 列清空
      data.rotationShiftIds = dto.rotationShiftIds?.length ? dto.rotationShiftIds : Prisma.DbNull;
    }
    if (dto.rotationCycleDays !== undefined) data.rotationCycleDays = dto.rotationCycleDays;
    if (dto.description !== undefined) data.description = dto.description;

    try {
      return await this.prisma.attendanceGroup.update({ where: { id }, data });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          code: ERROR_CODES.PARAM_INVALID,
          detail: '考勤组编码已存在',
        });
      }
      throw err;
    }
  }

  /**
   * 删除考勤组：只解绑成员，不删员工。
   * 员工与组是 SetNull 外键，删组后成员的 attendanceGroupId 自动置空，
   * 他们的历史排班/日报不受影响（考勤组本身不存考勤事实）。
   */
  async remove(id: number) {
    await this.ensureExists(id);
    await this.prisma.attendanceGroup.delete({ where: { id } });
    return { success: true };
  }

  /** 组成员（排班批量生成时按组取人） */
  async members(groupId: number) {
    const group = await this.ensureExists(groupId);
    const employees = await this.prisma.employee.findMany({
      where: { attendanceGroupId: groupId },
      select: {
        id: true,
        employeeNo: true,
        name: true,
        status: true,
        department: { select: { id: true, name: true } },
      },
      orderBy: { employeeNo: 'asc' },
    });
    return { group, employees };
  }

  /** 批量调整成员：整组替换（前端勾选后一次提交），避免逐人调用 */
  async setMembers(groupId: number, employeeIds: number[]) {
    await this.ensureExists(groupId);
    const unique = Array.from(new Set(employeeIds ?? []));
    return this.prisma.$transaction(async (tx) => {
      // 先解绑原成员再绑定新成员：整组替换语义，避免「移出的人」还挂着本组
      await tx.employee.updateMany({
        where: { attendanceGroupId: groupId, ...(unique.length ? { id: { notIn: unique } } : {}) },
        data: { attendanceGroupId: null },
      });
      if (unique.length) {
        await tx.employee.updateMany({
          where: { id: { in: unique } },
          data: { attendanceGroupId: groupId },
        });
      }
      return { count: unique.length };
    });
  }

  private async ensureExists(id: number) {
    const group = await this.prisma.attendanceGroup.findUnique({ where: { id } });
    if (!group) {
      throw new NotFoundException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '考勤组不存在',
      });
    }
    return group;
  }
}

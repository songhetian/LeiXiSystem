import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ERROR_CODES } from '../common/error-codes';

// 打卡定位入参
export interface AttendanceLocationUpsertDto {
  name: string;
  address?: string;
  latitude: number;
  longitude: number;
  radius?: number;
  workType?: string;
  enabled?: boolean;
}

@Injectable()
export class AttendanceLocationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const [list, groups] = await Promise.all([
      this.prisma.attendanceLocation.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.employee.groupBy({
        by: ['attendanceLocationId'],
        where: { status: 'active', attendanceLocationId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const countMap = new Map<number, number>(
      groups
        .filter((g: any) => g.attendanceLocationId != null)
        .map((g: any) => [g.attendanceLocationId as number, g._count._all as number]),
    );
    return {
      list: list.map((loc: any) => ({ ...loc, employeeCount: countMap.get(loc.id) ?? 0 })),
      total: list.length,
    };
  }

  /** 打卡点人数与人员明细统计（在职员工按归属打卡点分组，未归属归入未分配） */
  async stats() {
    const [locations, employees] = await Promise.all([
      this.prisma.attendanceLocation.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.employee.findMany({
        where: { status: 'active' },
        select: {
          id: true,
          name: true,
          employeeNo: true,
          punchPolicy: true,
          attendanceLocationId: true,
          departmentId: true,
          department: { select: { id: true, name: true } },
        },
        orderBy: { id: 'asc' },
      }),
    ]);
    const locationIds = new Set<number>(locations.map((l: any) => l.id));
    const groupMap = new Map<number, any[]>();
    const unassigned: any[] = [];
    for (const emp of employees as any[]) {
      const locId = emp.attendanceLocationId;
      if (locId != null && locationIds.has(locId)) {
        const arr = groupMap.get(locId) ?? [];
        arr.push(emp);
        groupMap.set(locId, arr);
      } else {
        unassigned.push(emp);
      }
    }
    const toItem = (emp: any) => ({
      id: emp.id,
      name: emp.name,
      employeeNo: emp.employeeNo,
      punchPolicy: emp.punchPolicy,
      departmentId: emp.departmentId,
      departmentName: emp.department?.name ?? '',
    });
    const locationsWithEmployees = locations.map((loc: any) => {
      const list = (groupMap.get(loc.id) ?? []).map(toItem);
      return { ...loc, employeeCount: list.length, employees: list };
    });
    return {
      totalLocations: locations.length,
      totalEmployees: employees.length,
      assignedCount: employees.length - unassigned.length,
      unassignedCount: unassigned.length,
      locations: locationsWithEmployees,
      unassignedEmployees: unassigned.map(toItem),
    };
  }

  /** 把员工分配到打卡点（从原打卡点移入），或从该打卡点移除 */
  async assignEmployees(id: number, employeeIds: number[], action: 'assign' | 'remove' = 'assign') {
    const location = await this.prisma.attendanceLocation.findUnique({ where: { id } });
    if (!location) {
      throw new NotFoundException({ code: ERROR_CODES.ATTENDANCE_LOCATION_NOT_FOUND, message: '打卡定位不存在' });
    }
    const ids = [...new Set(employeeIds)].filter((v) => Number.isInteger(v) && v > 0);
    if (ids.length === 0) return { success: true, count: 0 };
    if (action === 'remove') {
      const result = await this.prisma.employee.updateMany({
        where: { id: { in: ids }, attendanceLocationId: id },
        data: { attendanceLocationId: null },
      });
      return { success: true, count: result.count };
    }
    const result = await this.prisma.employee.updateMany({
      where: { id: { in: ids }, status: 'active' },
      data: { attendanceLocationId: id },
    });
    return { success: true, count: result.count };
  }

  async create(dto: AttendanceLocationUpsertDto) {
    return await this.prisma.attendanceLocation.create({
      data: {
        name: dto.name,
        address: dto.address,
        latitude: dto.latitude,
        longitude: dto.longitude,
        radius: dto.radius ?? 100,
        workType: dto.workType ?? 'office',
        enabled: dto.enabled ?? true,
      },
    });
  }

  async update(id: number, dto: Partial<AttendanceLocationUpsertDto>) {
    const location = await this.prisma.attendanceLocation.findUnique({ where: { id } });
    if (!location) throw new NotFoundException({ code: ERROR_CODES.ATTENDANCE_LOCATION_NOT_FOUND, message: '打卡定位不存在' });
    const data: Record<string, any> = {};
    for (const key of Object.keys(dto)) {
      if (dto[key as keyof AttendanceLocationUpsertDto] !== undefined) {
        data[key] = dto[key as keyof AttendanceLocationUpsertDto];
      }
    }
    return await this.prisma.attendanceLocation.update({ where: { id }, data });
  }

  async remove(id: number) {
    const location = await this.prisma.attendanceLocation.findUnique({ where: { id } });
    if (!location) throw new NotFoundException({ code: ERROR_CODES.ATTENDANCE_LOCATION_NOT_FOUND, message: '打卡定位不存在' });
    await this.prisma.attendanceLocation.delete({ where: { id } });
    return { success: true };
  }
}
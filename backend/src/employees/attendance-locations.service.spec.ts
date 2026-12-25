import { AttendanceLocationsService } from './attendance-locations.service';
import { messageOf } from '../common/error-messages';

function createMockPrisma() {
  return {
    attendanceLocation: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    employee: {
      groupBy: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
  } as any;
}

// 捕获异常 payload：全局过滤器会用 ERROR_MESSAGES[code] 覆盖抛出 message
async function catchPayload(fn: () => Promise<unknown>): Promise<any> {
  try {
    await fn();
  } catch (e: any) {
    return e.getResponse?.() ?? e.response ?? e;
  }
  throw new Error('预期抛出异常，但未抛出');
}

describe('AttendanceLocationsService - 错误码语义（不得复用考勤域 2001）', () => {
  let service: AttendanceLocationsService;
  let prisma: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new AttendanceLocationsService(prisma);
  });

  afterEach(() => jest.clearAllMocks());

  it('打卡定位不存在：中央文案为「打卡定位不存在」', async () => {
    prisma.attendanceLocation.findUnique.mockResolvedValue(null);

    const payload = await catchPayload(() => service.update(999, { name: 'x' }));

    expect(payload.code).not.toBe(2001);
    expect(messageOf(payload.code)).toBe('打卡定位不存在');
  });

  it('删除时打卡定位不存在：中央文案为「打卡定位不存在」', async () => {
    prisma.attendanceLocation.findUnique.mockResolvedValue(null);

    const payload = await catchPayload(() => service.remove(999));

    expect(payload.code).not.toBe(2001);
    expect(messageOf(payload.code)).toBe('打卡定位不存在');
  });

  it('list 附带各打卡点在职人数', async () => {
    prisma.attendanceLocation.findMany.mockResolvedValue([
      { id: 1, name: '总部' },
      { id: 2, name: '分部' },
    ]);
    prisma.employee.groupBy.mockResolvedValue([
      { attendanceLocationId: 1, _count: { _all: 12 } },
    ]);

    const result = await service.list();

    expect(result.list[0]).toEqual(expect.objectContaining({ id: 1, employeeCount: 12 }));
    expect(result.list[1]).toEqual(expect.objectContaining({ id: 2, employeeCount: 0 }));
  });

  it('stats 按打卡点分组统计人数与人员明细，未归属归入未分配', async () => {
    prisma.attendanceLocation.findMany.mockResolvedValue([
      { id: 1, name: '总部' },
      { id: 2, name: '分部' },
    ]);
    prisma.employee.findMany.mockResolvedValue([
      { id: 1, name: '张三', employeeNo: 'A0001', punchPolicy: 'office', attendanceLocationId: 1, departmentId: 10, department: { id: 10, name: '研发部' } },
      { id: 2, name: '李四', employeeNo: 'A0002', punchPolicy: 'office', attendanceLocationId: 1, departmentId: 10, department: { id: 10, name: '研发部' } },
      { id: 3, name: '王五', employeeNo: 'A0003', punchPolicy: 'home', attendanceLocationId: null, departmentId: 20, department: { id: 20, name: '市场部' } },
      { id: 4, name: '赵六', employeeNo: 'A0004', punchPolicy: 'office', attendanceLocationId: 999, departmentId: 20, department: { id: 20, name: '市场部' } },
    ]);

    const result = await service.stats();

    expect(result.totalLocations).toBe(2);
    expect(result.totalEmployees).toBe(4);
    expect(result.assignedCount).toBe(2);
    expect(result.unassignedCount).toBe(2);
    expect(result.locations[0].employeeCount).toBe(2);
    expect(result.locations[0].employees.map((e: any) => e.name)).toEqual(['张三', '李四']);
    expect(result.locations[1].employeeCount).toBe(0);
    expect(result.unassignedEmployees.map((e: any) => e.name)).toEqual(['王五', '赵六']);
  });

  it('assignEmployees：assign 仅更新在职员工并归属到当前打卡点', async () => {
    prisma.attendanceLocation.findUnique.mockResolvedValue({ id: 1, name: '总部' });
    prisma.employee.updateMany.mockResolvedValue({ count: 2 });

    const result = await service.assignEmployees(1, [1, 2, 2], 'assign');

    expect(result).toEqual({ success: true, count: 2 });
    expect(prisma.employee.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 2] }, status: 'active' },
      data: { attendanceLocationId: 1 },
    });
  });

  it('assignEmployees：remove 仅清除归属当前打卡点的员工', async () => {
    prisma.attendanceLocation.findUnique.mockResolvedValue({ id: 1, name: '总部' });
    prisma.employee.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.assignEmployees(1, [2], 'remove');

    expect(result).toEqual({ success: true, count: 1 });
    expect(prisma.employee.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [2] }, attendanceLocationId: 1 },
      data: { attendanceLocationId: null },
    });
  });
});

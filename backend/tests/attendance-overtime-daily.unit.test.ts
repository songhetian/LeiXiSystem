// 考勤日报 · 加班不再从打卡推算（ADR-0041）
//
// 规格：
//  - 加班时长以已批加班申请的起止时间为准，日报加班字段统一写 0（保留列兼容历史数据）
//  - 无排班的休息日/法定节假日到岗仍生成日报（记录出勤事实），但不计加班
//  - 日报记 unpaidLeaveDays（无薪假天数），月报/算薪据此只让无薪假取消全勤奖
import { Prisma } from '@prisma/client';
import { AttendanceDailyService } from '../src/attendance/attendance-daily.service';

function createMockPrisma() {
  return {
    schedule: { findMany: jest.fn() },
    employee: { findMany: jest.fn(), findUnique: jest.fn() },
    leaveRecord: { findMany: jest.fn() },
    punchLog: { findMany: jest.fn() },
    punchMakeup: { findMany: jest.fn() },
    attendanceFieldWork: { findMany: jest.fn().mockResolvedValue([]) },
    overtimeRecord: { findMany: jest.fn() },
    holiday: { findMany: jest.fn() },
    attendanceDaily: { upsert: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    // S25 起重算会读取异常规则并同步异常记录；未配置规则 → 不产生记录
    attendanceExceptionRule: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceException: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };
}

const EMP = { id: 1, employeeNo: 'EMP0001' };
const SHIFT = { id: 1, startTime: '09:00', endTime: '18:00', isNextDay: false };

function schedule(workDate: string) {
  return {
    id: 1,
    employeeId: 1,
    shiftId: 1,
    workDate: new Date(workDate),
    employee: EMP,
    shift: SHIFT,
  };
}

/** 北京时间某日的 HH:mm → 真实时刻（UTC+8） */
function bj(date: string, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  return new Date(`${date}T${String(h - 8).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`);
}

describe('AttendanceDailyService · 日报不再推算加班（ADR-0041）', () => {
  let service: AttendanceDailyService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let dataScope: { visibleScope: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    dataScope = { visibleScope: jest.fn().mockResolvedValue({ all: true }) };
    service = new AttendanceDailyService(
      prisma as any,
      dataScope as any,
      { checkDateRangeHasConfirmedMonthly: jest.fn().mockResolvedValue(undefined) } as any,
      // 全局口径缺省：宽限 0、提前到岗窗口 60，保持既有用例的判定结果
      { getSettings: jest.fn().mockResolvedValue({}) } as any,
    );
    prisma.punchMakeup.findMany.mockResolvedValue([]);
    prisma.attendanceFieldWork.findMany.mockResolvedValue([]);
    prisma.overtimeRecord.findMany.mockResolvedValue([]);
    prisma.holiday.findMany.mockResolvedValue([]);
    prisma.employee.findMany.mockResolvedValue([]);
    prisma.attendanceDaily.upsert.mockResolvedValue({ id: 1 });
    prisma.leaveRecord.findMany.mockResolvedValue([]);
  });

  it('平日实际超时 90 分钟且有已批申请 → 日报加班字段仍写 0（不读申请、不推算）', async () => {
    prisma.schedule.findMany.mockResolvedValue([schedule('2026-08-10')]);
    prisma.punchLog.findMany.mockResolvedValue([
      { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '08:55') },
      { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '19:30') },
    ]);
    prisma.overtimeRecord.findMany.mockResolvedValue([
      { employeeId: 1, overtimeDate: new Date('2026-08-10'), hours: new Prisma.Decimal(1.5) },
    ]);

    await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

    const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
    expect(data.overtimeMinutes).toBe(0);
    expect(data.overtimeWeekdayMinutes).toBe(0);
    expect(data.overtimeWeekendMinutes).toBe(0);
    expect(data.overtimeHolidayMinutes).toBe(0);
    // 日报重算链路不再查询加班申请（加班由月报/工作台直接读申请）
    expect(prisma.overtimeRecord.findMany).not.toHaveBeenCalled();
  });

  it('休息日（周末）无排班到岗 → 仍生成日报记录出勤事实，但加班字段为 0', async () => {
    // 2026-08-02 为周日，无排班
    prisma.schedule.findMany.mockResolvedValue([]);
    prisma.employee.findMany.mockResolvedValue([EMP]);
    prisma.punchLog.findMany.mockResolvedValue([
      { employeeNo: 'EMP0001', punchTime: bj('2026-08-02', '09:00') },
      { employeeNo: 'EMP0001', punchTime: bj('2026-08-02', '17:33') },
    ]);

    await service.recalculate({ startDate: '2026-08-02', endDate: '2026-08-02', userId: 1 });

    expect(prisma.attendanceDaily.upsert).toHaveBeenCalled();
    const call = prisma.attendanceDaily.upsert.mock.calls[0][0];
    expect(call.where.employeeId_workDate.workDate).toEqual(new Date('2026-08-02'));
    expect(call.create.status).toBe('weekend');
    expect(call.create.overtimeMinutes).toBe(0);
    expect(call.create.overtimeWeekendMinutes).toBe(0);
    expect(call.create.overtimeWeekdayMinutes).toBe(0);
    expect(call.create.overtimeHolidayMinutes).toBe(0);
  });

  it('法定节假日无排班到岗 → 生成日报（状态 holiday），加班字段为 0', async () => {
    prisma.schedule.findMany.mockResolvedValue([]);
    prisma.employee.findMany.mockResolvedValue([EMP]);
    prisma.holiday.findMany.mockResolvedValue([
      { date: new Date('2026-10-01'), dayType: 'holiday' },
    ]);
    prisma.punchLog.findMany.mockResolvedValue([
      { employeeNo: 'EMP0001', punchTime: bj('2026-10-01', '09:00') },
      { employeeNo: 'EMP0001', punchTime: bj('2026-10-01', '12:00') },
    ]);

    await service.recalculate({ startDate: '2026-10-01', endDate: '2026-10-01', userId: 1 });

    const call = prisma.attendanceDaily.upsert.mock.calls[0][0];
    expect(call.create.status).toBe('holiday');
    expect(call.create.overtimeMinutes).toBe(0);
    expect(call.create.overtimeHolidayMinutes).toBe(0);
    expect(call.create.overtimeWeekdayMinutes).toBe(0);
    expect(call.create.overtimeWeekendMinutes).toBe(0);
  });

  it('无薪假 → unpaidLeaveDays 记录天数', async () => {
    prisma.schedule.findMany.mockResolvedValue([schedule('2026-08-10')]);
    prisma.punchLog.findMany.mockResolvedValue([]);
    prisma.leaveRecord.findMany.mockResolvedValue([
      {
        employeeId: 1,
        startDate: new Date('2026-08-10'),
        endDate: new Date('2026-08-10'),
        days: new Prisma.Decimal(1),
        status: 'approved',
        vacationType: { isPaid: false },
      },
    ]);

    await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

    const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
    expect(data.status).toBe('leave');
    expect(Number(data.unpaidLeaveDays)).toBe(1);
  });

  it('有薪假 → unpaidLeaveDays 为 0（不影响全勤奖）', async () => {
    prisma.schedule.findMany.mockResolvedValue([schedule('2026-08-10')]);
    prisma.punchLog.findMany.mockResolvedValue([]);
    prisma.leaveRecord.findMany.mockResolvedValue([
      {
        employeeId: 1,
        startDate: new Date('2026-08-10'),
        endDate: new Date('2026-08-10'),
        days: new Prisma.Decimal(1),
        status: 'approved',
        vacationType: { isPaid: true },
      },
    ]);

    await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

    const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
    expect(data.status).toBe('leave');
    expect(Number(data.unpaidLeaveDays)).toBe(0);
  });
});

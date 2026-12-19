import { Prisma } from '@prisma/client';
import { AttendanceDailyService } from './attendance-daily.service';

// S25 · 日报重算口径回归：宽限期、休息班次、跨天班次提前到岗
// 这三类此前都没有判定分支，属「配了参数但重算不认」的真实缺陷。

function createMockPrisma() {
  return {
    schedule: { findMany: jest.fn() },
    employee: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([{ id: 1, employeeNo: 'EMP0001' }]) },
    leaveRecord: { findMany: jest.fn().mockResolvedValue([]) },
    punchLog: { findMany: jest.fn() },
    punchMakeup: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceFieldWork: { findMany: jest.fn().mockResolvedValue([]) },
    overtimeRecord: { findMany: jest.fn().mockResolvedValue([]) },
    holiday: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceDaily: { upsert: jest.fn().mockResolvedValue({ id: 1 }), findMany: jest.fn(), count: jest.fn() },
    shift: { findUnique: jest.fn() },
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

/** 北京时间某日的 HH:mm → 真实时刻（UTC+8）。用分钟偏移而非拼字符串，凌晨时刻也不会算出 -2 点 */
function bj(date: string, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + (h * 60 + m - 480) * 60000);
}

function schedule(workDate: string, shift: Record<string, unknown>) {
  return {
    id: 1,
    employeeId: 1,
    shiftId: 1,
    workDate: new Date(workDate),
    employee: EMP,
    shift: { id: 1, isRest: false, lateThreshold: 0, earlyThreshold: 0, useGlobalThreshold: true, ...shift },
  };
}

describe('AttendanceDailyService · 重算口径（S25）', () => {
  let service: AttendanceDailyService;
  let prisma: ReturnType<typeof createMockPrisma>;

  function build(settings: Record<string, number> = {}) {
    service = new AttendanceDailyService(
      prisma as any,
      { visibleScope: jest.fn().mockResolvedValue({ all: true }) } as any,
      { checkDateRangeHasConfirmedMonthly: jest.fn().mockResolvedValue(undefined) } as any,
      { getSettings: jest.fn().mockResolvedValue(settings) } as any,
    );
  }

  beforeEach(() => {
    prisma = createMockPrisma();
  });

  describe('迟到/早退宽限期', () => {
    it('宽限内（迟到 29 分钟 / 宽限 30）不计迟到，状态 normal', async () => {
      build({ lateThreshold: 30, earlyThreshold: 30, earlyClockInMinutes: 60 });
      prisma.schedule.findMany.mockResolvedValue([schedule('2026-08-10', { startTime: '09:00', endTime: '18:00', isNextDay: false })]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '09:29') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:00') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.lateMinutes).toBe(0);
      expect(data.status).toBe('normal');
    });

    it('超出宽限（迟到 31 分钟 / 宽限 30）按实际偏差全额计', async () => {
      build({ lateThreshold: 30, earlyThreshold: 30 });
      prisma.schedule.findMany.mockResolvedValue([schedule('2026-08-10', { startTime: '09:00', endTime: '18:00', isNextDay: false })]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '09:31') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:00') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.lateMinutes).toBe(31);
      expect(data.status).toBe('late');
    });

    it('班次声明 useGlobalThreshold=false 时用自己的阈值，不被全局覆盖', async () => {
      build({ lateThreshold: 30, earlyThreshold: 30 });
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2026-08-10', {
          startTime: '09:00',
          endTime: '18:00',
          isNextDay: false,
          useGlobalThreshold: false,
          lateThreshold: 5,
        }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '09:10') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:00') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.lateMinutes).toBe(10);
      expect(data.status).toBe('late');
    });
  });

  describe('休息班次（Shift.isRest）', () => {
    it('排了休息班次且当天无打卡 → 记休息，不记缺勤', async () => {
      build();
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2026-08-10', { startTime: '00:00', endTime: '00:00', isNextDay: false, isRest: true }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.status).toBe('weekend');
      expect(data.punchCount).toBe(0);
      expect(data.lateMinutes).toBe(0);
    });

    it('休息班次当天到岗 → 记休息且不判迟到早退，日报加班字段为 0（加班走申请）', async () => {
      build();
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2026-08-10', { startTime: '00:00', endTime: '00:00', isNextDay: false, isRest: true }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '10:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '15:00') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.status).toBe('weekend');
      expect(data.lateMinutes).toBe(0);
      expect(data.earlyMinutes).toBe(0);
      expect(data.overtimeMinutes).toBe(0);
      expect(data.overtimeWeekendMinutes).toBe(0);
      expect(data.overtimeWeekdayMinutes).toBe(0);
    });
  });

  describe('跨天班次提前到岗', () => {
    it('21:00 提前到岗打卡不再被推到次日（否则首卡变末卡、凭空多出 15 小时加班）', async () => {
      build({ earlyClockInMinutes: 60 });
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2026-08-10', { startTime: '22:00', endTime: '06:00', isNextDay: true }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '21:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-11', '06:00') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.punchCount).toBe(2);
      expect(data.lateMinutes).toBe(0);
      expect(data.earlyMinutes).toBe(0);
      expect(data.overtimeMinutes).toBe(0);
      expect(data.firstPunch.toISOString()).toBe('2026-08-10T13:00:00.000Z'); // 北京 21:00
      expect(data.lastPunch.toISOString()).toBe('2026-08-10T22:00:00.000Z'); // 北京 8/11 06:00
    });
  });

  describe('异常规则生效（规则不再只存不用）', () => {
    const lateRule = {
      id: 1,
      name: '迟到超10分钟',
      type: 'late',
      departmentId: null,
      threshold: 10,
      thresholdMax: null,
      autoResolve: false,
      autoResolveType: null,
      deductMinutes: 30,
      status: 'enabled',
      sortOrder: 0,
    };

    beforeEach(() => {
      build();
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2026-08-10', { startTime: '09:00', endTime: '18:00', isNextDay: false }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '09:25') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:00') },
      ]);
    });

    it('迟到超过规则阈值 → 落一条带自动标记的异常记录', async () => {
      prisma.attendanceExceptionRule.findMany.mockResolvedValue([lateRule]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      expect(prisma.attendanceException.create).toHaveBeenCalledTimes(1);
      expect(prisma.attendanceException.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          employeeId: 1,
          type: 'late',
          status: 'pending',
          deductMinutes: 30,
        }),
      });
      expect((prisma.attendanceException.create.mock.calls[0][0].data as any).description).toContain('[自动]');
    });

    it('重算幂等：已存在的自动异常不重复创建', async () => {
      prisma.attendanceExceptionRule.findMany.mockResolvedValue([lateRule]);
      prisma.attendanceException.findMany.mockResolvedValue([
        {
          id: 77,
          employeeId: 1,
          workDate: new Date('2026-08-10'),
          type: 'late',
          status: 'pending',
          description: '[自动] 迟到 25 分钟（规则：迟到超10分钟）',
          deductMinutes: 30,
        },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      expect(prisma.attendanceException.create).not.toHaveBeenCalled();
      expect(prisma.attendanceException.update).not.toHaveBeenCalled();
    });

    it('补卡通过后不再迟到 → 清掉旧的自动异常，人事已处理的不动', async () => {
      prisma.attendanceExceptionRule.findMany.mockResolvedValue([lateRule]);
      prisma.attendanceException.findMany.mockResolvedValue([
        {
          id: 78,
          employeeId: 1,
          workDate: new Date('2026-08-10'),
          type: 'late',
          status: 'pending',
          description: '[自动] 迟到 25 分钟（规则：迟到超10分钟）',
          deductMinutes: 30,
        },
        {
          id: 79,
          employeeId: 1,
          workDate: new Date('2026-08-10'),
          type: 'early',
          status: 'resolved',
          description: '[自动] 早退 15 分钟（规则：早退）',
          deductMinutes: 10,
        },
      ]);
      // 当天没有迟到（09:00 到岗、18:00 离岗）
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '08:55') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:00') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      expect(prisma.attendanceException.delete).toHaveBeenCalledTimes(1);
      expect(prisma.attendanceException.delete).toHaveBeenCalledWith({ where: { id: 78 } });
    });
  });

  describe('打卡次数与闰年日期边界', () => {
    it('单日 5 次打卡（>4）落日报标记 abnormal，punchCount 记录真实次数', async () => {
      build({ lateThreshold: 0, earlyThreshold: 0 });
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2026-08-10', { startTime: '09:00', endTime: '18:00', isNextDay: false }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '09:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '12:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '13:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2026-08-10', '18:05') },
      ]);

      await service.recalculate({ startDate: '2026-08-10', endDate: '2026-08-10', userId: 1 });

      const data = prisma.attendanceDaily.upsert.mock.calls[0][0].update;
      expect(data.punchCount).toBe(5);
      expect(data.status).toBe('abnormal');
    });

    it('闰年 2 月 29 日可正常重算并落日报', async () => {
      build({ lateThreshold: 0, earlyThreshold: 0 });
      prisma.schedule.findMany.mockResolvedValue([
        schedule('2024-02-29', { startTime: '09:00', endTime: '18:00', isNextDay: false }),
      ]);
      prisma.punchLog.findMany.mockResolvedValue([
        { employeeNo: 'EMP0001', punchTime: bj('2024-02-29', '09:00') },
        { employeeNo: 'EMP0001', punchTime: bj('2024-02-29', '18:00') },
      ]);

      await service.recalculate({ startDate: '2024-02-29', endDate: '2024-02-29', userId: 1 });

      expect(prisma.attendanceDaily.upsert).toHaveBeenCalledTimes(1);
      const args = prisma.attendanceDaily.upsert.mock.calls[0][0];
      expect(args.create.workDate.toISOString()).toBe('2024-02-29T00:00:00.000Z');
      expect(args.update.status).toBe('normal');
      expect(args.update.workMinutes).toBe(540);
    });
  });
});

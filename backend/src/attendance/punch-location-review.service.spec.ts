/** @jest-environment ./jest-utc-environment */
import { PunchLocationReviewService } from './punch-location-review.service';
import { ERROR_CODES } from '../common/error-codes';

function createMockPrisma() {
  const prisma: any = {
    punchLog: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    employee: { findUnique: jest.fn(), findMany: jest.fn() },
    attendanceDaily: { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() },
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  return prisma;
}

function createMockDataScope() {
  return { visibleScope: jest.fn() };
}

const BEIJING_DAY_START = '2026-09-27T16:00:00.000Z'; // 北京 2026-09-28 00:00
const BEIJING_NEXT_DAY_START = '2026-09-28T16:00:00.000Z'; // 北京 2026-09-29 00:00

// 北京 2026-09-28 09:05 的一次上班打卡（业务日 2026-09-28）
const PUNCH_TIME = new Date('2026-09-28T01:05:00.000Z');

function basePunch(overrides: Record<string, any> = {}) {
  return {
    id: 77,
    employeeNo: 'E001',
    deviceNo: 'api',
    punchTime: PUNCH_TIME,
    punchType: 'in',
    source: 'api',
    status: 'matched',
    locationStatus: 'outside',
    distanceMeters: 4300,
    locationNote: '外出拜访客户',
    locationReviewStatus: 'pending',
    ...overrides,
  };
}

describe('PunchLocationReviewService（批次四 · 定位异常审核）', () => {
  let service: PunchLocationReviewService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let dataScope: ReturnType<typeof createMockDataScope>;
  let dailyService: { recalculate: jest.Mock };
  let monthlyService: { checkDateRangeHasConfirmedMonthly: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = createMockPrisma();
    dataScope = createMockDataScope();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    dailyService = { recalculate: jest.fn().mockResolvedValue({ count: 1 }) };
    monthlyService = { checkDateRangeHasConfirmedMonthly: jest.fn().mockResolvedValue(undefined) };

    prisma.punchLog.findMany.mockResolvedValue([]);
    prisma.punchLog.count.mockResolvedValue(0);
    prisma.punchLog.findUnique.mockResolvedValue(basePunch());
    prisma.punchLog.update.mockResolvedValue(basePunch());
    prisma.employee.findUnique.mockResolvedValue({ id: 9 });
    prisma.employee.findMany.mockResolvedValue([]);

    service = new PunchLocationReviewService(
      prisma as any,
      dataScope as any,
      dailyService as any,
      monthlyService as any,
    );
  });

  describe('list', () => {
    it('默认只查待审记录，且限定三种异常结论', async () => {
      await service.list({ userId: 1, page: 1, pageSize: 20 });

      const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
      expect(where.locationStatus).toEqual({ in: ['suspicious', 'outside', 'unavailable'] });
      expect(where.locationReviewStatus).toBe('pending');
    });

    it('reviewStatus=all 时不限制审核状态（可回看已认可/已作废）', async () => {
      await service.list({ userId: 1, reviewStatus: 'all', page: 1, pageSize: 20 });

      const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
      expect(where.locationReviewStatus).toBeUndefined();
    });

    it('日期按北京时间整日换算（UTC 容器下不得错位）', async () => {
      await service.list({
        userId: 1,
        startDate: '2026-09-28',
        endDate: '2026-09-28',
        page: 1,
        pageSize: 20,
      });

      const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
      expect(where.punchTime.gte.toISOString()).toBe(BEIJING_DAY_START);
      expect(where.punchTime.lt.toISOString()).toBe(BEIJING_NEXT_DAY_START);
    });

    it('部门范围只返回范围内员工工号，空范围 fail-closed 返回空集', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [3] });
      prisma.employee.findMany.mockResolvedValue([]);

      await service.list({ userId: 1, page: 1, pageSize: 20 });

      const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
      expect(where.employeeNo).toEqual({ in: [] });
    });

    it('员工本人范围仅本人工号', async () => {
      dataScope.visibleScope.mockResolvedValue({ all: false, ids: [], selfEmployeeId: 42 });
      prisma.employee.findMany.mockResolvedValue([{ employeeNo: 'E042' }]);

      await service.list({ userId: 1, page: 1, pageSize: 20 });

      const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
      expect(where.employeeNo).toEqual({ in: ['E042'] });
    });
  });

  describe('approve', () => {
    it('认可只留痕：写审核人/时间/意见，作废以外的字段不动', async () => {
      await service.review(77, 'approve', 5, '已电话核实，确在公司楼下');

      const data = (prisma.punchLog.update.mock.calls[0][0] as any).data;
      expect(data.locationReviewStatus).toBe('approved');
      expect(data.locationReviewedBy).toBe(5);
      expect(data.locationReviewNote).toBe('已电话核实，确在公司楼下');
      expect(data.status).toBeUndefined();
      expect(dailyService.recalculate).not.toHaveBeenCalled();
      expect(prisma.attendanceDaily.update).not.toHaveBeenCalled();
    });
  });

  describe('void', () => {
    it('作废必须写审核意见', async () => {
      await expect(service.review(77, 'void', 5, '   ')).rejects.toMatchObject({
        response: { code: ERROR_CODES.PARAM_INVALID },
      });
      expect(prisma.punchLog.update).not.toHaveBeenCalled();
    });

    it('作废把打卡置 ignored、审核态置 voided，并回滚日报首卡后重算当日', async () => {
      prisma.attendanceDaily.findUnique.mockResolvedValue({
        id: 300,
        employeeId: 9,
        shiftId: 5,
        punchCount: 2,
        firstPunch: PUNCH_TIME,
        lastPunch: null,
      });

      await service.review(77, 'void', 5, '实为代打卡');

      const data = (prisma.punchLog.update.mock.calls[0][0] as any).data;
      expect(data.status).toBe('ignored');
      expect(data.locationReviewStatus).toBe('voided');

      const dailyData = (prisma.attendanceDaily.update.mock.calls[0][0] as any).data;
      expect(dailyData.firstPunch).toBeNull();
      expect(dailyData.punchCount).toBe(1);

      // 重算按「本人员 + 当日北京业务日」单日进行
      expect(dailyService.recalculate).toHaveBeenCalledWith({
        employeeId: 9,
        startDate: '2026-09-28',
        endDate: '2026-09-28',
        userId: 5,
      });
    });

    it('作废的时间与日报首卡不一致时不动日报（避免抹掉其它真实打卡）', async () => {
      prisma.attendanceDaily.findUnique.mockResolvedValue({
        id: 300,
        employeeId: 9,
        shiftId: 5,
        punchCount: 2,
        firstPunch: new Date('2026-09-28T00:30:00.000Z'),
        lastPunch: null,
      });

      await service.review(77, 'void', 5, '实为代打卡');

      expect(prisma.attendanceDaily.update).not.toHaveBeenCalled();
      // 仍然要重算：日报里的迟到/早退需要按剩余打卡刷新
      expect(dailyService.recalculate).toHaveBeenCalled();
    });

    it('月报已确认的月份禁止作废（先拦再改，避免打卡废了日报没重算）', async () => {
      monthlyService.checkDateRangeHasConfirmedMonthly.mockRejectedValue(new Error('已确认'));

      await expect(service.review(77, 'void', 5, '实为代打卡')).rejects.toThrow('已确认');
      expect(prisma.punchLog.update).not.toHaveBeenCalled();
      expect(dailyService.recalculate).not.toHaveBeenCalled();
    });

    it('员工档案已不存在时仍可作废留痕，但不做日报回滚', async () => {
      prisma.employee.findUnique.mockResolvedValue(null);

      await service.review(77, 'void', 5, '离职账号异常打卡');

      expect(prisma.punchLog.update).toHaveBeenCalled();
      expect(dailyService.recalculate).not.toHaveBeenCalled();
    });
  });

  describe('校验', () => {
    it('记录不存在 → 404', async () => {
      prisma.punchLog.findUnique.mockResolvedValue(null);

      await expect(service.review(404, 'approve', 5)).rejects.toMatchObject({
        response: { code: ERROR_CODES.PUNCH_LOCATION_RECORD_NOT_FOUND },
      });
    });

    it('位置正常的打卡不允许进审核', async () => {
      prisma.punchLog.findUnique.mockResolvedValue(basePunch({ locationStatus: 'normal' }));

      await expect(service.review(77, 'approve', 5)).rejects.toMatchObject({
        response: { code: ERROR_CODES.PUNCH_LOCATION_REVIEW_INVALID },
      });
    });

    it('已处理过的记录不允许重复审核', async () => {
      prisma.punchLog.findUnique.mockResolvedValue(basePunch({ locationReviewStatus: 'approved' }));

      await expect(service.review(77, 'void', 5, '重复')).rejects.toMatchObject({
        response: { code: ERROR_CODES.PUNCH_LOCATION_REVIEW_INVALID },
      });
    });
  });
});

/** @jest-environment ./jest-utc-environment */
import { LockAcquisitionError } from '../common/distributed-lock.service';
import { PunchLogsService } from './punch-logs.service';

function createMockPrisma() {
  return {
    punchLog: { findMany: jest.fn(), count: jest.fn(), createMany: jest.fn() },
    employee: { findMany: jest.fn() },
  };
}

function createMockDataScope() {
  return { visibleScope: jest.fn() };
}

function createMockDailyService() {
  return { recalculate: jest.fn() };
}

// punch_time 是真实时刻列（@db.DateTime），前端按【北京时间业务日】传 'YYYY-MM-DD'。
// 生产容器 TZ=UTC，若用服务器本地时区的 `new Date('YYYY-MM-DD 00:00:00')` 解析，
// 会把「北京当日 00:00~08:00」的打卡整体排除、并混入次日凌晨记录。
const BEIJING_DAY_START = '2026-09-27T16:00:00.000Z'; // 北京 2026-09-28 00:00
const BEIJING_NEXT_DAY_START = '2026-09-28T16:00:00.000Z'; // 北京 2026-09-29 00:00

describe('PunchLogsService.list 打卡记录业务日区间（UTC 容器）', () => {
  let service: PunchLogsService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let dataScope: ReturnType<typeof createMockDataScope>;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = createMockPrisma();
    dataScope = createMockDataScope();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    prisma.punchLog.findMany.mockResolvedValue([]);
    prisma.punchLog.count.mockResolvedValue(0);
    service = new PunchLogsService(prisma as any, dataScope as any, createMockDailyService() as any);
  });

  it('startDate/endDate 必须按北京时间整日换算，不得按服务器本地时区解析', async () => {
    await service.list(1, {
      startDate: '2026-09-28',
      endDate: '2026-09-28',
      page: 1,
      pageSize: 20,
    });

    const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
    expect(where.punchTime.gte.toISOString()).toBe(BEIJING_DAY_START);
    // 左闭右开：次日北京 00:00（lt），而非本地时区的 lte 23:59:59
    expect(where.punchTime.lt.toISOString()).toBe(BEIJING_NEXT_DAY_START);
    expect(where.punchTime.lte).toBeUndefined();
  });

  it('仅传 startDate 时按北京当日 00:00 起，无上界', async () => {
    await service.list(1, { startDate: '2026-09-28', page: 1, pageSize: 20 });

    const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
    expect(where.punchTime.gte.toISOString()).toBe(BEIJING_DAY_START);
    expect(where.punchTime.lt).toBeUndefined();
  });

  it('不传日期时不过滤 punchTime', async () => {
    await service.list(1, { page: 1, pageSize: 20 });

    const where = (prisma.punchLog.findMany.mock.calls[0][0] as any).where;
    expect(where.punchTime).toBeUndefined();
  });
});

// 打卡机未安装的过渡方案：导入 Excel/CSV 打卡记录 → 自动重算对应日期日报。
describe('PunchLogsService.importCsv 打卡导入与自动重算', () => {
  let service: PunchLogsService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let dataScope: ReturnType<typeof createMockDataScope>;
  let dailyService: ReturnType<typeof createMockDailyService>;

  const HEADER = '工号,打卡时间,设备号';

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = createMockPrisma();
    dataScope = createMockDataScope();
    dailyService = createMockDailyService();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    prisma.employee.findMany.mockResolvedValue([{ employeeNo: 'E001' }, { employeeNo: 'E002' }]);
    prisma.punchLog.createMany.mockResolvedValue({ count: 1 });
    dailyService.recalculate.mockResolvedValue({ count: 1 });
    service = new PunchLogsService(prisma as any, dataScope as any, dailyService as any);
  });

  it('打卡时间按北京时间解析落库（UTC 容器下不偏移 8 小时）', async () => {
    await service.importCsv(`${HEADER}\nE001,2026-09-28 09:00:00,IMPORT`, 1);

    const data = (prisma.punchLog.createMany.mock.calls[0][0] as any).data;
    // 北京 09:00 = UTC 01:00
    expect(data[0].punchTime.toISOString()).toBe('2026-09-28T01:00:00.000Z');
    expect(data[0].source).toBe('import');
  });

  it('重复打卡跳过而非整批回滚，返回新增/跳过条数', async () => {
    prisma.punchLog.createMany.mockResolvedValue({ count: 1 });

    const res = await service.importCsv(
      `${HEADER}\nE001,2026-09-28 09:00:00,IMPORT\nE001,2026-09-28 18:00:00,IMPORT`,
      7,
    );

    expect(prisma.punchLog.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(res).toEqual(
      expect.objectContaining({ count: 1, skipped: 1, startDate: '2026-09-28', endDate: '2026-09-28' }),
    );
  });

  it('导入成功后自动重算涉及的日期范围（最早~最晚北京业务日）', async () => {
    prisma.punchLog.createMany.mockResolvedValue({ count: 2 });

    const res = await service.importCsv(
      `${HEADER}\nE001,2026-09-28 09:00:00,IMPORT\nE002,2026-09-30 18:00:00,IMPORT`,
      7,
    );

    expect(dailyService.recalculate).toHaveBeenCalledWith({
      startDate: '2026-09-28',
      endDate: '2026-09-30',
      userId: 7,
    });
    expect(res.recalculated).toBe(true);
  });

  it('日报重算失败不影响打卡入库：返回 recalculated=false 供前端提示手动重算', async () => {
    prisma.punchLog.createMany.mockResolvedValue({ count: 1 });
    dailyService.recalculate.mockRejectedValue(new Error('recalc down'));

    const res = await service.importCsv(`${HEADER}\nE001,2026-09-28 09:00:00,IMPORT`, 7);

    expect(res.count).toBe(1);
    expect(res.recalculated).toBe(false);
  });

  it('设备号列可缺省（默认 IMPORT），过渡期只给工号+打卡时间也能导入', async () => {
    prisma.punchLog.createMany.mockResolvedValue({ count: 1 });

    await service.importCsv('工号,打卡时间\nE001,2026-09-28 09:00:00', 7);

    const data = (prisma.punchLog.createMany.mock.calls[0][0] as any).data;
    expect(data[0].deviceNo).toBe('IMPORT');
  });
});

// 管理员改卡：旧记录置 ignored、新记录设备=管理员修改、写审计表、触发日报重算
describe('PunchLogsService.adminModify 管理员改卡', () => {
  let service: PunchLogsService;
  let prisma: any;
  let dailyService: ReturnType<typeof createMockDailyService>;
  let dataScope: ReturnType<typeof createMockDataScope>;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      ...createMockPrisma(),
      punchLog: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn(),
        createMany: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      employee: { findUnique: jest.fn(), findMany: jest.fn() },
      user: { findUnique: jest.fn() },
      attendancePunchModification: {
        create: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
      },
      $transaction: jest.fn(async (arg: any) =>
        typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
      ),
    };
    dataScope = createMockDataScope();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    dailyService = createMockDailyService();
    service = new PunchLogsService(prisma as any, dataScope as any, dailyService as any);
  });

  it('旧记录全部 ignored，新记录设备为管理员修改且写审计表并触发日报重算', async () => {
    prisma.employee.findUnique
      .mockResolvedValueOnce({ id: 5, employeeNo: 'E005', name: '李四' })
      .mockResolvedValueOnce({ id: 9 });
    prisma.user.findUnique.mockResolvedValue({ realName: '王管理' });
    prisma.punchLog.findMany.mockResolvedValue([
      { id: 11, punchTime: new Date('2026-12-10T00:30:00.000Z') },
    ]);
    prisma.punchLog.updateMany.mockResolvedValue({ count: 1 });
    prisma.punchLog.create.mockResolvedValue({ id: 12 });
    prisma.attendancePunchModification.create.mockResolvedValue({ id: 1 });
    dailyService.recalculate.mockResolvedValue({ count: 1 });

    await service.adminModify(3, {
      employeeId: 5,
      workDate: '2026-12-10',
      punchType: 'in',
      newTime: '09:00',
      result: 'normal',
      reason: '核实后补录',
      note: '已核实',
    });

    expect(prisma.punchLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [11] } },
        data: { status: 'ignored', resultLabel: '打卡无效:此记录已被更新' },
      }),
    );
    expect(prisma.punchLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          employeeNo: 'E005',
          deviceNo: '管理员修改',
          source: 'manual',
          status: 'matched',
          punchType: 'in',
          resultLabel: '管理员王管理改为正常',
          locationNote: '已核实',
          fieldWorkType: null,
        }),
      }),
    );
    const created = prisma.punchLog.create.mock.calls[0][0].data;
    // 北京 2026-12-10 09:00 = UTC 01:00
    expect(created.punchTime.toISOString()).toBe('2026-12-10T01:00:00.000Z');

    expect(prisma.attendancePunchModification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          employeeId: 5,
          punchType: 'in',
          result: 'normal',
          reason: '核实后补录',
          note: '已核实',
          operatorId: 3,
          operatorName: '王管理',
          operatorEmployeeId: 9,
        }),
      }),
    );
    expect(dailyService.recalculate).toHaveBeenCalledWith({
      employeeId: 5,
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      userId: 3,
    });
  });

  it('result=outing/trip 写入对应 fieldWorkType 与结果文案', async () => {
    prisma.employee.findUnique
      .mockResolvedValueOnce({ id: 5, employeeNo: 'E005', name: '李四' })
      .mockResolvedValueOnce(null);
    prisma.user.findUnique.mockResolvedValue({ realName: '王管理' });
    prisma.punchLog.findMany.mockResolvedValue([]);
    prisma.punchLog.create.mockResolvedValue({ id: 12 });
    prisma.attendancePunchModification.create.mockResolvedValue({ id: 1 });
    dailyService.recalculate.mockResolvedValue({ count: 0 });

    await service.adminModify(3, {
      employeeId: 5,
      workDate: '2026-12-10',
      punchType: 'out',
      newTime: '18:00',
      result: 'trip',
      reason: '出差',
    });

    expect(prisma.punchLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          resultLabel: '管理员王管理改为出差',
          fieldWorkType: 'trip',
        }),
      }),
    );
  });

  it('主管只能修改负责部门员工的打卡，越权改卡返回 403 且不写数据', async () => {
    prisma.employee.findUnique.mockResolvedValueOnce({
      id: 5,
      employeeNo: 'E005',
      name: '李四',
      departmentId: 20,
    });
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [10], selfEmployeeId: null });

    await expect(
      service.adminModify(3, {
        employeeId: 5,
        workDate: '2026-12-10',
        punchType: 'in',
        newTime: '09:00',
        result: 'normal',
        reason: '越权测试',
      }),
    ).rejects.toMatchObject({ response: { code: 5003 } });

    expect(prisma.punchLog.updateMany).not.toHaveBeenCalled();
    expect(prisma.punchLog.create).not.toHaveBeenCalled();
    expect(prisma.attendancePunchModification.create).not.toHaveBeenCalled();
  });

  it('参数非法或员工不存在 → 400', async () => {
    await expect(
      service.adminModify(3, {
        employeeId: 5,
        workDate: '2026/12/10',
        punchType: 'in',
        newTime: '09:00',
        result: 'normal',
        reason: 'x',
      }),
    ).rejects.toMatchObject({ response: { code: 4000 } });

    prisma.employee.findUnique.mockResolvedValue(null);
    await expect(
      service.adminModify(3, {
        employeeId: 5,
        workDate: '2026-12-10',
        punchType: 'in',
        newTime: '09:00',
        result: 'normal',
        reason: 'x',
      }),
    ).rejects.toMatchObject({ response: { code: 1002 } });
  });

  it('并发修改同一员工同一天：第二个人抢锁失败返回 409，不写任何改卡数据', async () => {
    const lockService: any = {
      withLock: jest.fn().mockRejectedValue(new LockAcquisitionError('punch:admin-modify:5:2026-12-10')),
    };
    const lockedService = new PunchLogsService(prisma as any, dataScope as any, dailyService as any, lockService);

    await expect(
      lockedService.adminModify(3, {
        employeeId: 5,
        workDate: '2026-12-10',
        punchType: 'in',
        newTime: '09:00',
        result: 'normal',
        reason: '并发修改',
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 5011 } });

    expect(lockService.withLock).toHaveBeenCalledWith(
      'punch:admin-modify:5:2026-12-10',
      30_000,
      expect.any(Function),
    );
    expect(prisma.punchLog.updateMany).not.toHaveBeenCalled();
    expect(prisma.punchLog.create).not.toHaveBeenCalled();
    expect(prisma.attendancePunchModification.create).not.toHaveBeenCalled();
    expect(dailyService.recalculate).not.toHaveBeenCalled();
  });

  it('改卡在事务中执行，且同一时间重复改卡复用已有管理员修改记录避免唯一键冲突', async () => {
    const lockService: any = { withLock: jest.fn((_k: string, _t: number, fn: any) => fn()) };
    const lockedService = new PunchLogsService(prisma as any, dataScope as any, dailyService as any, lockService);
    prisma.employee.findUnique
      .mockResolvedValueOnce({ id: 5, employeeNo: 'E005', name: '李四' })
      .mockResolvedValueOnce({ id: 9 });
    prisma.user.findUnique.mockResolvedValue({ realName: '王管理' });
    prisma.punchLog.findMany.mockResolvedValue([
      { id: 11, punchTime: new Date('2026-12-10T00:30:00.000Z'), status: 'ignored' },
      { id: 12, punchTime: new Date('2026-12-10T01:00:00.000Z'), status: 'matched' },
    ]);
    prisma.punchLog.findFirst.mockResolvedValue({ id: 99 });
    prisma.punchLog.updateMany.mockResolvedValue({ count: 2 });
    prisma.punchLog.update.mockResolvedValue({ id: 99 });
    prisma.attendancePunchModification.create.mockResolvedValue({ id: 2 });
    dailyService.recalculate.mockResolvedValue({ count: 1 });

    await lockedService.adminModify(3, {
      employeeId: 5,
      workDate: '2026-12-10',
      punchType: 'in',
      newTime: '09:00',
      result: 'normal',
      reason: '再次改卡',
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // 复用已有管理员修改记录（id=99），不再 create 撞唯一键
    expect(prisma.punchLog.create).not.toHaveBeenCalled();
    expect(prisma.punchLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 99 },
        data: expect.objectContaining({ status: 'matched', resultLabel: '管理员王管理改为正常', source: 'manual' }),
      }),
    );
    // 审计的 originalPunchTime 取改卡前仍有效的 matched 记录（id=12），不是最早那条已失效记录
    expect(prisma.attendancePunchModification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          originalPunchTime: new Date('2026-12-10T01:00:00.000Z'),
        }),
      }),
    );
  });

  it('listModifications 返回扁平字段并附带员工姓名/工号', async () => {
    prisma.attendancePunchModification.findMany.mockResolvedValue([
      {
        id: 1,
        employeeId: 5,
        workDate: new Date('2026-12-10T00:00:00.000Z'),
        punchType: 'in',
        originalPunchTime: new Date('2026-12-10T00:30:00.000Z'),
        newPunchTime: new Date('2026-12-10T01:00:00.000Z'),
        result: 'normal',
        reason: '补录',
        note: null,
        operatorName: '王管理',
        createdAt: new Date('2026-12-10T02:00:00.000Z'),
      },
    ]);
    prisma.attendancePunchModification.count.mockResolvedValue(1);
    prisma.employee.findMany.mockResolvedValue([{ id: 5, name: '李四', employeeNo: 'E005' }]);

    const data = await service.listModifications(3, { page: 1, pageSize: 10 });

    expect(data.total).toBe(1);
    expect(data.list[0]).toMatchObject({
      employeeId: 5,
      employeeName: '李四',
      employeeNo: 'E005',
      punchType: 'in',
      result: 'normal',
      operatorName: '王管理',
    });
  });
});

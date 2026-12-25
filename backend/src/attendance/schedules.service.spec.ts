import { SchedulesService } from './schedules.service';
import { AttendanceDailyService } from './attendance-daily.service';
import { DataScopeService } from '../common/data-scope.service';
import { messageOf } from '../common/error-messages';
import { ERROR_CODES } from '../common/error-codes';

/** 排班变更后的日报重算依赖 AttendanceDailyService，测试里只关心「有没有被调、怎么调」 */
function createMockDaily(): AttendanceDailyService {
  return { recalculate: jest.fn().mockResolvedValue({ count: 1 }) } as unknown as AttendanceDailyService;
}

function createMockPrisma() {
  const prisma: any = {
    user: {
      findUnique: jest.fn(),
    },
    schedule: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      upsert: jest.fn(),
      createMany: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    employee: {
      findMany: jest.fn(),
    },
    // 跨天重叠校验会按 shiftId 批量载入班次时间窗口
    shift: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  // 事务内操作直接落到同一个 mock 上，便于断言「一共查了几次」
  prisma.$transaction = jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(prisma));
  return prisma;
}

describe('SchedulesService.mySchedule', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    prisma = createMockPrisma();
    const dataScope = {} as DataScopeService;
    service = new SchedulesService(prisma, dataScope, createMockDaily());
  });

  afterEach(() => jest.clearAllMocks());

  it('用户未绑定员工时返回空列表，不查询 schedule', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 10, employees: [] });

    const result = await service.mySchedule(10, {
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      page: 1,
      pageSize: 200,
    });

    expect(result.list).toEqual([]);
    expect(result.total).toBe(0);
    expect(prisma.schedule.findMany).not.toHaveBeenCalled();
  });

  it('只查询当前登录用户本人绑定员工的排班（含班次），并按日期范围过滤', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 10, employees: [{ id: 7 }] });
    const rows = [{ id: 1, employeeId: 7, workDate: new Date('2026-08-05'), shift: { id: 3, name: '早班' } }];
    prisma.schedule.findMany.mockResolvedValue(rows);
    prisma.schedule.count.mockResolvedValue(1);

    const result = await service.mySchedule(10, {
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      page: 1,
      pageSize: 200,
    });

    const whereArg = prisma.schedule.findMany.mock.calls[0][0].where;
    expect(whereArg.employeeId).toBe(7);
    expect(whereArg.workDate.gte).toEqual(new Date('2026-08-01'));
    expect(whereArg.workDate.lte).toEqual(new Date('2026-08-31'));
    // 该查询携带班次信息
    expect(prisma.schedule.findMany.mock.calls[0][0].include).toEqual({ shift: true });
    expect(result.list).toBe(rows);
    expect(result.total).toBe(1);
  });

  it('未提供日期范围时不构造 workDate 过滤条件', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 10, employees: [{ id: 7 }] });
    prisma.schedule.findMany.mockResolvedValue([]);
    prisma.schedule.count.mockResolvedValue(0);

    await service.mySchedule(10, { page: 1, pageSize: 200 });

    const whereArg = prisma.schedule.findMany.mock.calls[0][0].where;
    expect(whereArg.employeeId).toBe(7);
    expect(whereArg.workDate).toBeUndefined();
  });
});

describe('SchedulesService.matrix（部门×月份矩阵）', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  const dataScope = {
    visibleScope: jest.fn(),
    // 子部门展开：不 mock 的话 matrix 会调 undefined（部门树口径，见 ADR-0037）
    descendantsOf: jest.fn(),
  } as unknown as { visibleScope: jest.Mock; descendantsOf: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new SchedulesService(prisma, dataScope as unknown as DataScopeService, createMockDaily());
    dataScope.visibleScope.mockReset();
    dataScope.descendantsOf.mockReset();
    // 默认无子部门：只有自己
    dataScope.descendantsOf.mockImplementation(async (ids: number[]) => ids);
  });

  afterEach(() => jest.clearAllMocks());

  const employees = [
    { id: 1, employeeNo: 'E001', name: '张三', departmentId: 2 },
    { id: 2, employeeNo: 'E002', name: '李四', departmentId: 2 },
  ];

  it('管理员可查看指定部门活跃员工的排班矩阵', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    prisma.employee.findMany.mockResolvedValue(employees);
    const rows = [
      { id: 11, employeeId: 1, workDate: new Date('2026-08-05'), shift: { id: 3, name: '早班' } },
    ];
    prisma.schedule.findMany.mockResolvedValue(rows);

    const result = await service.matrix(9, { departmentId: 2, startDate: '2026-08-01', endDate: '2026-08-31' });

    // 员工按部门过滤且仅在职（在职 = 正式 + 试用期，否则试用期员工排不了班也就无法打卡）
    // 部门条件恒为集合：无子部门时就是 [2] 自己
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          departmentId: { in: [2] },
          status: { in: ['active', 'probation'] },
        }),
      }),
    );
    // 排班按员工集合 + 日期范围过滤，携带班次
    const scheduleWhere = prisma.schedule.findMany.mock.calls[0][0].where;
    expect(scheduleWhere.employeeId).toEqual({ in: [1, 2] });
    expect(scheduleWhere.workDate.gte).toEqual(new Date('2026-08-01'));
    expect(scheduleWhere.workDate.lte).toEqual(new Date('2026-08-31'));
    expect(prisma.schedule.findMany.mock.calls[0][0].include).toEqual({ shift: true });
    expect(result.employees).toEqual(employees);
    expect(result.schedules).toEqual(rows);
  });

  it('非管理员仅可查看其负责部门（非所属部门被拒绝）', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [3] });
    // 无权部门应抛 Forbidden，不应查询员工
    await expect(
      service.matrix(9, { departmentId: 2, startDate: '2026-08-01', endDate: '2026-08-31' }),
    ).rejects.toThrow('无权查看该部门排班');
    expect(prisma.employee.findMany).not.toHaveBeenCalled();
  });

  it('选父部门时含全部子部门（与工作台/月报同口径）', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    dataScope.descendantsOf.mockResolvedValue([2, 21, 22]);
    prisma.employee.findMany.mockResolvedValue(employees);
    prisma.schedule.findMany.mockResolvedValue([]);

    await service.matrix(9, { departmentId: 2, startDate: '2026-08-01', endDate: '2026-08-31' });

    expect(dataScope.descendantsOf).toHaveBeenCalledWith([2]);
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ departmentId: { in: [2, 21, 22] } }) }),
    );
  });

  it('受限用户选部门：子部门要与可见范围取交集（不可见的子部门不排进来）', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [2, 22] });
    dataScope.descendantsOf.mockResolvedValue([2, 21, 22]);
    prisma.employee.findMany.mockResolvedValue(employees);
    prisma.schedule.findMany.mockResolvedValue([]);

    await service.matrix(9, { departmentId: 2, startDate: '2026-08-01', endDate: '2026-08-31' });

    // 21 不在可见范围内，必须被剔除
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ departmentId: { in: [2, 22] } }) }),
    );
  });

  it('所选部门及其子部门全在可见范围外：拒绝，不退化成全公司', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [3] });
    dataScope.descendantsOf.mockResolvedValue([2, 21]);

    await expect(
      service.matrix(9, { departmentId: 2, startDate: '2026-08-01', endDate: '2026-08-31' }),
    ).rejects.toThrow('无权查看该部门排班');
    expect(prisma.employee.findMany).not.toHaveBeenCalled();
  });

  it('部门无员工时不查询排班', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [] });
    prisma.employee.findMany.mockResolvedValue([]);

    const result = await service.matrix(9, { departmentId: 5, startDate: '2026-08-01', endDate: '2026-08-31' });

    expect(prisma.schedule.findMany).not.toHaveBeenCalled();
    expect(result.employees).toEqual([]);
    expect(result.schedules).toEqual([]);
  });
});

// 捕获异常 payload：全局过滤器会用 ERROR_MESSAGES[code] 覆盖抛出 message
async function catchPayload(fn: () => Promise<unknown>): Promise<any> {
  try {
    await fn();
  } catch (e: any) {
    return e.getResponse?.() ?? e.response ?? e;
  }
  throw new Error('预期抛出异常，但未抛出');
}

describe('SchedulesService - 错误码语义（排班不存在不得复用 2002 排班重复）', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  const dataScope = { visibleScope: jest.fn() } as unknown as { visibleScope: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new SchedulesService(prisma, dataScope as unknown as DataScopeService, createMockDaily());
    dataScope.visibleScope.mockReset();
  });

  afterEach(() => jest.clearAllMocks());

  it('编辑时排班不存在：中央文案为「排班不存在」', async () => {
    prisma.schedule.findUnique.mockResolvedValue(null);

    const payload = await catchPayload(() => service.update(999, { shiftId: 1 }, 9));

    expect(payload.code).not.toBe(2002);
    expect(messageOf(payload.code)).toBe('排班不存在');
  });

  it('删除时排班不存在：中央文案为「排班不存在」', async () => {
    prisma.schedule.findUnique.mockResolvedValue(null);

    const payload = await catchPayload(() => service.remove(999, 9));

    expect(payload.code).not.toBe(2002);
    expect(messageOf(payload.code)).toBe('排班不存在');
  });

  it('引用的员工/班次不存在：不得复用 1002（中央文案会覆盖成「员工不存在」，班次不存在时提示误导）', async () => {
    prisma.schedule.findUnique.mockResolvedValue({
      id: 1,
      employeeId: 5,
      shiftId: 1,
      workDate: new Date('2026-08-01'),
    });
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [], selfEmployeeId: null });
    prisma.schedule.update.mockRejectedValue({ code: 'P2003' });

    const payload = await catchPayload(() => service.update(1, { shiftId: 999 }, 9));

    expect(payload.code).not.toBe(1002);
    expect(payload.code).toBe(2019);
    expect(messageOf(payload.code)).toBe('员工或班次不存在');
  });
});

describe('SchedulesService — 批量操作不得产生 N+1 查询', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  const dataScope = { visibleScope: jest.fn() } as unknown as { visibleScope: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new SchedulesService(prisma, dataScope as unknown as DataScopeService, createMockDaily());
    dataScope.visibleScope.mockReset();
  });

  afterEach(() => jest.clearAllMocks());

  it('批量排班对 N 条只做一次员工范围查询，不再逐条查库', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [2], selfEmployeeId: null });
    prisma.employee.findMany.mockResolvedValue([
      { id: 1, departmentId: 2 },
      { id: 2, departmentId: 2 },
    ]);
    prisma.schedule.upsert.mockResolvedValue({});

    await service.batch(
      [
        { employeeId: 1, shiftId: 3, workDate: '2026-08-01' },
        { employeeId: 2, shiftId: 3, workDate: '2026-08-01' },
      ],
      9,
    );

    expect(dataScope.visibleScope).toHaveBeenCalledTimes(1);
    expect(prisma.employee.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.employee.findMany.mock.calls[0][0].where).toEqual({ id: { in: [1, 2] } });
  });

  it('批量排班里有不在负责部门的员工时整体拒绝，且不写任何排班', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [2], selfEmployeeId: null });
    prisma.employee.findMany.mockResolvedValue([
      { id: 1, departmentId: 2 },
      { id: 2, departmentId: 5 },
    ]);

    const payload = await catchPayload(() =>
      service.batch(
        [
          { employeeId: 1, shiftId: 3, workDate: '2026-08-01' },
          { employeeId: 2, shiftId: 3, workDate: '2026-08-01' },
        ],
        9,
      ),
    );

    expect(payload.code).toBe(5003);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('批量清除：一次查存在性 + 一次 deleteMany，不逐条 delete', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [], selfEmployeeId: null });
    prisma.schedule.findMany.mockResolvedValue([
      { id: 11, employeeId: 1, workDate: new Date('2026-08-01') },
      { id: 12, employeeId: 2, workDate: new Date('2026-08-01') },
    ]);
    prisma.schedule.deleteMany.mockResolvedValue({ count: 2 });

    const result = await service.batchRemove([11, 12], 9);

    // recalcSkipped 是与实体并列的元数据（0 = 全部重算成功），不是排班字段
    expect(result).toEqual({ count: 2, recalcSkipped: 0 });
    expect(prisma.schedule.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.findMany.mock.calls[0][0].where).toEqual({ id: { in: [11, 12] } });
    expect(prisma.schedule.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.delete).not.toHaveBeenCalled();
  });

  it('批量清除里有不存在的排班时整体报「排班不存在」，不删除任何记录', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [], selfEmployeeId: null });
    prisma.schedule.findMany.mockResolvedValue([{ id: 11, employeeId: 1 }]);

    const payload = await catchPayload(() => service.batchRemove([11, 99], 9));

    expect(payload.code).toBe(ERROR_CODES.SCHEDULE_NOT_FOUND);
    expect(messageOf(payload.code)).toBe('排班不存在');
    expect(prisma.schedule.deleteMany).not.toHaveBeenCalled();
  });

  it('批量清除越权员工排班时整体拒绝，且不删除', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [2], selfEmployeeId: null });
    prisma.schedule.findMany.mockResolvedValue([{ id: 11, employeeId: 1 }]);
    prisma.employee.findMany.mockResolvedValue([{ id: 1, departmentId: 5 }]);

    const payload = await catchPayload(() => service.batchRemove([11], 9));

    expect(payload.code).toBe(5003);
    expect(prisma.schedule.deleteMany).not.toHaveBeenCalled();
  });
});
describe('SchedulesService — 排班变更后重算受影响日报', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let daily: ReturnType<typeof createMockDaily>;
  const dataScope = { visibleScope: jest.fn() } as unknown as { visibleScope: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    daily = createMockDaily();
    service = new SchedulesService(prisma, dataScope as unknown as DataScopeService, daily);
    dataScope.visibleScope.mockReset();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [], selfEmployeeId: null });
  });

  afterEach(() => jest.clearAllMocks());

  it('创建过去的排班后，重算该员工该日的日报', async () => {
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });

    await service.create({ employeeId: 7, shiftId: 3, workDate: '2026-08-01' }, 9);

    expect(daily.recalculate).toHaveBeenCalledWith(
      expect.objectContaining({ employeeIds: [7], startDate: '2026-08-01', endDate: '2026-08-01' }),
    );
  });

  it('今天与未来的排班不触发重算（当天口径由打卡路径决定，次日定时重算兜底）', async () => {
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });

    await service.create({ employeeId: 7, shiftId: 3, workDate: '2099-01-01' }, 9);

    expect(daily.recalculate).not.toHaveBeenCalled();
  });

  it('编辑挪动日期时，新旧日期合并为一次区间重算', async () => {
    prisma.schedule.findUnique.mockResolvedValue({
      id: 1,
      employeeId: 7,
      workDate: new Date('2026-08-01'),
    });
    prisma.schedule.update.mockResolvedValue({ id: 1, workDate: new Date('2026-08-02') });

    await service.update(1, { workDate: '2026-08-02' }, 9);

    expect(daily.recalculate).toHaveBeenCalledTimes(1);
    expect(daily.recalculate).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeIds: [7],
        startDate: '2026-08-01',
        endDate: '2026-08-02',
      }),
    );
  });

  it('删除排班后，所在日期重算', async () => {
    prisma.schedule.findUnique.mockResolvedValue({
      id: 1,
      employeeId: 7,
      workDate: new Date('2026-08-01'),
    });
    prisma.schedule.delete.mockResolvedValue({});

    await service.remove(1, 9);

    expect(daily.recalculate).toHaveBeenCalledWith(
      expect.objectContaining({ employeeIds: [7], startDate: '2026-08-01', endDate: '2026-08-01' }),
    );
  });

  it('重算失败（如该月月报已确认）不影响排班写入本身', async () => {
    (daily.recalculate as jest.Mock).mockRejectedValue(new Error('该月已确认，不允许重算'));
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });

    const saved = await service.create({ employeeId: 7, shiftId: 3, workDate: '2026-08-01' }, 9);

    // 排班必须写成功；但要**如实回传**「有几天没重算」，前端据此提示用户，
    // 否则用户会以为改了排班月报自然会跟着变（月报已确认时不会）
    expect(saved).toEqual({ id: 1, recalcSkipped: 1 });
    expect(daily.recalculate).toHaveBeenCalledTimes(1);
  });

  it('重算全部成功时 recalcSkipped = 0（前端不弹无意义提示）', async () => {
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });
    (daily.recalculate as jest.Mock).mockResolvedValue({});

    const saved = await service.create({ employeeId: 7, shiftId: 3, workDate: '2026-08-01' }, 9);

    expect(saved).toEqual({ id: 1, recalcSkipped: 0 });
  });

  it('批量排班后按 (员工, 日期) 去重重算，不重复调用', async () => {
    prisma.employee.findMany.mockResolvedValue([{ id: 7, departmentId: 2 }]);
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });

    await service.batch(
      [
        { employeeId: 7, shiftId: 3, workDate: '2026-08-01' },
        { employeeId: 7, shiftId: 4, workDate: '2026-08-01' },
      ],
      9,
    );

    expect(daily.recalculate).toHaveBeenCalledTimes(1);
  });

  it('批量排班按「员工 + 月份」合并日期区间重算，避免逐日调用', async () => {
    prisma.employee.findMany.mockResolvedValue([
      { id: 7, departmentId: 2 },
      { id: 8, departmentId: 2 },
    ]);
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });

    await service.batch(
      [
        { employeeId: 7, shiftId: 3, workDate: '2026-08-01' },
        { employeeId: 7, shiftId: 3, workDate: '2026-08-02' },
        { employeeId: 7, shiftId: 3, workDate: '2026-08-03' },
        { employeeId: 8, shiftId: 3, workDate: '2026-08-01' },
        { employeeId: 8, shiftId: 3, workDate: '2026-08-03' },
      ],
      9,
    );

    expect(daily.recalculate).toHaveBeenCalledTimes(1);
    expect(daily.recalculate).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeIds: [7, 8],
        startDate: '2026-08-01',
        endDate: '2026-08-03',
      }),
    );
  });
});

/**
 * 跨天班次重叠（夜班压到第二天早班）。
 *
 * 唯一键 (employeeId, workDate) 只能防「同一天排两次」，早班与前一天夜班是两条不同的
 * 合法记录，但时间上重叠：员工 05:00 同时处在「周一的下班前时段」与「周二的上班时段」，
 * 打卡归位/加班拆分/日报首末卡会互相打架，页面上却看不出异常。
 */
describe('SchedulesService — 跨天班次重叠校验', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  const dataScope = { visibleScope: jest.fn() } as unknown as { visibleScope: jest.Mock };

  const nightShift = {
    id: 10,
    name: '夜班',
    startTime: '22:00',
    endTime: '06:00',
    isNextDay: true,
    isRest: false,
  };
  const earlyShift = {
    id: 11,
    name: '早班',
    startTime: '05:00',
    endTime: '13:00',
    isNextDay: false,
    isRest: false,
  };
  const morningShift = {
    id: 12,
    name: '早班',
    startTime: '06:00',
    endTime: '14:00',
    isNextDay: false,
    isRest: false,
  };

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new SchedulesService(prisma, dataScope as unknown as DataScopeService, createMockDaily());
    dataScope.visibleScope.mockReset();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [], selfEmployeeId: null });
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });
  });

  afterEach(() => jest.clearAllMocks());

  it('前一天夜班 06:00 下班、当天 05:00 上班：拒绝且不写库', async () => {
    prisma.shift.findMany.mockResolvedValue([nightShift, earlyShift]);
    prisma.schedule.findMany.mockResolvedValue([
      { id: 1, employeeId: 7, workDate: new Date('2026-08-31'), shiftId: 10, shift: nightShift },
    ]);

    const payload = await catchPayload(() =>
      service.create({ employeeId: 7, shiftId: 11, workDate: '2026-09-01' }, 9),
    );

    expect(payload.code).toBe(ERROR_CODES.SCHEDULE_TIME_OVERLAP);
    expect(messageOf(payload.code)).toContain('重叠');
    expect(prisma.schedule.upsert).not.toHaveBeenCalled();
    // 只查前一天，不扫整月排班
    const where = prisma.schedule.findMany.mock.calls[0][0].where;
    expect(where.workDate.in).toEqual([new Date('2026-08-31')]);
    expect(where.employeeId).toEqual({ in: [7] });
  });

  it('首尾相接（前一天 06:00 下班、当天 06:00 上班）不算重叠，正常写入', async () => {
    prisma.shift.findMany.mockResolvedValue([nightShift, morningShift]);
    prisma.schedule.findMany.mockResolvedValue([
      { id: 1, employeeId: 7, workDate: new Date('2026-08-31'), shiftId: 10, shift: nightShift },
    ]);

    await service.create({ employeeId: 7, shiftId: 12, workDate: '2026-09-01' }, 9);

    expect(prisma.schedule.upsert).toHaveBeenCalledTimes(1);
  });

  it('前一天不是跨天班次时不拦截（当天可以很早上班）', async () => {
    prisma.shift.findMany.mockResolvedValue([
      { id: 13, name: '白班', startTime: '09:00', endTime: '18:00', isNextDay: false, isRest: false },
      earlyShift,
    ]);
    prisma.schedule.findMany.mockResolvedValue([
      {
        id: 1,
        employeeId: 7,
        workDate: new Date('2026-08-31'),
        shiftId: 13,
        shift: { id: 13, name: '白班', startTime: '09:00', endTime: '18:00', isNextDay: false, isRest: false },
      },
    ]);

    await service.create({ employeeId: 7, shiftId: 11, workDate: '2026-09-01' }, 9);

    expect(prisma.schedule.upsert).toHaveBeenCalledTimes(1);
  });

  it('批量排班时批内相邻两天的跨天冲突同样阻断（一次排一整周）', async () => {
    prisma.employee.findMany.mockResolvedValue([{ id: 7, departmentId: 2 }]);
    prisma.shift.findMany.mockResolvedValue([nightShift, earlyShift]);
    prisma.schedule.findMany.mockResolvedValue([]);

    const payload = await catchPayload(() =>
      service.batch(
        [
          { employeeId: 7, shiftId: 10, workDate: '2026-09-01' },
          { employeeId: 7, shiftId: 11, workDate: '2026-09-02' },
        ],
        9,
      ),
    );

    expect(payload.code).toBe(ERROR_CODES.SCHEDULE_TIME_OVERLAP);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.schedule.createMany).not.toHaveBeenCalled();
    expect(prisma.schedule.upsert).not.toHaveBeenCalled();
  });

  it('批量排班的校验查询次数不随条数放大（班次 1 次 + 前一天排班 1 次 + 批量写入查重 1 次）', async () => {
    prisma.employee.findMany.mockResolvedValue([{ id: 7, departmentId: 2 }]);
    prisma.shift.findMany.mockResolvedValue([nightShift]);
    prisma.schedule.findMany.mockResolvedValue([]);
    const items = Array.from({ length: 30 }, (_, i) => ({
      employeeId: 7,
      shiftId: 10,
      workDate: `2026-09-${String(i + 1).padStart(2, '0')}`,
    }));

    await service.batch(items, 9);

    expect(prisma.shift.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.findMany).toHaveBeenCalledTimes(2);
    // 30 条一次性 createMany，而不是 30 次 upsert
    expect(prisma.schedule.upsert).not.toHaveBeenCalled();
    expect(prisma.schedule.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.createMany.mock.calls[0][0].data).toHaveLength(30);
  });
});

describe('SchedulesService — 批量排班护栏（条数 / 日期跨度）', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  const dataScope = { visibleScope: jest.fn() } as unknown as { visibleScope: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new SchedulesService(prisma, dataScope as unknown as DataScopeService, createMockDaily());
    dataScope.visibleScope.mockReset();
    dataScope.visibleScope.mockResolvedValue({ all: true, ids: [], selfEmployeeId: null });
  });

  afterEach(() => jest.clearAllMocks());

  it('条数超过 500 时拒绝，且不查库不写库', async () => {
    const items = Array.from({ length: 501 }, (_, i) => ({
      employeeId: 7,
      shiftId: 3,
      workDate: `2026-09-${String((i % 28) + 1).padStart(2, '0')}`,
    }));

    const payload = await catchPayload(() => service.batch(items, 9));

    expect(payload.code).toBe(ERROR_CODES.SCHEDULE_BATCH_LIMIT_EXCEEDED);
    expect(dataScope.visibleScope).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('日期跨度超过 366 天时拒绝（防止误传超长区间把事务拖死）', async () => {
    const payload = await catchPayload(() =>
      service.batch(
        [
          { employeeId: 7, shiftId: 3, workDate: '2026-01-01' },
          { employeeId: 7, shiftId: 3, workDate: '2027-06-01' },
        ],
        9,
      ),
    );

    expect(payload.code).toBe(ERROR_CODES.SCHEDULE_BATCH_LIMIT_EXCEEDED);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('批内同 (员工, 日期) 重复条目合并为一条 createMany，不重复写入', async () => {
    prisma.employee.findMany.mockResolvedValue([{ id: 7, departmentId: 2 }]);
    prisma.shift.findMany.mockResolvedValue([]);
    prisma.schedule.findMany.mockResolvedValue([]);

    const result = await service.batch(
      [
        { employeeId: 7, shiftId: 3, workDate: '2026-09-01' },
        { employeeId: 7, shiftId: 4, workDate: '2026-09-01' },
      ],
      9,
    );

    expect(result.count).toBe(1);
    expect(prisma.schedule.upsert).not.toHaveBeenCalled();
    expect(prisma.schedule.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.createMany.mock.calls[0][0].data).toEqual([
      { employeeId: 7, shiftId: 4, workDate: new Date('2026-09-01') },
    ]);
  });

  it('已存在的排班按班次分组 updateMany，不再逐条更新', async () => {
    prisma.employee.findMany.mockResolvedValue([{ id: 7, departmentId: 2 }]);
    prisma.shift.findMany.mockResolvedValue([]);
    prisma.schedule.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 1, employeeId: 7, workDate: new Date('2026-09-01'), shiftId: 3 },
      { id: 2, employeeId: 7, workDate: new Date('2026-09-02'), shiftId: 3 },
      { id: 3, employeeId: 7, workDate: new Date('2026-09-03'), shiftId: 4 },
    ]);

    await service.batch(
      [
        { employeeId: 7, shiftId: 4, workDate: '2026-09-01' },
        { employeeId: 7, shiftId: 4, workDate: '2026-09-02' },
        { employeeId: 7, shiftId: 4, workDate: '2026-09-03' },
      ],
      9,
    );

    expect(prisma.schedule.createMany).not.toHaveBeenCalled();
    expect(prisma.schedule.upsert).not.toHaveBeenCalled();
    // 前两条同班次合并为一次 updateMany，第三条已是目标班次无需更新
    expect(prisma.schedule.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 2] } },
      data: { shiftId: 4 },
    });
  });
});

// 按考勤组批量排班（ADR-0030）：公司真实报表里一个部门拆 6 个考勤组（林内销售部/雀巢/POP…），
// 逐人点选排班在这个量级上不可操作，钉钉同样是「选组 + 选区间 + 选班次」。
describe('SchedulesService — 按考勤组批量排班', () => {
  let service: SchedulesService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let dataScope: { visibleScope: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrisma();
    (prisma as any).attendanceGroup = { findUnique: jest.fn() };
    prisma.schedule.upsert.mockResolvedValue({ id: 1 });
    dataScope = { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) };
    service = new SchedulesService(prisma, dataScope as any, createMockDaily());
  });

  afterEach(() => jest.clearAllMocks());

  function group(overrides: Record<string, unknown> = {}) {
    return {
      id: 5,
      status: 'active',
      shift: { id: 3 },
      employees: [
        { id: 7, status: 'active' },
        { id: 8, status: 'active' },
      ],
      ...overrides,
    };
  }

  it('用考勤组默认班次，按周一至周五给整组排班', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group());

    // 2026-09-01 是周二；09-05/06 为周末应被跳过
    const result = await service.batchByGroup(
      { groupId: 5, startDate: '2026-09-01', endDate: '2026-09-04' },
      9,
    );

    // 4 个工作日 × 2 人 = 8 条
    expect(result.count).toBe(8);
    expect(prisma.schedule.upsert).not.toHaveBeenCalled();
    expect(prisma.schedule.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.createMany.mock.calls[0][0].data).toHaveLength(8);
    expect(prisma.schedule.createMany.mock.calls[0][0].data[0].shiftId).toBe(3);
  });

  it('请求显式指定班次时优先于考勤组默认班次', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group());

    await service.batchByGroup(
      { groupId: 5, shiftId: 9, startDate: '2026-09-01', endDate: '2026-09-01' },
      9,
    );

    expect(prisma.schedule.createMany.mock.calls[0][0].data[0].shiftId).toBe(9);
  });

  it('组未配默认班次且请求未指定 → 拒绝而不是静默排成空', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group({ shift: null }));

    const payload = await catchPayload(() =>
      service.batchByGroup({ groupId: 5, startDate: '2026-09-01', endDate: '2026-09-01' }, 9),
    );

    expect(payload.code).toBe(ERROR_CODES.PARAM_INVALID);
    expect(prisma.schedule.createMany).not.toHaveBeenCalled();
  });

  it('离职成员不参与排班', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(
      group({
        employees: [
          { id: 7, status: 'active' },
          { id: 8, status: 'resigned' },
        ],
      }),
    );

    const result = await service.batchByGroup(
      { groupId: 5, startDate: '2026-09-01', endDate: '2026-09-01' },
      9,
    );

    expect(result.employees).toBe(1);
    expect(result.count).toBe(1);
  });

  it('停用的考勤组不允许排班', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group({ status: 'disabled' }));

    const payload = await catchPayload(() =>
      service.batchByGroup({ groupId: 5, startDate: '2026-09-01', endDate: '2026-09-01' }, 9),
    );

    expect(payload.code).toBe(ERROR_CODES.PARAM_INVALID);
  });

  it('weekdays 可自定义（例如只排周二与周四）', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group());

    const result = await service.batchByGroup(
      { groupId: 5, startDate: '2026-09-01', endDate: '2026-09-04', weekdays: [2, 4] },
      9,
    );

    // 09-01 周二、09-03 周四 → 2 天 × 2 人
    expect(result.count).toBe(4);
  });

  it('配了轮转序列时按周期逐日轮换班次（钉钉「排班周期」）', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(
      group({ shift: null, rotationShiftIds: [11, 22, 33], rotationCycleDays: 3 }),
    );

    await service.batchByGroup(
      { groupId: 5, startDate: '2026-09-01', endDate: '2026-09-03' },
      9,
    );

    // 3 天 × 2 人 = 6 条，班次按 11 / 22 / 33 轮转（每天 2 人同班次）
    const shiftOfEachDay = prisma.schedule.createMany.mock.calls[0][0].data.map((row: any) => row.shiftId);
    expect(shiftOfEachDay).toEqual([11, 11, 22, 22, 33, 33]);
  });

  it('显式指定班次时忽略轮转序列（人工覆盖优先）', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(
      group({ rotationShiftIds: [11, 22], rotationCycleDays: 2 }),
    );

    await service.batchByGroup(
      { groupId: 5, shiftId: 99, startDate: '2026-09-01', endDate: '2026-09-02' },
      9,
    );

    const shifts = prisma.schedule.createMany.mock.calls[0][0].data.map((row: any) => row.shiftId);
    expect(new Set(shifts)).toEqual(new Set([99]));
  });

  it('主管只能给可见部门的考勤组排班，越权返回 403 且不写排班', async () => {
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [3], selfEmployeeId: null });
    prisma.employee.findMany.mockResolvedValue([
      { id: 7, departmentId: 2 },
      { id: 8, departmentId: 2 },
    ]);
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group());

    const payload = await catchPayload(() =>
      service.batchByGroup({ groupId: 5, startDate: '2026-09-01', endDate: '2026-09-01' }, 9),
    );

    expect(payload.code).toBe(ERROR_CODES.DATA_NO_PERMISSION);
    expect(prisma.schedule.createMany).not.toHaveBeenCalled();
  });

  it('批量排班后重算失败时汇总 recalcSkipped 回传', async () => {
    const daily = createMockDaily();
    (daily.recalculate as jest.Mock).mockRejectedValue(new Error('该月已确认，不允许重算'));
    service = new SchedulesService(prisma, dataScope as any, daily);
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(group());

    const result = await service.batchByGroup(
      { groupId: 5, startDate: '2026-09-01', endDate: '2026-09-01' },
      9,
    );

    expect(result.count).toBe(2);
    expect(result.recalcSkipped).toBe(2);
  });

  it('轮转的日序按自然日连续计算，跳过周末也不错位', async () => {
    (prisma as any).attendanceGroup.findUnique.mockResolvedValue(
      group({ shift: null, rotationShiftIds: [11, 22], rotationCycleDays: 2 }),
    );

    // 2026-09-04 周五、09-05 周六（跳过）、09-07 周一
    await service.batchByGroup(
      { groupId: 5, startDate: '2026-09-04', endDate: '2026-09-07' },
      9,
    );

    const shifts = prisma.schedule.createMany.mock.calls[0][0].data.map((row: any) => row.shiftId);
    // 自然日序 0=09-04 → 11；1=09-05 周六跳过；2=09-06 周日跳过；3=09-07 → 22
    expect(shifts).toEqual([11, 11, 22, 22]);
  });
});

describe('SchedulesService 导出排班', () => {
  function createExportService() {
    const prisma: any = {
      employee: { findMany: jest.fn() },
      schedule: { findMany: jest.fn() },
      user: { findUnique: jest.fn() },
      operationLog: { create: jest.fn().mockResolvedValue({ id: 1 }) },
    };
    const dataScope: any = { visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }) };
    const service = new SchedulesService(prisma, dataScope, createMockDaily() as any);
    return { prisma, dataScope, service };
  }

  it('生成带水印 Excel 并写入导出审计日志', async () => {
    const { prisma, service } = createExportService();
    prisma.employee.findMany.mockResolvedValue([
      { id: 7, employeeNo: 'E007', name: '张三', department: { name: '研发部' } },
      { id: 8, employeeNo: 'E008', name: '李四', department: { name: '研发部' } },
    ]);
    prisma.schedule.findMany.mockResolvedValue([
      {
        employeeId: 7,
        workDate: new Date('2026-08-03'),
        shift: { name: '早班', startTime: '08:00', endTime: '16:00', isNextDay: false },
      },
    ]);
    prisma.user.findUnique.mockResolvedValue({
      realName: '管理员',
      username: 'admin',
      employees: [{ employeeNo: 'E000' }],
    });

    const buffer = await service.exportSchedules({
      userId: 9,
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      ip: '127.0.0.1',
    });

    expect(buffer.length).toBeGreaterThan(0);
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ['active', 'probation'] } }),
      }),
    );
    expect(prisma.operationLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          module: '考勤管理',
          action: '导出排班表',
          username: 'admin',
          status: 'success',
        }),
      }),
    );
  });

  it('主管导出其他部门排班返回 403', async () => {
    const { prisma, dataScope, service } = createExportService();
    dataScope.visibleScope.mockResolvedValue({ all: false, ids: [2], selfEmployeeId: null });

    await expect(
      service.exportSchedules({
        userId: 9,
        startDate: '2026-08-01',
        endDate: '2026-08-31',
        departmentId: 3,
      }),
    ).rejects.toMatchObject({ response: { code: ERROR_CODES.DATA_NO_PERMISSION } });
    expect(prisma.schedule.findMany).not.toHaveBeenCalled();
    expect(prisma.operationLog.create).not.toHaveBeenCalled();
  });
});

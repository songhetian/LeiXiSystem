// 并发数据一致性 e2e（真实 MySQL + 真实 Redis 分布式锁）
// 运行：cd backend && npx dotenv -e ../.env -- npx jest --config jest.e2e.config.js --runInBand tests/concurrency-data-consistency.e2e.test.ts
import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals';
import { Prisma, PrismaClient } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisService } from '../src/common/redis/redis.service';
import { DistributedLockService } from '../src/common/distributed-lock.service';
import { EventOutboxService } from '../src/common/event-outbox.service';
import { ReimbursementService } from '../src/reimbursement/reimbursement.service';
import { VacationService } from '../src/attendance/vacation.service';
import { PunchMakeupService } from '../src/attendance/punch-makeup.service';
import { AttendanceSettingsService } from '../src/attendance/settings.service';
import { ApprovalService } from '../src/approval/approval.service';
import { AttendanceMonthlyService } from '../src/attendance/attendance-monthly.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { KnowledgeService } from '../src/knowledge/knowledge.service';
import { AttendanceDailyService } from '../src/attendance/attendance-daily.service';
import { SchedulesService } from '../src/attendance/schedules.service';
import { PunchService } from '../src/attendance/punch.service';
import { PunchLogsService } from '../src/attendance/punch-logs.service';
import { beijingDateTime } from '../src/common/date.util';
import { ACTIVE_EMPLOYEE_STATUSES } from '../src/common/employee-status';
import { ERROR_CODES } from '../src/common/error-codes';

const prisma = new PrismaClient();

const fakeDataScope: any = {
  visibleScope: async () => ({ all: true, ids: [], selfEmployeeId: null }),
};

function createFakeNotification(): any {
  return {
    create: async () => ({ id: 1 }),
    createMany: async () => ({ count: 0 }),
    removeByRelated: async () => ({ count: 0 }),
  };
}

function createFakeApprovalClient() {
  let seq = 0;
  const calls = { startInstance: 0, approve: 0, reject: 0 };
  return {
    calls,
    client: {
      startInstance: async () => {
        calls.startInstance += 1;
        seq += 1;
        return { id: 900000 + seq, status: 'pending' };
      },
      approve: async () => {
        calls.approve += 1;
        return { status: 'approved' };
      },
      reject: async () => {
        calls.reject += 1;
        return { status: 'rejected' };
      },
      withdraw: async () => undefined,
      listPendingForUser: async () => [],
    },
  };
}

interface CleanupState {
  users: number[];
  departments: number[];
  employees: number[];
  vacationTypes: number[];
  leaveRecords: number[];
  overtimeRecords: number[];
  punchMakeups: number[];
  reimbursements: number[];
  reimbursementTypes: number[];
  workflows: number[];
  payrollRuns: number[];
  knowledgeCategories: number[];
  monthlies: number[];
  shifts: number[];
}

function emptyCleanup(): CleanupState {
  return {
    users: [],
    departments: [],
    employees: [],
    vacationTypes: [],
    leaveRecords: [],
    overtimeRecords: [],
    punchMakeups: [],
    reimbursements: [],
    reimbursementTypes: [],
    workflows: [],
    payrollRuns: [],
    knowledgeCategories: [],
    monthlies: [],
    shifts: [],
  };
}

let cleanupState = emptyCleanup();
let redis: RedisService;
let lockService: DistributedLockService;
let outboxBaselineId = 0;

async function waitRedisAvailable() {
  for (let i = 0; i < 100; i++) {
    if (redis.isAvailable()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function cleanupFixtures() {
  const s = cleanupState;
  if (s.monthlies.length) {
    await prisma.attendanceMonthlyLeaveDetail.deleteMany({ where: { monthlyId: { in: s.monthlies } } });
    await prisma.attendanceMonthly.deleteMany({ where: { id: { in: s.monthlies } } });
  }
  if (s.employees.length) {
    await prisma.attendancePunchModification.deleteMany({ where: { employeeId: { in: s.employees } } });
    const emps = await prisma.employee.findMany({
      where: { id: { in: s.employees } },
      select: { employeeNo: true },
    });
    const empNos = emps.map((e) => e.employeeNo);
    if (empNos.length) await prisma.punchLog.deleteMany({ where: { employeeNo: { in: empNos } } });
    await prisma.attendanceException.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.schedule.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.attendanceMonthlyLeaveDetail.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.attendanceMonthly.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.vacationBalanceChange.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.vacationBalance.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.leaveRecord.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.overtimeRecord.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.punchMakeup.deleteMany({ where: { employeeId: { in: s.employees } } });
    await prisma.attendanceDaily.deleteMany({ where: { employeeId: { in: s.employees } } });
  }
  if (s.reimbursements.length) {
    await prisma.reimbursementPayment.deleteMany({ where: { reimbursementId: { in: s.reimbursements } } });
    await prisma.reimbursementAttachment.deleteMany({ where: { reimbursementId: { in: s.reimbursements } } });
    await prisma.reimbursementItem.deleteMany({ where: { reimbursementId: { in: s.reimbursements } } });
    await prisma.reimbursement.deleteMany({ where: { id: { in: s.reimbursements } } });
  }
  if (s.payrollRuns.length) {
    await prisma.payrollRun.deleteMany({ where: { id: { in: s.payrollRuns } } });
  }
  if (s.knowledgeCategories.length) {
    await prisma.knowledgeCategory.deleteMany({ where: { id: { in: s.knowledgeCategories } } });
  }
  if (s.workflows.length) {
    const instances = await prisma.approvalInstance.findMany({
      where: { workflowId: { in: s.workflows } },
      select: { id: true },
    });
    const instanceIds = instances.map((i) => i.id);
    if (instanceIds.length) {
      await prisma.approvalRecord.deleteMany({ where: { instanceId: { in: instanceIds } } });
      await prisma.approvalInstance.deleteMany({ where: { id: { in: instanceIds } } });
    }
    await prisma.approvalWorkflowNode.deleteMany({ where: { workflowId: { in: s.workflows } } });
    await prisma.approvalWorkflow.deleteMany({ where: { id: { in: s.workflows } } });
  }
  if (s.reimbursementTypes.length) {
    await prisma.reimbursementType.deleteMany({ where: { id: { in: s.reimbursementTypes } } });
  }
  if (s.shifts.length) {
    await prisma.shift.deleteMany({ where: { id: { in: s.shifts } } });
  }
  if (s.employees.length) {
    await prisma.employee.deleteMany({ where: { id: { in: s.employees } } });
  }
  if (s.departments.length) {
    await prisma.department.deleteMany({ where: { id: { in: s.departments } } });
  }
  if (s.users.length) {
    await prisma.user.deleteMany({ where: { id: { in: s.users } } });
  }
  if (s.vacationTypes.length) {
    await prisma.vacationType.deleteMany({ where: { id: { in: s.vacationTypes } } });
  }
  cleanupState = emptyCleanup();
}

async function createUser(prefix: string) {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const user = await prisma.user.create({
    data: {
      username: `${prefix}_${suffix}`.slice(0, 45),
      passwordHash: 'x',
      realName: `${prefix}用户`,
      status: 'active',
    },
  });
  cleanupState.users.push(user.id);
  return user;
}

async function createEmployee(userId: number, prefix: string) {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const dept = await prisma.department.create({ data: { name: `${prefix}部门_${suffix}` } });
  cleanupState.departments.push(dept.id);
  const emp = await prisma.employee.create({
    data: {
      name: `${prefix}员工`,
      employeeNo: `C${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20),
      userId,
      departmentId: dept.id,
      hireDate: new Date('2024-01-01T00:00:00.000Z'),
      status: 'active',
      salary: new Prisma.Decimal(10000),
    },
  });
  cleanupState.employees.push(emp.id);
  return { employee: emp, department: dept };
}

async function createVacationType(prefix: string) {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const type = await prisma.vacationType.create({
    data: {
      code: `ct_${prefix}_${suffix}`.slice(0, 45),
      name: `${prefix}假`,
      baseDays: new Prisma.Decimal(10),
      isPaid: true,
      enabled: true,
      unit: 'day',
      countsAsCompTime: false,
    },
  });
  cleanupState.vacationTypes.push(type.id);
  return type;
}

describe('并发数据一致性（真实 MySQL + Redis 锁）', () => {
  beforeAll(async () => {
    redis = new RedisService();
    await waitRedisAvailable();
    lockService = new DistributedLockService(redis);
    const max = await prisma.eventOutbox.aggregate({ _max: { id: true } });
    outboxBaselineId = max._max.id ?? 0;
  });

  afterEach(async () => {
    await cleanupFixtures();
    await prisma.eventOutbox.deleteMany({ where: { id: { gt: outboxBaselineId } } });
  });

  afterAll(async () => {
    await redis.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('报销并发创建：同一用户同类型同金额 24h 内只允许落库一张', async () => {
    const user = await createUser('reim_conc');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const type = await prisma.reimbursementType.create({
      data: { code: `rt_${suffix}`.slice(0, 45), name: '并发报销类型', status: 'active' },
    });
    cleanupState.reimbursementTypes.push(type.id);

    const { client: approvalClient } = createFakeApprovalClient();
    const service = new (ReimbursementService as any)(
      prisma,
      fakeDataScope,
      approvalClient,
      lockService,
    );

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        service.create({
          userId: user.id,
          typeCode: type.code,
          title: '并发报销',
          totalAmount: 100,
          status: 'pending',
          items: [{ name: `并发项目_${suffix}`, amount: 100 }],
        }),
      ),
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rows = await prisma.reimbursement.findMany({
      where: { applicantId: user.id, typeId: type.id },
    });
    rows.forEach((r) => cleanupState.reimbursements.push(r.id));

    expect(fulfilled).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it('请假并发提交：同一请假单只创建一个审批实例', async () => {
    const user = await createUser('leave_submit');
    const { employee } = await createEmployee(user.id, '请假');
    const type = await createVacationType('leave');
    const leave = await prisma.leaveRecord.create({
      data: {
        employeeId: employee.id,
        vacationTypeId: type.id,
        startDate: new Date('2026-08-10T00:00:00.000Z'),
        endDate: new Date('2026-08-10T00:00:00.000Z'),
        days: new Prisma.Decimal(1),
        month: 0,
        reason: '并发提交测试',
        status: 'pending',
      },
    });
    cleanupState.leaveRecords.push(leave.id);

    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );

    const results = await Promise.allSettled([
      service.submitLeave(leave.id, user.id),
      service.submitLeave(leave.id, user.id),
    ]);

    const latest = await prisma.leaveRecord.findUniqueOrThrow({ where: { id: leave.id } });
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(fake.calls.startInstance).toBe(1);
    expect(latest.status).toBe('approving');
    expect(latest.approvalInstanceId).toBe(900001);
  });

  it('加班并发提交：同一加班单只创建一个审批实例', async () => {
    const user = await createUser('ot_submit');
    const { employee } = await createEmployee(user.id, '加班');
    const ot = await prisma.overtimeRecord.create({
      data: {
        employeeId: employee.id,
        overtimeDate: new Date('2026-08-10T00:00:00.000Z'),
        startTime: new Date('2026-08-10T10:00:00.000Z'),
        endTime: new Date('2026-08-10T12:00:00.000Z'),
        hours: new Prisma.Decimal(2),
        compensation: 'comp_time',
        status: 'pending',
      },
    });
    cleanupState.overtimeRecords.push(ot.id);

    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );

    const results = await Promise.allSettled([
      service.submitOvertime(ot.id, user.id),
      service.submitOvertime(ot.id, user.id),
    ]);

    const latest = await prisma.overtimeRecord.findUniqueOrThrow({ where: { id: ot.id } });
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(fake.calls.startInstance).toBe(1);
    expect(latest.status).toBe('approving');
    expect(latest.approvalInstanceId).toBe(900001);
  });

  it('补卡并发提交：同一补卡单只创建一个审批实例', async () => {
    const user = await createUser('makeup_submit');
    const { employee } = await createEmployee(user.id, '补卡');
    const makeup = await prisma.punchMakeup.create({
      data: {
        employeeId: employee.id,
        punchDate: new Date('2026-08-10T00:00:00.000Z'),
        punchType: 'check_in',
        reason: '并发提交测试',
        status: 'pending',
      },
    });
    cleanupState.punchMakeups.push(makeup.id);

    const fake = createFakeApprovalClient();
    const settingsService = new AttendanceSettingsService(prisma as any);
    const service = new (PunchMakeupService as any)(
      prisma,
      fakeDataScope,
      fake.client,
      settingsService,
      lockService,
    );

    const results = await Promise.allSettled([
      service.submit(makeup.id, user.id),
      service.submit(makeup.id, user.id),
    ]);

    const latest = await prisma.punchMakeup.findUniqueOrThrow({ where: { id: makeup.id } });
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(fake.calls.startInstance).toBe(1);
    expect(latest.status).toBe('approving');
    expect(latest.approvalInstanceId).toBe(900001);
  });

  it('补卡月度限额并发：限额 1 次时并发提交两张只能通过一张', async () => {
    const settingKey = 'attendance.makeup_monthly_limit';
    const original = await prisma.systemSetting.findUnique({ where: { key: settingKey } });
    await prisma.systemSetting.upsert({
      where: { key: settingKey },
      create: { group: 'attendance', key: settingKey, value: '1', isPublic: true },
      update: { value: '1' },
    });
    try {
      const user = await createUser('makeup_limit');
      const { employee } = await createEmployee(user.id, '补卡限额');
      const [m1, m2] = await Promise.all([
        prisma.punchMakeup.create({
          data: {
            employeeId: employee.id,
            punchDate: new Date('2026-08-11T00:00:00.000Z'),
            punchType: 'check_in',
            reason: '并发限额1',
            status: 'pending',
          },
        }),
        prisma.punchMakeup.create({
          data: {
            employeeId: employee.id,
            punchDate: new Date('2026-08-12T00:00:00.000Z'),
            punchType: 'check_out',
            reason: '并发限额2',
            status: 'pending',
          },
        }),
      ]);
      cleanupState.punchMakeups.push(m1.id, m2.id);

      const fake = createFakeApprovalClient();
      const settingsService = new AttendanceSettingsService(prisma as any);
      const service = new (PunchMakeupService as any)(
        prisma,
        fakeDataScope,
        fake.client,
        settingsService,
        lockService,
      );

      const results = await Promise.allSettled([
        service.submit(m1.id, user.id),
        service.submit(m2.id, user.id),
      ]);
      const rows = await prisma.punchMakeup.findMany({
        where: { id: { in: [m1.id, m2.id] } },
        orderBy: { id: 'asc' },
      });

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(rows.filter((r) => r.status === 'approving')).toHaveLength(1);
      expect(rows.filter((r) => r.status === 'pending')).toHaveLength(1);
      expect(fake.calls.startInstance).toBe(1);
    } finally {
      if (original) {
        await prisma.systemSetting.update({
          where: { key: settingKey },
          data: { value: original.value },
        });
      } else {
        await prisma.systemSetting.deleteMany({ where: { key: settingKey } });
      }
    }
  });

  it('请假并发审批：额度仅 1 天时两笔各 1 天并发通过只能成功一笔，另一笔不得被审批通过', async () => {
    const applicant = await createUser('leave_applicant');
    const approver = await createUser('leave_approver');
    const { employee } = await createEmployee(applicant.id, '请假审批');
    const type = await createVacationType('annual');
    const balance = await prisma.vacationBalance.create({
      data: {
        employeeId: employee.id,
        vacationTypeId: type.id,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(1),
        usedDays: new Prisma.Decimal(0),
      },
    });

    const [leave1, leave2] = await Promise.all([
      prisma.leaveRecord.create({
        data: {
          employeeId: employee.id,
          vacationTypeId: type.id,
          startDate: new Date('2026-08-10T00:00:00.000Z'),
          endDate: new Date('2026-08-10T00:00:00.000Z'),
          days: new Prisma.Decimal(1),
          month: 0,
          reason: '并发审批1',
          status: 'approving',
          approvalInstanceId: 880001,
        },
      }),
      prisma.leaveRecord.create({
        data: {
          employeeId: employee.id,
          vacationTypeId: type.id,
          startDate: new Date('2026-08-11T00:00:00.000Z'),
          endDate: new Date('2026-08-11T00:00:00.000Z'),
          days: new Prisma.Decimal(1),
          month: 0,
          reason: '并发审批2',
          status: 'approving',
          approvalInstanceId: 880002,
        },
      }),
    ]);
    cleanupState.leaveRecords.push(leave1.id, leave2.id);

    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );

    const results = await Promise.allSettled([
      service.approveLeave(leave1.id, approver.id),
      service.approveLeave(leave2.id, approver.id),
    ]);

    const [latest1, latest2, latestBalance, changes] = await Promise.all([
      prisma.leaveRecord.findUniqueOrThrow({ where: { id: leave1.id } }),
      prisma.leaveRecord.findUniqueOrThrow({ where: { id: leave2.id } }),
      prisma.vacationBalance.findUniqueOrThrow({ where: { id: balance.id } }),
      prisma.vacationBalanceChange.findMany({ where: { employeeId: employee.id } }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    // 失败的一笔必须在调用审批引擎前被拦截，否则会出现「审批实例已通过、本地请假仍审批中/额度未扣」的死局
    expect(fake.calls.approve).toBe(1);
    expect([latest1.status, latest2.status].sort()).toEqual(['approved', 'approving']);
    expect(Number(latestBalance.usedDays)).toBe(1);
    expect(changes).toHaveLength(1);
  });

  it('审批并发通过 vs 撤回：同一实例只能有一个终态，且只产生一条终态事件', async () => {
    const applicant = await createUser('appr_applicant');
    const approver = await createUser('appr_approver');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const workflow = await prisma.approvalWorkflow.create({
      data: {
        code: `conc_wf_${suffix}`.slice(0, 45),
        name: '并发审批流',
        module: 'test',
        status: 'active',
        nodes: {
          create: [
            { nodeKey: 'start', name: '开始', type: 'start', order: 0 },
            { nodeKey: 'approve1', name: '指定审批', type: 'user', userId: approver.id, order: 1 },
            { nodeKey: 'end', name: '结束', type: 'end', order: 2 },
          ],
        },
      },
    });
    cleanupState.workflows.push(workflow.id);

    const emitter = new EventEmitter2();
    const outbox = new EventOutboxService(prisma as any, emitter);
    const service = new ApprovalService(
      prisma as any,
      createFakeNotification(),
      emitter,
      redis,
      undefined,
      undefined,
      outbox,
    );

    const instance = await service.startInstance({
      workflowCode: workflow.code,
      title: '并发通过撤回',
      formData: { reason: 'test' },
      userId: applicant.id,
      userName: applicant.realName,
    });

    const results = await Promise.allSettled([
      service.approve({
        instanceId: instance.id,
        userId: approver.id,
        userName: approver.realName,
        comment: '同意',
      }),
      service.withdraw({
        instanceId: instance.id,
        userId: applicant.id,
        reason: '撤回',
      }),
    ]);

    const latest = await prisma.approvalInstance.findUniqueOrThrow({ where: { id: instance.id } });
    const records = await prisma.approvalRecord.findMany({ where: { instanceId: instance.id } });
    const outboxRows = await prisma.eventOutbox.findMany({
      where: { id: { gt: outboxBaselineId } },
      orderBy: { id: 'asc' },
    });

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(['approved', 'cancelled']).toContain(latest.status);
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].status).toBe('done');
    expect(outboxRows[0].eventName).toBe(
      latest.status === 'approved' ? 'approval.approved' : 'approval.withdrawn',
    );
    if (latest.status === 'approved') {
      expect(records.find((r) => r.nodeKey === 'approve1')?.status).toBe('approved');
    } else {
      expect(records.every((r) => r.status === 'pending')).toBe(true);
    }
  });

  it('审批并发重复通过：同一实例只能成功一次，事件只投递一次', async () => {
    const applicant = await createUser('appr2_applicant');
    const approver = await createUser('appr2_approver');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const workflow = await prisma.approvalWorkflow.create({
      data: {
        code: `conc_wf2_${suffix}`.slice(0, 45),
        name: '并发重复审批流',
        module: 'test',
        status: 'active',
        nodes: {
          create: [
            { nodeKey: 'start', name: '开始', type: 'start', order: 0 },
            { nodeKey: 'approve1', name: '指定审批', type: 'user', userId: approver.id, order: 1 },
            { nodeKey: 'end', name: '结束', type: 'end', order: 2 },
          ],
        },
      },
    });
    cleanupState.workflows.push(workflow.id);

    const emitter = new EventEmitter2();
    const outbox = new EventOutboxService(prisma as any, emitter);
    const service = new ApprovalService(
      prisma as any,
      createFakeNotification(),
      emitter,
      redis,
      undefined,
      undefined,
      outbox,
    );

    const instance = await service.startInstance({
      workflowCode: workflow.code,
      title: '并发重复通过',
      formData: {},
      userId: applicant.id,
      userName: applicant.realName,
    });

    const results = await Promise.allSettled([
      service.approve({ instanceId: instance.id, userId: approver.id, userName: approver.realName }),
      service.approve({ instanceId: instance.id, userId: approver.id, userName: approver.realName }),
    ]);

    const latest = await prisma.approvalInstance.findUniqueOrThrow({ where: { id: instance.id } });
    const outboxRows = await prisma.eventOutbox.findMany({
      where: { id: { gt: outboxBaselineId } },
      orderBy: { id: 'asc' },
    });

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(latest.status).toBe('approved');
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].eventName).toBe('approval.approved');
    expect(outboxRows[0].status).toBe('done');
  });

  it('报销并发提交同一草稿：只创建一个审批实例，状态只推进一次', async () => {
    const user = await createUser('reim_submit');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const type = await prisma.reimbursementType.create({
      data: { code: `rt_${suffix}`.slice(0, 45), name: '并发提交类型', status: 'active' },
    });
    cleanupState.reimbursementTypes.push(type.id);

    const fake = createFakeApprovalClient();
    const service = new (ReimbursementService as any)(
      prisma,
      fakeDataScope,
      fake.client,
      lockService,
    );
    const draft = await service.create({
      userId: user.id,
      typeCode: type.code,
      title: '并发提交草稿',
      totalAmount: 100,
      status: 'draft',
      items: [{ name: `草稿项目_${suffix}`, amount: 100 }],
    });
    cleanupState.reimbursements.push(draft.id);

    const results = await Promise.allSettled([
      service.submit(draft.id, user.id),
      service.submit(draft.id, user.id),
    ]);

    const latest = await prisma.reimbursement.findUniqueOrThrow({ where: { id: draft.id } });
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(fake.calls.startInstance).toBe(1);
    expect(latest.status).toBe('approving');
    expect(latest.approvalInstanceId).toBe(900001);
  });

  it('考勤月报并发生成/确认：同一员工同一月份不产生重复月报，确认只成功一次', async () => {
    const user = await createUser('monthly_conc');
    const { employee } = await createEmployee(user.id, '月报');
    await prisma.attendanceDaily.create({
      data: {
        employeeId: employee.id,
        workDate: new Date('2026-08-03T00:00:00.000Z'),
        status: 'normal',
        workMinutes: 480,
        punchCount: 2,
        firstPunch: new Date('2026-08-03T01:00:00.000Z'),
        lastPunch: new Date('2026-08-03T10:00:00.000Z'),
      },
    });

    const emitter = new EventEmitter2();
    const service = new AttendanceMonthlyService(
      prisma as any,
      fakeDataScope,
      emitter,
      lockService,
    );

    const genResults = await Promise.allSettled([
      service.generate({ employeeId: employee.id, month: '2026-08', userId: user.id }),
      service.generate({ employeeId: employee.id, month: '2026-08', userId: user.id }),
    ]);
    const monthlies = await prisma.attendanceMonthly.findMany({
      where: { employeeId: employee.id, month: '2026-08' },
    });
    monthlies.forEach((m) => cleanupState.monthlies.push(m.id));
    expect(genResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(monthlies).toHaveLength(1);

    const monthlyId = monthlies[0].id;
    const confirmResults = await Promise.allSettled([
      service.confirm(monthlyId, user.id),
      service.confirm(monthlyId, user.id),
    ]);
    const latest = await prisma.attendanceMonthly.findUniqueOrThrow({ where: { id: monthlyId } });
    expect(confirmResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(confirmResults.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(latest.status).toBe('confirmed');
    expect(latest.confirmedBy).toBe(user.id);
  });

  it('算薪批次并发确认：同一草稿批次只能确认一次', async () => {
    const user = await createUser('payroll_confirm');
    const emps = [];
    for (let i = 0; i < 3; i++) {
      const owner = await createUser(`payroll_emp${i}`);
      const created = await createEmployee(owner.id, `算薪${i}`);
      emps.push(created.employee);
    }
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const month = `2099-${String((Number(suffix.slice(-2)) % 12) + 1).padStart(2, '0')}`;
    const existingRun = await prisma.payrollRun.findUnique({ where: { month } });
    if (existingRun) {
      await prisma.payrollRun.delete({ where: { id: existingRun.id } });
    }
    const run = await prisma.payrollRun.create({ data: { month, status: 'draft' } });
    cleanupState.payrollRuns.push(run.id);
    await prisma.payrollDetail.createMany({
      data: emps.map((e) => ({
        runId: run.id,
        employeeId: e.id,
        itemCode: 'base',
        itemName: '基本工资',
        amount: new Prisma.Decimal(10000),
      })),
    });

    const emitter = new EventEmitter2();
    const service = new PayrollService(
      prisma as any,
      fakeDataScope,
      { generateFromRun: async () => undefined } as any,
      createFakeNotification(),
      lockService,
      emitter,
    );
    const checkedIds = emps.map((e) => e.id);

    const results = await Promise.allSettled([
      service.confirmRun(run.id, user.id, checkedIds),
      service.confirmRun(run.id, user.id, checkedIds),
    ]);
    const latest = await prisma.payrollRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(latest.status).toBe('confirmed');
    expect(latest.checkedBy).toBe(user.id);
  });

  it('知识库并发阅读：同一用户同日多次阅读只计 1 个独立访客，总阅读量按次累加', async () => {
    const user = await createUser('knowledge_view');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const category = await prisma.knowledgeCategory.create({
      data: { name: `并发阅读分类_${suffix}`.slice(0, 50) },
    });
    cleanupState.knowledgeCategories.push(category.id);
    const article = await prisma.knowledgeArticle.create({
      data: {
        categoryId: category.id,
        title: '并发阅读文章',
        content: '内容',
        status: 'published',
        createdBy: user.id,
      },
    });

    const service = new KnowledgeService(prisma as any, {} as any, undefined, redis);
    const reads = Array.from({ length: 5 }, () =>
      service.getArticleDetail(article.id, { userId: user.id }),
    );
    await Promise.all(reads);

    let latestArticle = await prisma.knowledgeArticle.findUniqueOrThrow({ where: { id: article.id } });
    let stat = await prisma.knowledgeArticleDailyStat.findFirst({ where: { articleId: article.id } });
    for (let i = 0; i < 100; i++) {
      latestArticle = await prisma.knowledgeArticle.findUniqueOrThrow({ where: { id: article.id } });
      stat = await prisma.knowledgeArticleDailyStat.findFirst({ where: { articleId: article.id } });
      if (latestArticle.viewCount >= 5 && stat && stat.viewCount >= 5) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(latestArticle.viewCount).toBe(5);
    expect(stat).toBeTruthy();
    expect(stat!.viewCount).toBe(5);
    expect(stat!.uniqueViewers).toBe(1);
  });

  it('假期额度并发调整：并发调整串行化，只成功一笔且余额/流水一致（不出现两笔都记 0→1）', async () => {
    const user = await createUser('adjust_conc');
    const { employee } = await createEmployee(user.id, '额度调整');
    const type = await createVacationType('adjust');
    const balance = await prisma.vacationBalance.create({
      data: {
        employeeId: employee.id,
        vacationTypeId: type.id,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(0),
        usedDays: new Prisma.Decimal(0),
      },
    });
    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );

    const results = await Promise.allSettled([
      service.adjustBalance({
        employeeId: employee.id,
        vacationTypeId: type.id,
        year: 2026,
        month: 0,
        changeDays: 1,
        reason: '并发调整1',
        userId: user.id,
      }),
      service.adjustBalance({
        employeeId: employee.id,
        vacationTypeId: type.id,
        year: 2026,
        month: 0,
        changeDays: 1,
        reason: '并发调整2',
        userId: user.id,
      }),
    ]);
    const latest = await prisma.vacationBalance.findUniqueOrThrow({ where: { id: balance.id } });
    const changes = await prisma.vacationBalanceChange.findMany({
      where: { employeeId: employee.id, changeType: 'adjustment' },
    });

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(Number(latest.totalDays)).toBe(1);
    expect(changes).toHaveLength(1);
    expect([Number(changes[0].balanceBefore), Number(changes[0].balanceAfter)]).toEqual([0, 1]);
  });

  it('调休额度并发扣减：来源余额仅 1 天时两笔 -1 只能成功一笔，不出现负余额', async () => {
    const user = await createUser('grant_neg');
    const { employee } = await createEmployee(user.id, '调休扣减');
    const compType = await prisma.vacationType.findUniqueOrThrow({ where: { code: 'compensatory' } });
    const balance = await prisma.vacationBalance.create({
      data: {
        employeeId: employee.id,
        vacationTypeId: compType.id,
        year: 2026,
        month: 0,
        totalDays: new Prisma.Decimal(1),
        usedDays: new Prisma.Decimal(0),
      },
    });
    await prisma.vacationBalanceChange.create({
      data: {
        employeeId: employee.id,
        balanceId: balance.id,
        changeType: 'addition',
        amount: new Prisma.Decimal(1),
        balanceBefore: new Prisma.Decimal(0),
        balanceAfter: new Prisma.Decimal(1),
        reason: '初始发放',
        source: 'manual',
        createdBy: user.id,
      },
    });

    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );
    const results = await Promise.allSettled([
      service.grantCompTime({
        employeeId: employee.id,
        days: -1,
        source: 'manual',
        reason: '并发扣减1',
        effectiveDate: '2026-08-01',
        userId: user.id,
      }),
      service.grantCompTime({
        employeeId: employee.id,
        days: -1,
        source: 'manual',
        reason: '并发扣减2',
        effectiveDate: '2026-08-01',
        userId: user.id,
      }),
    ]);
    const latest = await prisma.vacationBalance.findUniqueOrThrow({ where: { id: balance.id } });
    const changes = await prisma.vacationBalanceChange.findMany({
      where: { employeeId: employee.id },
    });

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(Number(latest.totalDays)).toBe(0);
    expect(changes).toHaveLength(2);
  });

  it('加班兑换调休并发：同一笔加班只能兑换一次，额度只入账一次', async () => {
    const user = await createUser('convert_conc');
    const { employee } = await createEmployee(user.id, '兑换调休');
    const compType = await prisma.vacationType.findUniqueOrThrow({ where: { code: 'compensatory' } });
    const ot = await prisma.overtimeRecord.create({
      data: {
        employeeId: employee.id,
        overtimeDate: new Date('2026-08-10T00:00:00.000Z'),
        startTime: new Date('2026-08-10T10:00:00.000Z'),
        endTime: new Date('2026-08-10T18:00:00.000Z'),
        hours: new Prisma.Decimal(8),
        compensation: 'comp_time',
        status: 'approved',
      },
    });
    cleanupState.overtimeRecords.push(ot.id);
    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );
    const params = {
      overtimeId: ot.id,
      vacationTypeId: compType.id,
      hours: 8,
      employeeId: employee.id,
      userId: user.id,
    };
    const results = await Promise.allSettled([
      service.convertOvertimeToCompensatory(params),
      service.convertOvertimeToCompensatory(params),
    ]);
    const latestOt = await prisma.overtimeRecord.findUniqueOrThrow({ where: { id: ot.id } });
    const changes = await prisma.vacationBalanceChange.findMany({
      where: { employeeId: employee.id, referenceType: 'overtime_record', referenceId: ot.id },
    });

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(latestOt.isCompensated).toBe(true);
    expect(changes).toHaveLength(1);
  });

  it('加班补偿方式并发选择：转调休与转加班费并发只能生效一种，且状态与额度一致', async () => {
    const user = await createUser('choose_conc');
    const { employee } = await createEmployee(user.id, '补偿选择');
    const ot = await prisma.overtimeRecord.create({
      data: {
        employeeId: employee.id,
        overtimeDate: new Date('2026-08-10T00:00:00.000Z'),
        startTime: new Date('2026-08-10T10:00:00.000Z'),
        endTime: new Date('2026-08-10T18:00:00.000Z'),
        hours: new Prisma.Decimal(8),
        compensation: 'pending',
        status: 'approved',
      },
    });
    cleanupState.overtimeRecords.push(ot.id);
    const fake = createFakeApprovalClient();
    const service = new VacationService(
      prisma as any,
      fakeDataScope,
      fake.client as any,
      createFakeNotification(),
      lockService,
    );

    const results = await Promise.allSettled([
      service.chooseOvertimeCompensation({ overtimeId: ot.id, compensation: 'comp_time', userId: user.id }),
      service.chooseOvertimeCompensation({ overtimeId: ot.id, compensation: 'overtime_pay', userId: user.id }),
    ]);
    const latestOt = await prisma.overtimeRecord.findUniqueOrThrow({ where: { id: ot.id } });
    const changes = await prisma.vacationBalanceChange.findMany({
      where: { employeeId: employee.id, referenceType: 'overtime_record', referenceId: ot.id },
    });
    const fulfilled = results.filter((r) => r.status === 'fulfilled');

    expect(fulfilled).toHaveLength(1);
    expect(['comp_time', 'overtime_pay']).toContain(latestOt.compensation);
    if (latestOt.compensation === 'comp_time') {
      expect(latestOt.isCompensated).toBe(true);
      expect(changes).toHaveLength(1);
    } else {
      expect(latestOt.isCompensated).toBe(false);
      expect(changes).toHaveLength(0);
    }
  });

  it('考勤日报并发重算：同一员工同一日期并发重算不产生重复日报/异常', async () => {
    const user = await createUser('recalc_conc');
    const { employee } = await createEmployee(user.id, '重算');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const shift = await prisma.shift.create({
      data: {
        name: `并发重算班次_${suffix}`.slice(0, 40),
        startTime: '09:00',
        endTime: '18:00',
        isNextDay: false,
        restDuration: 60,
        lateThreshold: 0,
        earlyThreshold: 0,
        useGlobalThreshold: true,
        isActive: true,
        color: '#2E6F8E',
      },
    });
    cleanupState.shifts.push(shift.id);
    const workDate = new Date('2026-08-04T00:00:00.000Z');
    await prisma.schedule.create({
      data: { employeeId: employee.id, shiftId: shift.id, workDate },
    });
    await prisma.punchLog.createMany({
      data: [
        {
          employeeNo: employee.employeeNo,
          deviceNo: 'api',
          punchTime: new Date('2026-08-04T01:10:00.000Z'),
          punchType: 'in',
          source: 'api',
          status: 'matched',
        },
        {
          employeeNo: employee.employeeNo,
          deviceNo: 'api',
          punchTime: new Date('2026-08-04T10:10:00.000Z'),
          punchType: 'out',
          source: 'api',
          status: 'matched',
        },
      ],
    });
    const settings = new AttendanceSettingsService(prisma as any);
    const monthlyStub: any = { checkDateRangeHasConfirmedMonthly: async () => undefined };
    const dailyService = new AttendanceDailyService(
      prisma as any,
      fakeDataScope,
      monthlyStub,
      settings,
      lockService,
    );

    const results = await Promise.allSettled([
      dailyService.recalculate({
        employeeId: employee.id,
        startDate: '2026-08-04',
        endDate: '2026-08-04',
        userId: user.id,
      }),
      dailyService.recalculate({
        employeeId: employee.id,
        startDate: '2026-08-04',
        endDate: '2026-08-04',
        userId: user.id,
      }),
    ]);
    const dailies = await prisma.attendanceDaily.findMany({
      where: { employeeId: employee.id, workDate },
    });
    const exceptions = await prisma.attendanceException.findMany({
      where: { employeeId: employee.id, workDate },
    });

    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(dailies).toHaveLength(1);
    expect(exceptions.length).toBeLessThanOrEqual(1);
  });

  it('算薪并发建批次：同一月份并发创建只成功一个，不产生两个批次', async () => {
    const user = await createUser('payroll_create');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const month = `2099-${String((Number(suffix.slice(-2)) % 12) + 1).padStart(2, '0')}`;
    const existingRun = await prisma.payrollRun.findUnique({ where: { month } });
    if (existingRun) {
      await prisma.payrollRun.delete({ where: { id: existingRun.id } });
    }
    const activeEmployees = await prisma.employee.findMany({
      where: { status: { in: ACTIVE_EMPLOYEE_STATUSES as any } },
      select: { id: true },
    });
    for (const emp of activeEmployees) {
      const m = await prisma.attendanceMonthly.create({
        data: {
          employeeId: emp.id,
          month,
          workDays: new Prisma.Decimal(0),
          status: 'confirmed',
        },
      });
      cleanupState.monthlies.push(m.id);
    }

    const emitter = new EventEmitter2();
    const service = new PayrollService(
      prisma as any,
      fakeDataScope,
      { generateFromRun: async () => undefined } as any,
      createFakeNotification(),
      lockService,
      emitter,
    );
    const results = await Promise.allSettled([
      service.createRun(month, user.id),
      service.createRun(month, user.id),
    ]);
    const runs = await prisma.payrollRun.findMany({ where: { month } });
    runs.forEach((r) => cleanupState.payrollRuns.push(r.id));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(runs).toHaveLength(1);
  });

  it('算薪并发发布：已确认批次并发发布只成功一次，不会重复生成工资条', async () => {
    const user = await createUser('payroll_publish');
    const owner = await createUser('payroll_pub_emp');
    const { employee } = await createEmployee(owner.id, '发布');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const month = `2098-${String((Number(suffix.slice(-2)) % 12) + 1).padStart(2, '0')}`;
    const existingRun = await prisma.payrollRun.findUnique({ where: { month } });
    if (existingRun) await prisma.payrollRun.delete({ where: { id: existingRun.id } });
    const run = await prisma.payrollRun.create({ data: { month, status: 'confirmed' } });
    cleanupState.payrollRuns.push(run.id);
    await prisma.payrollDetail.create({
      data: {
        runId: run.id,
        employeeId: employee.id,
        itemCode: 'base',
        itemName: '基本工资',
        amount: new Prisma.Decimal(10000),
      },
    });
    let generateCalls = 0;
    const emitter = new EventEmitter2();
    const service = new PayrollService(
      prisma as any,
      fakeDataScope,
      {
        generateFromRun: async () => {
          generateCalls += 1;
        },
      } as any,
      createFakeNotification(),
      lockService,
      emitter,
    );

    const results = await Promise.allSettled([
      service.publishRun(run.id, user.id),
      service.publishRun(run.id, user.id),
    ]);
    const latest = await prisma.payrollRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(latest.status).toBe('published');
    expect(generateCalls).toBe(1);
  });

  it('排班并发创建：同员工同日期并发 upsert 不报唯一键错误，最终只保留一条排班', async () => {
    const user = await createUser('schedule_conc');
    const { employee } = await createEmployee(user.id, '排班');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const [s1, s2] = await Promise.all([
      prisma.shift.create({
        data: {
          name: `并发班次A_${suffix}`.slice(0, 40),
          startTime: '09:00',
          endTime: '18:00',
          isNextDay: false,
          restDuration: 60,
          lateThreshold: 0,
          earlyThreshold: 0,
          useGlobalThreshold: true,
          isActive: true,
          color: '#2E6F8E',
        },
      }),
      prisma.shift.create({
        data: {
          name: `并发班次B_${suffix}`.slice(0, 40),
          startTime: '10:00',
          endTime: '19:00',
          isNextDay: false,
          restDuration: 60,
          lateThreshold: 0,
          earlyThreshold: 0,
          useGlobalThreshold: true,
          isActive: true,
          color: '#2E6F8E',
        },
      }),
    ]);
    cleanupState.shifts.push(s1.id, s2.id);
    const dailyStub: any = { recalculate: async () => ({ count: 0 }) };
    const service = new SchedulesService(prisma as any, fakeDataScope, dailyStub, lockService);

    const results = await Promise.allSettled([
      service.create(
        { employeeId: employee.id, shiftId: s1.id, workDate: '2026-08-05' },
        user.id,
      ),
      service.create(
        { employeeId: employee.id, shiftId: s2.id, workDate: '2026-08-05' },
        user.id,
      ),
    ]);
    const rows = await prisma.schedule.findMany({
      where: { employeeId: employee.id, workDate: new Date('2026-08-05T00:00:00.000Z') },
    });

    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(rows).toHaveLength(1);
  });

  it('排班跨天重叠并发：同时排前一天夜班与次日早班，只会成功一条，不会产生重叠排班', async () => {
    const user = await createUser('schedule_overlap_conc');
    const { employee } = await createEmployee(user.id, '跨天排班');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const [nightShift, morningShift] = await Promise.all([
      prisma.shift.create({
        data: {
          name: `跨天夜班_${suffix}`.slice(0, 40),
          startTime: '22:00',
          endTime: '01:00',
          isNextDay: true,
          restDuration: 60,
          lateThreshold: 0,
          earlyThreshold: 0,
          useGlobalThreshold: true,
          isActive: true,
          color: '#2E6F8E',
        },
      }),
      prisma.shift.create({
        data: {
          name: `次日早班_${suffix}`.slice(0, 40),
          startTime: '00:30',
          endTime: '09:00',
          isNextDay: false,
          restDuration: 60,
          lateThreshold: 0,
          earlyThreshold: 0,
          useGlobalThreshold: true,
          isActive: true,
          color: '#2E6F8E',
        },
      }),
    ]);
    cleanupState.shifts.push(nightShift.id, morningShift.id);
    const dailyStub: any = { recalculate: async () => ({ count: 0 }) };
    const service = new SchedulesService(prisma as any, fakeDataScope, dailyStub, lockService);

    const results = await Promise.allSettled([
      service.create(
        { employeeId: employee.id, shiftId: nightShift.id, workDate: '2026-08-06' },
        user.id,
      ),
      service.create(
        { employeeId: employee.id, shiftId: morningShift.id, workDate: '2026-08-07' },
        user.id,
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const rows = await prisma.schedule.findMany({
      where: {
        employeeId: employee.id,
        workDate: { in: [new Date('2026-08-06T00:00:00.000Z'), new Date('2026-08-07T00:00:00.000Z')] },
      },
    });
    expect(rows).toHaveLength(1);
  });

  it('员工自助排班并发：今日只能生成一条排班，失败方返回业务冲突而非 500 唯一键错误', async () => {
    const user = await createUser('self_sched');
    const { employee } = await createEmployee(user.id, '自助排班');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const shift = await prisma.shift.create({
      data: {
        name: `自助班次_${suffix}`.slice(0, 40),
        startTime: '09:00',
        endTime: '18:00',
        isNextDay: false,
        restDuration: 60,
        lateThreshold: 0,
        earlyThreshold: 0,
        useGlobalThreshold: true,
        isActive: true,
        color: '#2E6F8E',
      },
    });
    cleanupState.shifts.push(shift.id);
    const service = new PunchService(prisma as any, lockService);

    const results = await Promise.allSettled([
      service.selfSchedule(user.id, shift.id),
      service.selfSchedule(user.id, shift.id),
    ]);
    const rows = await prisma.schedule.findMany({ where: { employeeId: employee.id } });
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(typeof (rejected[0] as PromiseRejectedResult).reason?.getStatus).toBe('function');
    expect([400, 409]).toContain((rejected[0] as PromiseRejectedResult).reason.getStatus());
    expect(rows).toHaveLength(1);
  });

  it('算薪确认与调整项并发：确认锁持有期间不允许再插入调整项', async () => {
    const user = await createUser('payroll_adj_conc');
    const owner = await createUser('payroll_adj_emp');
    const { employee } = await createEmployee(owner.id, '调整项');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const month = `2097-${String((Number(suffix.slice(-2)) % 12) + 1).padStart(2, '0')}`;
    const existingRun = await prisma.payrollRun.findUnique({ where: { month } });
    if (existingRun) await prisma.payrollRun.delete({ where: { id: existingRun.id } });
    const run = await prisma.payrollRun.create({ data: { month, status: 'draft' } });
    cleanupState.payrollRuns.push(run.id);
    const emitter = new EventEmitter2();
    const service = new PayrollService(
      prisma as any,
      fakeDataScope,
      { generateFromRun: async () => undefined } as any,
      createFakeNotification(),
      lockService,
      emitter,
    );

    const results = await lockService.withLock(`payroll:confirm:${run.id}`, 30_000, async () =>
      Promise.allSettled([
        service.addAdjustment(
          run.id,
          {
            employeeId: employee.id,
            itemCode: 'bonus',
            amount: 100,
            reason: '并发调整',
          },
          user.id,
        ),
      ]),
    );
    const rejected = results.filter((r) => r.status === 'rejected');
    const adjustments = await prisma.payrollAdjustment.findMany({ where: { runId: run.id } });
    expect(rejected).toHaveLength(1);
    expect(adjustments).toHaveLength(0);
  });

  it('管理员改卡并发：两人同时修改同一员工同一天，只有一个成功，另一个 409，只保留一条有效管理员卡/一条审计且日报与最终改卡一致', async () => {
    const user = await createUser('modify_conc');
    const { employee } = await createEmployee(user.id, '改卡并发');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const shift = await prisma.shift.create({
      data: {
        name: `并发早班_${suffix}`.slice(0, 50),
        startTime: '08:00',
        endTime: '17:00',
        isNextDay: false,
        isRest: false,
        restDuration: 60,
      },
    });
    cleanupState.shifts.push(shift.id);
    const workDate = new Date('2026-12-10T00:00:00.000Z');
    await prisma.schedule.create({
      data: { employeeId: employee.id, shiftId: shift.id, workDate },
    });
    const oldPunch = await prisma.punchLog.create({
      data: {
        employeeNo: employee.employeeNo,
        deviceNo: 'DEV_CONC',
        punchTime: beijingDateTime(workDate, '08:40'),
        punchType: 'in',
        source: 'import',
        status: 'matched',
        resultLabel: '迟到',
      },
    });

    const settings = new AttendanceSettingsService(prisma as any);
    const monthlyStub: any = { checkDateRangeHasConfirmedMonthly: async () => undefined };
    const dailyService = new AttendanceDailyService(prisma as any, fakeDataScope, monthlyStub, settings);
    // 故意让第一个改卡在重算阶段停留一下，确保并发请求在锁持有期间到达
    const slowDailyService: any = {
      recalculate: async (params: any) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return dailyService.recalculate(params);
      },
    };
    const punchLogs = new PunchLogsService(prisma as any, fakeDataScope, slowDailyService, lockService);

    const results = await Promise.allSettled([
      punchLogs.adminModify(user.id, {
        employeeId: employee.id,
        workDate: '2026-12-10',
        punchType: 'in',
        newTime: '09:00',
        result: 'normal',
        reason: '并发改卡1',
      }),
      punchLogs.adminModify(user.id, {
        employeeId: employee.id,
        workDate: '2026-12-10',
        punchType: 'in',
        newTime: '09:10',
        result: 'normal',
        reason: '并发改卡2',
      }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({
      status: 409,
      response: { code: ERROR_CODES.LOCK_ACQUISITION_FAILED },
    });

    const logs = await prisma.punchLog.findMany({
      where: {
        employeeNo: employee.employeeNo,
        punchType: 'in',
        punchTime: {
          gte: beijingDateTime(workDate, '00:00'),
          lt: beijingDateTime(workDate, '00:00', 1),
        },
      },
      orderBy: { id: 'asc' },
    });
    expect(logs.filter((l) => l.status === 'matched' && l.deviceNo === '管理员修改')).toHaveLength(1);
    expect(logs.filter((l) => l.status === 'matched')).toHaveLength(1);
    expect(logs.find((l) => l.id === oldPunch.id)?.status).toBe('ignored');

    const mods = await prisma.attendancePunchModification.findMany({
      where: { employeeId: employee.id },
      orderBy: { id: 'asc' },
    });
    expect(mods).toHaveLength(1);
    expect(mods[0].originalPunchTime?.getTime()).toBe(oldPunch.punchTime.getTime());
    expect(mods[0].newPunchTime.getTime()).toBe(
      logs.find((l) => l.status === 'matched')!.punchTime.getTime(),
    );

    const daily = await prisma.attendanceDaily.findUnique({
      where: { employeeId_workDate: { employeeId: employee.id, workDate } },
    });
    expect(daily).not.toBeNull();
    expect(daily!.firstPunch?.getTime()).toBe(mods[0].newPunchTime.getTime());
    expect(daily!.punchCount).toBe(1);
    expect(daily!.lateMinutes).toBeGreaterThanOrEqual(60);
  });

  it('管理员改卡顺序重复：同一时间连续改卡两次不撞唯一键，旧管理员卡作废并保留两条审计', async () => {
    const user = await createUser('modify_same_time');
    const { employee } = await createEmployee(user.id, '改卡同时间');
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const shift = await prisma.shift.create({
      data: {
        name: `同时间早班_${suffix}`.slice(0, 50),
        startTime: '08:30',
        endTime: '17:30',
        isNextDay: false,
        isRest: false,
        restDuration: 60,
      },
    });
    cleanupState.shifts.push(shift.id);
    const workDate = new Date('2026-12-10T00:00:00.000Z');
    await prisma.schedule.create({ data: { employeeId: employee.id, shiftId: shift.id, workDate } });
    await prisma.punchLog.create({
      data: {
        employeeNo: employee.employeeNo,
        deviceNo: 'DEV_SAME',
        punchTime: beijingDateTime(workDate, '08:40'),
        punchType: 'in',
        source: 'import',
        status: 'matched',
        resultLabel: '迟到',
      },
    });

    const settings = new AttendanceSettingsService(prisma as any);
    const monthlyStub: any = { checkDateRangeHasConfirmedMonthly: async () => undefined };
    const dailyService = new AttendanceDailyService(prisma as any, fakeDataScope, monthlyStub, settings);
    const punchLogs = new PunchLogsService(prisma as any, fakeDataScope, dailyService, lockService);
    const body = {
      employeeId: employee.id,
      workDate: '2026-12-10',
      punchType: 'in' as const,
      newTime: '09:00',
      result: 'normal' as const,
      reason: '重复同时间改卡',
    };

    await expect(punchLogs.adminModify(user.id, body)).resolves.toBeTruthy();
    await expect(punchLogs.adminModify(user.id, body)).resolves.toBeTruthy();

    const logs = await prisma.punchLog.findMany({
      where: { employeeNo: employee.employeeNo, punchType: 'in' },
      orderBy: { id: 'asc' },
    });
    expect(logs.filter((l) => l.status === 'matched' && l.deviceNo === '管理员修改')).toHaveLength(1);
    expect(logs.filter((l) => l.status === 'matched')).toHaveLength(1);
    expect(logs.find((l) => l.deviceNo === 'DEV_SAME')?.status).toBe('ignored');
    const mods = await prisma.attendancePunchModification.findMany({ where: { employeeId: employee.id } });
    expect(mods).toHaveLength(2);
  });
});

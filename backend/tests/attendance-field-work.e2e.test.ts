// 考勤外勤（外出/出差）申请 + 外勤打卡 + 管理员改卡 + 公司考勤报表导出 e2e
import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as ExcelJS from 'exceljs';
import { AppModule } from '../src/app.module';
import { RedisService } from '../src/common/redis/redis.service';
import { ERROR_CODES } from '../src/common/error-codes';
import {
  beijingBusinessDate,
  beijingDateTime,
  beijingDateTimeStr,
} from '../src/common/date.util';

const prisma = new PrismaClient();
const inject = (app: NestFastifyApplication, opts: any) =>
  app.getHttpAdapter().getInstance().inject(opts);

async function login(app: NestFastifyApplication, username: string, password = '123456') {
  const res = await inject(app, {
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username, password },
  });
  const sc = res.headers['set-cookie'] as string | string[];
  return {
    cookie: (Array.isArray(sc) ? sc[0] : sc).split(';')[0],
    csrf: String(res.headers['x-csrf-token'] ?? ''),
  };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 4000): Promise<T | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

describe('考勤外勤（外出/出差）与公司考勤报表 e2e', () => {
  let app: NestFastifyApplication;
  let empAuth: { cookie: string; csrf: string };
  let adminAuth: { cookie: string; csrf: string };
  let approverAuth: { cookie: string; csrf: string };
  let adminUserId: number;
  let adminEmployeeId: number;
  let emp1Id: number;
  let emp2Id: number;
  let emp3Id: number;
  let deptId: number;
  let shiftNormalId: number;
  let shiftTodayId: number;

  const todayBiz = beijingBusinessDate(new Date());
  const todayStr = todayBiz.toISOString().slice(0, 10);
  const tomorrowBiz = new Date(todayBiz.getTime() + 86_400_000);

  beforeAll(async () => {
    // 清理可能影响本用例的数据（独立夹具）
    await prisma.attendancePunchModification.deleteMany();
    await prisma.attendanceFieldWork.deleteMany();
    await prisma.punchMakeup.deleteMany();
    await prisma.attendanceException.deleteMany();
    await prisma.attendanceExceptionRule.deleteMany();
    await prisma.attendanceDaily.deleteMany();
    await prisma.attendanceMonthly.deleteMany();
    await prisma.schedule.deleteMany();
    await prisma.shift.deleteMany();
    await prisma.punchLog.deleteMany();
    await prisma.leaveRecord.deleteMany();
    await prisma.overtimeRecord.deleteMany();
    await prisma.attendanceLocation.deleteMany();
    await prisma.approvalRecord.deleteMany();
    await prisma.approvalInstance.deleteMany();
    await prisma.approvalWorkflow.deleteMany();
    await prisma.employee.deleteMany();
    await prisma.userDepartment.deleteMany();
    await prisma.department.deleteMany();
    await prisma.position.deleteMany();
    await prisma.userRole.deleteMany();
    await prisma.rolePermission.deleteMany();
    await prisma.permission.deleteMany();
    await prisma.role.deleteMany();
    await prisma.user.deleteMany();

    const permissions = await Promise.all([
      prisma.permission.create({ data: { code: 'attendance:view', name: '考勤查看', module: 'attendance', type: 'menu' } }),
      prisma.permission.create({ data: { code: 'attendance:manage', name: '考勤管理', module: 'attendance', type: 'menu' } }),
      prisma.permission.create({ data: { code: 'personal:leave:apply', name: '请假申请', module: 'personal', type: 'menu' } }),
      prisma.permission.create({ data: { code: 'approval:todo:view', name: '待办审批查看', module: 'approval', type: 'menu' } }),
      prisma.permission.create({ data: { code: 'approval:process', name: '审批处理', module: 'approval', type: 'api' } }),
    ]);
    const permByCode = Object.fromEntries(permissions.map((p) => [p.code, p.id]));

    const staffRole = await prisma.role.create({ data: { code: 'staff', name: '普通员工' } });
    const approverRole = await prisma.role.create({ data: { code: 'approver', name: '审批员' } });
    const adminRole = await prisma.role.create({ data: { code: 'admin', name: '管理员' } });
    await prisma.rolePermission.createMany({
      data: [
        { roleId: staffRole.id, permissionId: permByCode['attendance:view'] },
        { roleId: staffRole.id, permissionId: permByCode['personal:leave:apply'] },
        { roleId: approverRole.id, permissionId: permByCode['attendance:view'] },
        { roleId: approverRole.id, permissionId: permByCode['approval:todo:view'] },
        { roleId: approverRole.id, permissionId: permByCode['approval:process'] },
        { roleId: adminRole.id, permissionId: permByCode['attendance:view'] },
        { roleId: adminRole.id, permissionId: permByCode['attendance:manage'] },
        { roleId: adminRole.id, permissionId: permByCode['personal:leave:apply'] },
        { roleId: adminRole.id, permissionId: permByCode['approval:todo:view'] },
        { roleId: adminRole.id, permissionId: permByCode['approval:process'] },
      ],
    });

    const empUser = await prisma.user.create({
      data: { username: 'fw_emp', passwordHash: await bcrypt.hash('123456', 10), realName: '员工甲', status: 'active' },
    });
    const adminUser = await prisma.user.create({
      data: { username: 'fw_admin', passwordHash: await bcrypt.hash('123456', 10), realName: '张管理', status: 'active' },
    });
    const approverUser = await prisma.user.create({
      data: { username: 'fw_approver', passwordHash: await bcrypt.hash('123456', 10), realName: '审批员乙', status: 'active' },
    });
    adminUserId = adminUser.id;
    await prisma.userRole.createMany({
      data: [
        { userId: empUser.id, roleId: staffRole.id },
        { userId: adminUser.id, roleId: adminRole.id },
        { userId: approverUser.id, roleId: approverRole.id },
      ],
    });

    const dept = await prisma.department.create({ data: { name: '技术部' } });
    deptId = dept.id;

    const emp1 = await prisma.employee.create({
      data: {
        name: '员工甲',
        employeeNo: 'FW001',
        userId: empUser.id,
        departmentId: dept.id,
        hireDate: new Date('2024-01-01'),
        punchPolicy: 'office',
      },
    });
    const adminEmp = await prisma.employee.create({
      data: {
        name: '张管理',
        employeeNo: 'ADM001',
        userId: adminUser.id,
        departmentId: dept.id,
        hireDate: new Date('2024-01-01'),
      },
    });
    const emp2 = await prisma.employee.create({
      data: {
        name: '员工乙',
        employeeNo: 'FW002',
        departmentId: dept.id,
        hireDate: new Date('2024-01-01'),
      },
    });
    const emp3 = await prisma.employee.create({
      data: {
        name: '员工丙',
        employeeNo: 'FW003',
        departmentId: dept.id,
        hireDate: new Date('2024-01-01'),
      },
    });
    emp1Id = emp1.id;
    emp2Id = emp2.id;
    emp3Id = emp3.id;
    adminEmployeeId = adminEmp.id;

    await prisma.attendanceLocation.create({
      data: {
        name: '总部',
        latitude: 30,
        longitude: 120,
        radius: 100,
        networkCidrs: '',
      },
    });

    const shiftNormal = await prisma.shift.create({
      data: {
        name: '早班',
        startTime: '08:30',
        endTime: '17:30',
        isNextDay: false,
        lateThreshold: 0,
        earlyThreshold: 0,
        useGlobalThreshold: false,
      },
    });
    const shiftToday = await prisma.shift.create({
      data: {
        name: '全天班',
        startTime: '00:00',
        endTime: '23:59',
        isNextDay: false,
        lateThreshold: 0,
        earlyThreshold: 0,
        useGlobalThreshold: false,
      },
    });
    shiftNormalId = shiftNormal.id;
    shiftTodayId = shiftToday.id;

    await prisma.schedule.createMany({
      data: [
        { employeeId: emp1Id, shiftId: shiftTodayId, workDate: todayBiz },
        { employeeId: emp2Id, shiftId: shiftNormalId, workDate: new Date('2026-12-07') },
        { employeeId: emp2Id, shiftId: shiftNormalId, workDate: new Date('2026-12-08') },
        { employeeId: emp3Id, shiftId: shiftNormalId, workDate: new Date('2026-12-10') },
      ],
    });

    for (const code of ['outing', 'business_trip']) {
      await prisma.approvalWorkflow.create({
        data: {
          code,
          name: code === 'outing' ? '外出申请' : '出差申请',
          module: 'attendance',
          status: 'active',
          nodes: {
            create: [
              { nodeKey: 'start', name: '开始', type: 'start', order: 0 },
              { nodeKey: 'approve1', name: '审批', type: 'role', roleCode: 'approver', order: 1 },
              { nodeKey: 'end', name: '结束', type: 'end', order: 2 },
            ],
          },
        },
      });
    }

    // 员工乙：已通过外出/出差（供日报/月报/导出验证）
    await prisma.attendanceFieldWork.createMany({
      data: [
        {
          employeeId: emp2Id,
          type: 'trip',
          startTime: beijingDateTime(new Date('2026-12-07'), '08:00'),
          endTime: beijingDateTime(new Date('2026-12-08'), '00:00'),
          days: 1,
          reason: '上海出差',
          status: 'approved',
          approvedAt: new Date(),
        },
        {
          employeeId: emp2Id,
          type: 'outing',
          startTime: beijingDateTime(new Date('2026-12-08'), '09:00'),
          endTime: beijingDateTime(new Date('2026-12-08'), '18:00'),
          days: 1,
          reason: '客户拜访',
          status: 'approved',
          approvedAt: new Date(),
        },
        {
          employeeId: emp2Id,
          type: 'outing',
          startTime: beijingDateTime(new Date('2026-12-06'), '10:00'),
          endTime: beijingDateTime(new Date('2026-12-06'), '18:00'),
          days: 1,
          reason: '周末外出',
          status: 'approved',
          approvedAt: new Date(),
        },
      ],
    });

    // 员工乙 12-06 外勤打卡（打卡时间 sheet 显示 外勤）
    await prisma.punchLog.create({
      data: {
        employeeNo: 'FW002',
        deviceNo: 'api',
        punchTime: beijingDateTime(new Date('2026-12-06'), '10:00'),
        punchType: 'in',
        source: 'api',
        status: 'matched',
        resultLabel: '外出\n外勤',
        fieldWorkType: 'outing',
        address: '石家庄市长安区',
        latitude: 31.2,
        longitude: 121.4,
      },
    });
    // 员工乙 12-09 补卡审批通过 PunchLog
    await prisma.punchLog.create({
      data: {
        employeeNo: 'FW002',
        deviceNo: '补卡审批',
        punchTime: beijingDateTime(new Date('2026-12-09'), '09:00'),
        punchType: 'in',
        source: 'makeup',
        status: 'matched',
        resultLabel: '补卡审批通过',
        locationNote: '忘记打卡',
      },
    });
    // 员工丙 12-10 原有打卡记录（供管理员改卡）
    await prisma.punchLog.create({
      data: {
        employeeNo: 'FW003',
        deviceNo: 'DEV01',
        punchTime: beijingDateTime(new Date('2026-12-10'), '08:30'),
        punchType: 'in',
        source: 'import',
        status: 'matched',
      },
    });

    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
    await app.register(cookie as any);
    app.setGlobalPrefix('api/v1');
    await app.init();

    // 清理 Redis 中可能残留的权限/工作流/数据范围缓存
    const redis = app.get(RedisService);
    if (redis.isEnabled) {
      const client = redis.getClient();
      for (const pattern of [
        'approval:workflow:*',
        'user:perm:*',
        'system:depts:*',
        'datascope:user:*',
      ]) {
        const keys = await client.keys(redis.keyPrefix + pattern);
        const logical = keys.map((k) =>
          k.startsWith(redis.keyPrefix) ? k.slice(redis.keyPrefix.length) : k,
        );
        if (logical.length > 0) await client.del(...logical);
      }
    }

    empAuth = await login(app, 'fw_emp');
    adminAuth = await login(app, 'fw_admin');
    approverAuth = await login(app, 'fw_approver');
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
  });

  describe('外勤打卡与外出/出差审批', () => {
    let fieldWorkId: number;

    it('无审批时围栏外打卡被拒（提示外勤打卡需要审批）', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/punch/clock-in',
        headers: { cookie: empAuth.cookie, 'x-csrf-token': empAuth.csrf },
        payload: { latitude: 31, longitude: 120 },
      });
      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(ERROR_CODES.PUNCH_FIELD_WORK_APPROVAL_REQUIRED);
      expect(body.message).toContain('外勤打卡需要审批');
    });

    it('创建外出申请：按北京业务日计算天数', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/field-work',
        headers: { cookie: empAuth.cookie, 'x-csrf-token': empAuth.csrf },
        payload: {
          type: 'outing',
          startTime: `${todayStr} 00:00`,
          endTime: `${tomorrowBiz.toISOString().slice(0, 10)} 00:00`,
          reason: '拜访客户',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(0);
      expect(body.data.type).toBe('outing');
      expect(body.data.status).toBe('pending');
      expect(Number(body.data.days)).toBe(1);
      fieldWorkId = body.data.id;
    });

    it('提交审批后状态变为 approving 并返回 approvalInstanceId', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: `/api/v1/attendance/field-work/${fieldWorkId}/submit`,
        headers: { cookie: empAuth.cookie, 'x-csrf-token': empAuth.csrf },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(0);
      expect(body.data.status).toBe('approving');
      expect(body.data.approvalInstanceId).toBeGreaterThan(0);
    });

    it('待审批时围栏外打卡被拒（提示外勤打卡待生效）', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/punch/clock-in',
        headers: { cookie: empAuth.cookie, 'x-csrf-token': empAuth.csrf },
        payload: { latitude: 31, longitude: 120 },
      });
      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(ERROR_CODES.PUNCH_FIELD_WORK_APPROVAL_REQUIRED);
      expect(body.message).toContain('外勤打卡待生效');
    });

    it('审批通过后：围栏外打卡成功，PunchLog 写入外勤类型与结果，日报出现外出时长', async () => {
      const fw = await prisma.attendanceFieldWork.findUnique({ where: { id: fieldWorkId } });
      const approveRes = await inject(app, {
        method: 'POST',
        url: `/api/v1/approval/instances/${fw!.approvalInstanceId}/approve`,
        headers: { cookie: approverAuth.cookie, 'x-csrf-token': approverAuth.csrf },
        payload: { comment: '同意' },
      });
      expect(approveRes.statusCode).toBe(200);

      const approved = await waitFor(async () => {
        const r = await prisma.attendanceFieldWork.findUnique({ where: { id: fieldWorkId } });
        return r?.status === 'approved' ? r : null;
      });
      expect(approved).not.toBeNull();
      expect(approved!.approvedAt).not.toBeNull();

      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/punch/clock-in',
        headers: { cookie: empAuth.cookie, 'x-csrf-token': empAuth.csrf },
        payload: { latitude: 31, longitude: 120, accuracy: 15, address: '石家庄市长安区' },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(0);

      const punch = await prisma.punchLog.findFirst({
        where: { employeeNo: 'FW001', punchType: 'in' },
        orderBy: { id: 'desc' },
      });
      expect(punch).not.toBeNull();
      expect(punch!.fieldWorkType).toBe('outing');
      expect(punch!.resultLabel).toBe('外出\n外勤');
      expect(punch!.address).toBe('石家庄市长安区');
      expect(Number(punch!.latitude)).toBe(31);
      expect(Number(punch!.longitude)).toBe(120);

      const daily = await prisma.attendanceDaily.findUnique({
        where: { employeeId_workDate: { employeeId: emp1Id, workDate: todayBiz } },
      });
      expect(daily).not.toBeNull();
      expect(daily!.outingMinutes).toBeGreaterThan(0);
      expect(['normal', 'late']).toContain(daily!.status);
    });

    it('外出/出差列表与详情返回扁平字段', async () => {
      const listRes = await inject(app, {
        method: 'GET',
        url: '/api/v1/attendance/field-work?page=1&pageSize=10',
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
      });
      expect(listRes.statusCode).toBe(200);
      const listBody = JSON.parse(listRes.payload);
      expect(listBody.code).toBe(0);
      const item = listBody.data.list.find((r: any) => r.id === fieldWorkId);
      expect(item).toBeDefined();
      expect(item.employeeName).toBe('员工甲');
      expect(item.employeeNo).toBe('FW001');
      expect(item.departmentName).toBe('技术部');
      expect(item.typeLabel).toBe('外出');
      expect(item.status).toBe('approved');
      expect(item.statusLabel).toBe('已通过');
      expect(item.days).toBe(1);

      const detailRes = await inject(app, {
        method: 'GET',
        url: `/api/v1/attendance/field-work/${fieldWorkId}`,
        headers: { cookie: empAuth.cookie, 'x-csrf-token': empAuth.csrf },
      });
      expect(detailRes.statusCode).toBe(200);
      expect(JSON.parse(detailRes.payload).data.id).toBe(fieldWorkId);
    });
  });

  describe('日报/月报外出与出差汇总', () => {
    it('重算日报：无打卡但已通过审批的排班日按虚拟出勤记标准工时并写入外出/出差时长', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/daily/recalc',
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
        payload: { employeeId: emp2Id, startDate: '2026-12-01', endDate: '2026-12-18' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.payload).code).toBe(0);

      const d07 = await prisma.attendanceDaily.findUnique({
        where: { employeeId_workDate: { employeeId: emp2Id, workDate: new Date('2026-12-07') } },
      });
      expect(d07).not.toBeNull();
      expect(d07!.tripMinutes).toBe(540);
      expect(d07!.outingMinutes).toBe(0);
      expect(d07!.workMinutes).toBe(540);
      expect(d07!.status).toBe('normal');

      const d08 = await prisma.attendanceDaily.findUnique({
        where: { employeeId_workDate: { employeeId: emp2Id, workDate: new Date('2026-12-08') } },
      });
      expect(d08).not.toBeNull();
      expect(d08!.outingMinutes).toBe(540);
      expect(d08!.workMinutes).toBe(540);
      expect(d08!.status).toBe('normal');

      // 休息日被外出覆盖：保持休息状态、不虚增工作日，但记录外出时长
      const d06 = await prisma.attendanceDaily.findUnique({
        where: { employeeId_workDate: { employeeId: emp2Id, workDate: new Date('2026-12-06') } },
      });
      expect(d06).not.toBeNull();
      expect(d06!.status).toBe('weekend');
      expect(d06!.workMinutes).toBe(0);
      expect(d06!.outingMinutes).toBe(480);
    });

    it('月报生成：汇总日报外出/出差时长为小时（保留两位小数）', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/monthly/generate',
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
        payload: { employeeId: emp2Id, month: '2026-12' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.payload).code).toBe(0);

      const monthly = await prisma.attendanceMonthly.findUnique({
        where: { employeeId_month: { employeeId: emp2Id, month: '2026-12' } },
      });
      expect(monthly).not.toBeNull();
      expect(Number(monthly!.tripHours)).toBe(9);
      expect(Number(monthly!.outingHours)).toBe(17);
    });

    it('逐日格视图：外出/出差当日单元格包含审批文本', async () => {
      const res = await inject(app, {
        method: 'GET',
        url: `/api/v1/attendance/monthly/daily-grid?month=2026-12&employeeId=${emp2Id}`,
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      const row = body.data.rows.find((r: any) => r.employeeId === emp2Id);
      expect(row).toBeDefined();
      const day07 = row.days.find((d: any) => d.date === '2026-12-07');
      expect(day07.text).toContain('出差12-07 08:00到12-08 00:00 1天');
      expect(day07.events).toContain('出差12-07 08:00到12-08 00:00 1天');
      const day08 = row.days.find((d: any) => d.date === '2026-12-08');
      expect(day08.text).toContain('外出12-08 09:00到12-08 18:00 1天');
    });
  });

  describe('管理员改卡', () => {
    it('修改后旧记录 ignored、新记录设备为管理员修改，写审计表并重算日报', async () => {
      const res = await inject(app, {
        method: 'POST',
        url: '/api/v1/attendance/punch/admin-modify',
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
        payload: {
          employeeId: emp3Id,
          workDate: '2026-12-10',
          punchType: 'in',
          newTime: '09:00',
          result: 'normal',
          reason: '员工忘记打卡，核实后补录',
          note: '已核实',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(0);

      const logs = await prisma.punchLog.findMany({
        where: { employeeNo: 'FW003' },
        orderBy: { id: 'asc' },
      });
      expect(logs.length).toBe(2);
      const oldLog = logs.find((l) => l.deviceNo === 'DEV01')!;
      expect(oldLog.status).toBe('ignored');
      expect(oldLog.resultLabel).toBe('打卡无效:此记录已被更新');
      const newLog = logs.find((l) => l.deviceNo === '管理员修改')!;
      expect(newLog).toBeDefined();
      expect(newLog.status).toBe('matched');
      expect(newLog.source).toBe('manual');
      expect(newLog.punchType).toBe('in');
      expect(newLog.resultLabel).toBe('管理员张管理改为正常');
      expect(newLog.locationNote).toBe('已核实');
      expect(newLog.punchTime.getTime()).toBe(
        beijingDateTime(new Date('2026-12-10'), '09:00').getTime(),
      );

      const mod = await prisma.attendancePunchModification.findFirst({
        where: { employeeId: emp3Id },
        orderBy: { id: 'desc' },
      });
      expect(mod).not.toBeNull();
      expect(mod!.operatorId).toBe(adminUserId);
      expect(mod!.operatorName).toBe('张管理');
      expect(mod!.operatorEmployeeId).toBe(adminEmployeeId);
      expect(mod!.reason).toBe('员工忘记打卡，核实后补录');
      expect(mod!.note).toBe('已核实');
      expect(mod!.originalPunchTime).not.toBeNull();

      const daily = await prisma.attendanceDaily.findUnique({
        where: { employeeId_workDate: { employeeId: emp3Id, workDate: new Date('2026-12-10') } },
      });
      expect(daily).not.toBeNull();
      expect(daily!.firstPunch!.getTime()).toBe(
        beijingDateTime(new Date('2026-12-10'), '09:00').getTime(),
      );
      expect(daily!.lateMinutes).toBe(30);
      expect(daily!.status).toBe('late');
    });

    it('GET /attendance/punch/modifications 返回改卡记录', async () => {
      const res = await inject(app, {
        method: 'GET',
        url: `/api/v1/attendance/punch/modifications?employeeId=${emp3Id}&startDate=2026-12-01&endDate=2026-12-31&page=1&pageSize=10`,
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.code).toBe(0);
      expect(body.data.total).toBeGreaterThanOrEqual(1);
      const item = body.data.list[0];
      expect(item.employeeName).toBe('员工丙');
      expect(item.employeeNo).toBe('FW003');
      expect(item.punchType).toBe('in');
      expect(item.result).toBe('normal');
      expect(item.operatorName).toBe('张管理');
      expect(item.reason).toBe('员工忘记打卡，核实后补录');
      expect(item.workDate).toBeDefined();
      expect(item.newPunchTime).toBeDefined();
      expect(item.createdAt).toBeDefined();
    });
  });

  describe('公司考勤报表导出', () => {
    it('GET /attendance/report/company-export 返回包含 4 个 sheet 的 xlsx', async () => {
      const res = await inject(app, {
        method: 'GET',
        url: '/api/v1/attendance/report/company-export?startDate=2026-12-01&endDate=2026-12-18',
        headers: { cookie: adminAuth.cookie, 'x-csrf-token': adminAuth.csrf },
      });
      expect(res.statusCode).toBe(200);
      expect(String(res.headers['content-type'])).toContain(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(String(res.headers['content-disposition'])).toContain(
        encodeURIComponent('考勤报表_2026-12-01_2026-12-18.xlsx'),
      );

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.rawPayload as any);
      expect(wb.worksheets.map((w) => w.name)).toEqual([
        '打卡时间',
        '月度汇总',
        '每日统计',
        '原始记录',
      ]);

      const sheetClock = wb.getWorksheet('打卡时间')!;
      expect(String(sheetClock.getCell(1, 1).value)).toContain(
        '统计日期：2026-12-01 至 2026-12-18',
      );
      const clockTexts: string[] = [];
      sheetClock.eachRow((row) => {
        row.eachCell((cell) => {
          if (cell.value != null) clockTexts.push(String(cell.value));
        });
      });
      expect(clockTexts).toContain('10:00外勤');

      const sheetMonthly = wb.getWorksheet('月度汇总')!;
      const monthlyTexts: string[] = [];
      let emp2Row: ExcelJS.Row | null = null;
      sheetMonthly.eachRow((row) => {
        if (String(row.getCell(1).value) === '员工乙') emp2Row = row;
        row.eachCell((cell) => {
          if (cell.value != null) monthlyTexts.push(String(cell.value));
        });
      });
      expect(monthlyTexts.some((t) => t.includes('出差12-07 08:00到12-08 00:00 1天'))).toBe(true);
      expect(monthlyTexts.some((t) => t.includes('外出12-08 09:00到12-08 18:00 1天'))).toBe(true);
      expect(emp2Row).not.toBeNull();
      expect(Number(emp2Row!.getCell(20).value)).toBe(9);
      expect(Number(emp2Row!.getCell(21).value)).toBe(17);

      const sheetDaily = wb.getWorksheet('每日统计')!;
      let day07Row: ExcelJS.Row | null = null;
      let day08Row: ExcelJS.Row | null = null;
      sheetDaily.eachRow((row) => {
        if (String(row.getCell(1).value) !== '员工乙') return;
        if (String(row.getCell(7).value) === '26-12-07 星期一') day07Row = row;
        if (String(row.getCell(7).value) === '26-12-08 星期二') day08Row = row;
      });
      expect(day07Row).not.toBeNull();
      expect(String(day07Row!.getCell(22).value)).toContain('出差12-07 08:00到12-08 00:00 1天');
      expect(Number(day07Row!.getCell(36).value)).toBe(9);
      expect(day08Row).not.toBeNull();
      expect(String(day08Row!.getCell(22).value)).toContain('外出12-08 09:00到12-08 18:00 1天');
      expect(Number(day08Row!.getCell(37).value)).toBe(9);

      const sheetRaw = wb.getWorksheet('原始记录')!;
      const rawTexts: string[] = [];
      sheetRaw.eachRow((row) => {
        row.eachCell((cell) => {
          if (cell.value != null) rawTexts.push(String(cell.value));
        });
      });
      expect(rawTexts).toContain('管理员张管理改为正常');
      expect(rawTexts).toContain('打卡无效:此记录已被更新');
      expect(rawTexts).toContain('补卡审批通过');
      expect(rawTexts).toContain('管理员修改');
      expect(rawTexts).toContain('补卡审批');
    });
  });
});

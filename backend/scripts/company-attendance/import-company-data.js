/**
 * 公司考勤数据导入脚本
 * 用法（在 backend 目录）：npm run import:company-attendance -- <抽取后的 JSON 路径>
 * 说明：保留 admin/角色权限/系统配置/审批流程模板，清空并重建组织、人员、班次、排班、考勤数据。
 *      不包含模拟管理员改卡；正式数据导入后请通过业务页面或单独脚本处理演示改动。
 */
const { PrismaClient, Prisma } = require('@prisma/client');
const fs = require('fs');
const path = require('path');

const prisma = new PrismaClient();
const inputPath = process.argv[2] || path.join(__dirname, 'company_attendance_data.json');
if (!fs.existsSync(inputPath)) {
  console.error(`找不到输入 JSON：${inputPath}\n请先执行 extract-company-excel.py 生成数据文件。`);
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

const KEEP_TABLES = new Set([
  '_prisma_migrations',
  'users',
  'roles',
  'permissions',
  'role_permissions',
  'user_roles',
  'system_setting',
  'system_setting_history',
  'dict_type',
  'dict_item',
  'approval_workflows',
  'approval_workflow_nodes',
  'approval_comment_templates',
  'role_workflows',
  'attendance_exception_rules',
]);

const utcDate = (s) => new Date(`${s}T00:00:00.000Z`);
const bjDate = (iso) => new Date(iso);
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const trunc = (v, n) => (v == null ? null : String(v).slice(0, n));

async function main() {
  const admin = await prisma.user.findFirst({ where: { username: 'admin' } });
  if (!admin) throw new Error('未找到 admin 超级管理员');
  console.log('keep admin', admin.id, admin.username, admin.realName);

  // 1) 清空除 admin/权限/系统配置/审批流程模板以外的所有数据
  const tables = await prisma.$queryRawUnsafe(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
  );
  const toTruncate = tables
    .map((t) => t.name || t.NAME || t.table_name)
    .filter((n) => n && !KEEP_TABLES.has(n));
  await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=0');
  for (const name of toTruncate) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE \`${name}\``);
  }
  await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=1');
  await prisma.userRole.deleteMany({ where: { userId: { not: admin.id } } });
  await prisma.user.deleteMany({ where: { id: { not: admin.id } } });
  console.log('truncated tables', toTruncate.length, 'kept admin only');

  // 2) 假期类型（10 种，匹配 Excel 请假列）
  const vacationTypeDefs = [
    ['personal', '事假', 'hour', false, 1],
    ['compensatory', '调休', 'hour', true, 2],
    ['sick', '病假', 'hour', true, 3],
    ['annual', '年假', 'day', true, 4],
    ['maternity', '产假', 'day', true, 5],
    ['paternity', '陪产假', 'day', true, 6],
    ['marriage', '婚假', 'day', true, 7],
    ['menstrual', '例假', 'day', true, 8],
    ['bereavement', '丧假', 'day', true, 9],
    ['nursing', '哺乳假', 'hour', true, 10],
  ];
  const vacationTypes = {};
  for (const [code, name, unit, isPaid, sortOrder] of vacationTypeDefs) {
    const vt = await prisma.vacationType.create({
      data: { code, name, unit, isPaid, enabled: true, sortOrder, baseDays: new Prisma.Decimal(0), countsAsCompTime: code === 'compensatory' },
    });
    vacationTypes[name] = vt;
  }
  console.log('vacation types', Object.keys(vacationTypes).length);

  // 3) 部门 / 岗位 / 考勤组
  const deptNames = [...new Set(data.roster.map((e) => trunc(e.departmentName, 50)))];
  const deptMap = {};
  for (const name of deptNames) {
    const d = await prisma.department.create({ data: { name, status: 'active' } });
    deptMap[name] = d.id;
  }
  const positionNames = [...new Set(data.roster.map((e) => e.positionName).filter(Boolean))];
  const posMap = {};
  for (const name of positionNames) {
    const p = await prisma.position.create({ data: { name: trunc(name, 50) } });
    posMap[name] = p.id;
  }
  const groupNames = [...new Set(data.roster.map((e) => trunc(e.groupName || '未加入考勤组', 50)))];
  const groupMap = {};
  let gi = 0;
  for (const name of groupNames) {
    gi++;
    const g = await prisma.attendanceGroup.create({
      data: { code: `G${String(gi).padStart(3, '0')}`, name, status: 'active' },
    });
    groupMap[name] = g.id;
  }
  console.log('org', deptNames.length, 'depts', positionNames.length, 'positions', groupNames.length, 'groups');

  // 4) 班次（Excel 班次模板 + 未排班有打卡自动推断班次）
  const shiftMap = {};
  const palette = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EF4444', '#06B6D4', '#EC4899'];
  let si = 0;
  for (const sh of data.shifts) {
    const created = await prisma.shift.create({
      data: {
        name: trunc(sh.name, 50),
        startTime: sh.startTime,
        endTime: sh.endTime,
        isNextDay: !!sh.isNextDay,
        restDuration: Number(sh.restDuration) || 0,
        isRest: !!sh.isRest,
        useGlobalThreshold: true,
        isActive: true,
        color: palette[si % palette.length],
        description: sh.auto ? '根据未排班打卡时间自动推断的班次' : '从公司考勤报表导入的班次',
      },
    });
    shiftMap[sh.name] = created.id;
    si++;
  }
  console.log('shifts', Object.keys(shiftMap).length);

  // 5) 员工：工号改为 4 位大写字母 + 4 位数字（排除 I/O/0/1），全局唯一
  const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const DIGITS = '23456789';
  const usedNos = new Set();
  const makeEmployeeNo = () => {
    for (;;) {
      let no = '';
      for (let i = 0; i < 4; i++) no += LETTERS[Math.floor(Math.random() * LETTERS.length)];
      for (let i = 0; i < 4; i++) no += DIGITS[Math.floor(Math.random() * DIGITS.length)];
      if (!usedNos.has(no)) { usedNos.add(no); return no; }
    }
  };
  const empKeyToEmp = {};
  const empNoMap = {};
  for (const e of data.roster) {
    const emp = await prisma.employee.create({
      data: {
        employeeNo: makeEmployeeNo(),
        name: trunc(e.name, 50),
        departmentId: deptMap[trunc(e.departmentName, 50)],
        positionId: e.positionName ? posMap[e.positionName] : null,
        attendanceGroupId: groupMap[trunc(e.groupName || '未加入考勤组', 50)],
        hireDate: new Date('2024-01-01T00:00:00.000Z'),
        salary: new Prisma.Decimal(8000),
        status: 'active',
        punchPolicy: 'office',
        remark: e.externalUserId ? `钉钉UserId:${e.externalUserId}` : null,
      },
    });
    empKeyToEmp[e.key] = emp;
    empNoMap[e.key] = emp.employeeNo;
  }
  console.log('employees', Object.keys(empKeyToEmp).length);

  // 6) 排班（按 Excel 每日班次 / 自动推断班次）
  const scheduleRows = [];
  for (const row of data.daily) {
    const emp = empKeyToEmp[row.employeeKey];
    if (!emp) continue;
    const shiftId = shiftMap[row.resolvedShift];
    if (!shiftId) continue;
    scheduleRows.push({
      employeeId: emp.id,
      shiftId,
      workDate: utcDate(row.date),
    });
  }
  for (let i = 0; i < scheduleRows.length; i += 500) {
    await prisma.schedule.createMany({ data: scheduleRows.slice(i, i + 500), skipDuplicates: true });
  }
  const allSchedules = await prisma.schedule.findMany({
    where: { workDate: { gte: utcDate('2026-12-01'), lte: utcDate('2026-12-18') } },
    select: { id: true, employeeId: true, shiftId: true, workDate: true },
  });
  const scheduleMap = new Map();
  for (const sc of allSchedules) {
    scheduleMap.set(`${sc.employeeId}:${sc.workDate.toISOString().slice(0, 10)}`, sc);
  }
  console.log('schedules', scheduleRows.length);

  // 7) 考勤日报（按 Excel 每日统计导入）
  const dailyRows = [];
  const dailyByEmp = new Map();
  for (const row of data.daily) {
    const emp = empKeyToEmp[row.employeeKey];
    if (!emp) continue;
    const date = row.date;
    const shiftId = shiftMap[row.resolvedShift] ?? null;
    const sc = scheduleMap.get(`${emp.id}:${date}`);
    const punchDates = [];
    for (const p of row.punchTimes) {
      let dstr = date;
      let t = p.time.trim();
      if (t.startsWith('次日')) { dstr = new Date(new Date(`${date}T00:00:00.000Z`).getTime() + 86400000).toISOString().slice(0, 10); t = t.replace('次日', '').trim(); }
      if (!/^\d{1,2}:\d{2}$/.test(t)) continue;
      const [hh, mm] = t.split(':').map(Number);
      punchDates.push(new Date(`${dstr}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+08:00`));
    }
    punchDates.sort((a, b) => a.getTime() - b.getTime());
    const firstPunch = punchDates[0] ?? null;
    const lastPunch = punchDates.length ? punchDates[punchDates.length - 1] : null;

    const leaveVals = row.leave || {};
    const hourLeave = ['事假', '调休', '病假', '哺乳假'].reduce((s, k) => s + Number(leaveVals[k] || 0), 0);
    const dayLeave = ['年假', '产假', '陪产假', '婚假', '例假', '丧假'].reduce((s, k) => s + Number(leaveVals[k] || 0), 0);
    const leaveDays = round2(hourLeave / 8 + dayLeave);
    const unpaidLeaveDays = round2(Number(leaveVals['事假'] || 0) / 8);
    const hasOuting = Number(row.outingHours || 0) > 0;
    const hasTrip = Number(row.tripHours || 0) > 0;
    const hasLeave = leaveDays > 0;
    let status = 'normal';
    if (Number(row.absentDays || 0) > 0) status = 'absent';
    else if (hasLeave && Number(row.workDays || 0) === 0 && Number(row.workMinutes || 0) === 0 && !hasOuting && !hasTrip) status = 'leave';
    else if (Number(row.restDays || 0) > 0 && Number(row.workDays || 0) === 0 && Number(row.workMinutes || 0) === 0 && !hasOuting && !hasTrip) status = 'weekend';
    else if (Number(row.lateMinutes || 0) > 0 && Number(row.earlyMinutes || 0) > 0) status = 'late_early';
    else if (Number(row.lateMinutes || 0) > 0) status = 'late';
    else if (Number(row.earlyMinutes || 0) > 0) status = 'early';

    const lateLevel = Number(row.seriousLateCount || 0) > 0 || Number(row.seriousLateMinutes || 0) > 0
      ? 'serious'
      : Number(row.absentLateDays || 0) > 0 ? 'absent_late' : 'normal';

    const overtimeTotalMin = Math.round(Number(row.overtimeTotal || 0) * 60);
    const otWeekdayMin = Math.round((Number(row.compTimeWeekday || 0) + Number(row.overtimePayWeekday || 0)) * 60);
    const otWeekendMin = Math.round((Number(row.compTimeWeekend || 0) + Number(row.overtimePayWeekend || 0)) * 60);
    const otHolidayMin = Math.round((Number(row.compTimeHoliday || 0) + Number(row.overtimePayHoliday || 0)) * 60);

    dailyRows.push({
      employeeId: emp.id,
      workDate: utcDate(date),
      shiftId,
      scheduleId: sc?.id ?? null,
      firstPunch,
      lastPunch,
      punchCount: punchDates.length,
      lateMinutes: Math.round(Number(row.lateMinutes || 0)),
      earlyMinutes: Math.round(Number(row.earlyMinutes || 0)),
      absentMinutes: Math.round(Number(row.absentDays || 0) * 480),
      overtimeMinutes: overtimeTotalMin || otWeekdayMin + otWeekendMin + otHolidayMin,
      overtimeWeekdayMinutes: otWeekdayMin,
      overtimeWeekendMinutes: otWeekendMin,
      overtimeHolidayMinutes: otHolidayMin,
      leaveDays: new Prisma.Decimal(leaveDays),
      unpaidLeaveDays: new Prisma.Decimal(unpaidLeaveDays),
      lateLevel,
      missingIn: Number(row.missingInCount || 0) > 0,
      missingOut: Number(row.missingOutCount || 0) > 0,
      workMinutes: Math.round(Number(row.workMinutes || 0)),
      outingMinutes: Math.round(Number(row.outingHours || 0) * 60),
      tripMinutes: Math.round(Number(row.tripHours || 0) * 60),
      status,
      operatedBy: admin.id,
    });
    if (!dailyByEmp.has(row.employeeKey)) dailyByEmp.set(row.employeeKey, []);
    dailyByEmp.get(row.employeeKey).push(row);
  }
  for (let i = 0; i < dailyRows.length; i += 500) {
    await prisma.attendanceDaily.createMany({ data: dailyRows.slice(i, i + 500), skipDuplicates: true });
  }
  console.log('attendance daily', dailyRows.length);

  // 8) 原始打卡记录
  const punchRows = [];
  const ignoredByKey = new Map();
  for (const r of data.raw) {
    const emp = empKeyToEmp[r.employeeKey];
    if (!emp) continue;
    const deviceNo = trunc(r.device || 'IMPORT', 50);
    const status = r.result.startsWith('打卡无效') ? 'ignored' : 'matched';
    const source = r.result.startsWith('管理员') || (r.device || '').includes('管理员修改')
      ? 'manual'
      : r.result === '补卡审批通过' || (r.device || '').includes('补卡')
        ? 'makeup'
        : 'import';
    let fieldWorkType = null;
    if (r.result.includes('外勤')) fieldWorkType = r.result.includes('出差') ? 'trip' : 'outing';
    else if (r.result.trim() === '外出') fieldWorkType = 'outing';
    else if (r.result.trim() === '出差') fieldWorkType = 'trip';
    const punchTime = bjDate(r.punchTime);
    punchRows.push({
      employeeNo: emp.employeeNo,
      deviceNo,
      punchTime,
      punchType: r.punchType,
      source,
      status,
      locationStatus: fieldWorkType ? 'outside' : null,
      locationNote: trunc(r.note, 200),
      address: trunc(r.address, 255),
      fieldWorkType,
      resultLabel: trunc(r.result, 100),
      rawData: trunc(JSON.stringify({
        scheduledTime: r.scheduledTime,
        abnormalReason: r.abnormalReason || undefined,
        image1: r.image1 || undefined,
        image2: r.image2 || undefined,
        adminNote: r.adminNote || undefined,
      }), 500),
    });
    if (status === 'ignored') {
      const k = `${r.employeeKey}:${r.date}:${r.punchType}`;
      if (!ignoredByKey.has(k)) ignoredByKey.set(k, []);
      ignoredByKey.get(k).push(punchTime);
    }
  }
  for (let i = 0; i < punchRows.length; i += 500) {
    await prisma.punchLog.createMany({ data: punchRows.slice(i, i + 500), skipDuplicates: true });
  }
  console.log('punch logs', punchRows.length);

  // 9) 历史管理员修改记录（来自 Excel 原始记录）
  const nameToEmp = new Map();
  for (const e of data.roster) {
    const emp = empKeyToEmp[e.key];
    if (emp && !nameToEmp.has(e.name)) nameToEmp.set(e.name, emp);
  }
  const modRows = [];
  for (const m of data.adminMods) {
    const emp = empKeyToEmp[m.employeeKey];
    if (!emp) continue;
    const originalList = ignoredByKey.get(`${m.employeeKey}:${m.date}:${m.punchType}`) || [];
    const newTime = bjDate(m.newPunchTime);
    const originalPunchTime = originalList
      .slice()
      .sort((a, b) => Math.abs(a.getTime() - newTime.getTime()) - Math.abs(b.getTime() - newTime.getTime()))[0] ?? null;
    const opEmp = nameToEmp.get(m.operatorName);
    modRows.push({
      employeeId: emp.id,
      workDate: utcDate(m.date),
      punchType: m.punchType,
      originalPunchTime,
      newPunchTime: newTime,
      result: m.result,
      reason: trunc(m.reason, 255),
      note: trunc(m.note, 255),
      operatorId: admin.id,
      operatorName: trunc(m.operatorName || '管理员', 50),
      operatorEmployeeId: opEmp?.id ?? null,
    });
  }
  if (modRows.length) await prisma.attendancePunchModification.createMany({ data: modRows });
  console.log('admin modifications', modRows.length);

  // 10) 外出/出差申请
  const fwRows = data.fieldWorks
    .map((fw) => {
      const emp = empKeyToEmp[fw.employeeKey];
      if (!emp) return null;
      return {
        employeeId: emp.id,
        type: fw.type,
        startTime: bjDate(fw.startTime),
        endTime: bjDate(fw.endTime),
        days: new Prisma.Decimal(fw.days),
        reason: trunc(fw.reason, 255),
        status: 'approved',
        approverId: admin.id,
        approvedAt: new Date(),
        approvalNote: '历史考勤数据导入',
      };
    })
    .filter(Boolean);
  if (fwRows.length) await prisma.attendanceFieldWork.createMany({ data: fwRows });
  console.log('field works', fwRows.length);

  // 11) 请假记录
  const leaveRows = data.leaves
    .map((lv) => {
      const emp = empKeyToEmp[lv.employeeKey];
      const vt = vacationTypes[lv.typeName];
      if (!emp || !vt) return null;
      return {
        employeeId: emp.id,
        vacationTypeId: vt.id,
        startDate: utcDate(lv.startDate),
        endDate: utcDate(lv.endDate),
        days: new Prisma.Decimal(round2(lv.days)),
        month: null,
        reason: trunc(lv.reason, 255),
        status: 'approved',
        approverId: admin.id,
        approvedAt: new Date(),
        approvalNote: '历史考勤数据导入',
      };
    })
    .filter(Boolean);
  if (leaveRows.length) await prisma.leaveRecord.createMany({ data: leaveRows });
  console.log('leave records', leaveRows.length);

  // 12) 加班记录
  const otRows = data.overtimes
    .map((ot) => {
      const emp = empKeyToEmp[ot.employeeKey];
      if (!emp) return null;
      return {
        employeeId: emp.id,
        overtimeDate: utcDate(ot.overtimeDate),
        startTime: bjDate(ot.startTime),
        endTime: bjDate(ot.endTime),
        hours: new Prisma.Decimal(round2(ot.hours)),
        compensation: ot.compensation,
        reason: trunc(ot.reason, 500),
        status: 'approved',
        approverId: admin.id,
        approvedAt: new Date(),
        approvalNote: '历史考勤数据导入',
      };
    })
    .filter(Boolean);
  if (otRows.length) await prisma.overtimeRecord.createMany({ data: otRows });
  console.log('overtime records', otRows.length);

  // 13) 补卡记录
  const makeupRows = data.makeups
    .map((mk) => {
      const emp = empKeyToEmp[mk.employeeKey];
      if (!emp) return null;
      return {
        employeeId: emp.id,
        punchDate: utcDate(mk.punchDate),
        punchType: mk.punchType,
        makeupTime: bjDate(mk.makeupTime),
        reason: trunc(mk.reason, 500),
        status: 'approved',
        approverId: admin.id,
        approvedAt: new Date(),
        approvalNote: '历史考勤数据导入',
      };
    })
    .filter(Boolean);
  if (makeupRows.length) await prisma.punchMakeup.createMany({ data: makeupRows });
  console.log('makeups', makeupRows.length);

  // 14) 月度汇总（2026-12）
  const month = '2026-12';
  const leaveMeta = [
    ['事假', 'hour'], ['调休', 'hour'], ['病假', 'hour'], ['年假', 'day'],
    ['产假', 'day'], ['陪产假', 'day'], ['婚假', 'day'], ['例假', 'day'], ['丧假', 'day'], ['哺乳假', 'hour'],
  ];
  let monthlyCount = 0;
  let leaveDetailCount = 0;
  for (const e of data.roster) {
    const emp = empKeyToEmp[e.key];
    if (!emp) continue;
    const m = e.monthly;
    const empDailies = dailyByEmp.get(e.key) || [];
    const shouldWorkDays = empDailies.filter((r) => r.resolvedShift && r.resolvedShift !== '休息').length;
    const attendanceRate = shouldWorkDays > 0 ? round2((m.workDays / shouldWorkDays) * 100) : 0;
    const leaveMinutes = Math.round(
      ['事假', '调休', '病假', '哺乳假'].reduce((s, k) => s + Number(m.leave[k] || 0) * 60, 0) +
      ['年假', '产假', '陪产假', '婚假', '例假', '丧假'].reduce((s, k) => s + Number(m.leave[k] || 0) * 480, 0),
    );
    const unpaidLeaveMinutes = Math.round(Number(m.leave['事假'] || 0) * 60);
    const monthly = await prisma.attendanceMonthly.create({
      data: {
        employeeId: emp.id,
        month,
        workDays: new Prisma.Decimal(m.workDays),
        shouldWorkDays: new Prisma.Decimal(shouldWorkDays),
        attendanceRate: new Prisma.Decimal(attendanceRate),
        lateToAbsentDays: new Prisma.Decimal(0),
        restDays: new Prisma.Decimal(m.restDays),
        workMinutes: Math.round(m.workMinutes),
        lateCount: m.lateCount,
        seriousLateCount: m.seriousLateCount,
        seriousLateMinutes: m.seriousLateMinutes,
        absentLateCount: m.absentLateCount,
        earlyCount: m.earlyCount,
        missingInCount: m.missingInCount,
        missingOutCount: m.missingOutCount,
        totalLateMinutes: m.totalLateMinutes,
        totalEarlyMinutes: m.totalEarlyMinutes,
        absentDays: new Prisma.Decimal(m.absentDays),
        outingHours: new Prisma.Decimal(m.outingHours),
        tripHours: new Prisma.Decimal(m.tripHours),
        leaveMinutes,
        unpaidLeaveMinutes,
        overtimeHours: new Prisma.Decimal(m.overtimeTotal),
        compTimeWeekdayHours: new Prisma.Decimal(m.compTimeWeekday),
        compTimeWeekendHours: new Prisma.Decimal(m.compTimeWeekend),
        compTimeHolidayHours: new Prisma.Decimal(m.compTimeHoliday),
        overtimePayWeekdayHours: new Prisma.Decimal(m.overtimePayWeekday),
        overtimePayWeekendHours: new Prisma.Decimal(m.overtimePayWeekend),
        overtimePayHolidayHours: new Prisma.Decimal(m.overtimePayHoliday),
        status: 'draft',
      },
    });
    monthlyCount++;
    for (const [name, unit] of leaveMeta) {
      const val = Number(m.leave[name] || 0);
      if (!val) continue;
      const vt = vacationTypes[name];
      const minutes = unit === 'hour' ? Math.round(val * 60) : Math.round(val * 480);
      await prisma.attendanceMonthlyLeaveDetail.create({
        data: {
          employeeId: emp.id,
          monthlyId: monthly.id,
          month,
          vacationTypeId: vt.id,
          vacationTypeCode: vt.code,
          vacationTypeName: vt.name,
          minutes,
          days: new Prisma.Decimal(round2(minutes / 480)),
          unit,
          unpaidMinutes: name === '事假' ? minutes : 0,
        },
      });
      leaveDetailCount++;
    }
  }
  console.log('monthly', monthlyCount, 'leave details', leaveDetailCount);

  // 15) 公司名称等系统配置
  for (const key of ['company.name', 'company_name', 'system.companyName']) {
    await prisma.systemSetting.upsert({
      where: { key },
      create: { group: 'system', key, value: '河北雷犀电子商务有限公司', isPublic: true },
      update: { value: '河北雷犀电子商务有限公司' },
    });
  }

  console.log('IMPORT DONE');
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });

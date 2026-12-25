import { Injectable, BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { applyExcelWatermark } from '../common/export-watermark.util';
import { PrismaService } from '../prisma/prisma.service';
import { DataScopeService } from '../common/data-scope.service';
import { ERROR_CODES } from '../common/error-codes';
import {
  beijingBusinessDate,
  beijingDateTime,
  beijingDateTimeStr,
} from '../common/date.util';
import { round2 } from '../common/money.util';
import { buildMonthly, type DailyRecord } from './engine/monthly-engine';
import {
  splitOvertimeByCompensation,
  type OvertimeBucketRecord,
} from './engine/overtime-compensation';
import { resolveDayType, type HolidayDayType } from './engine/workday-calendar';
import { loadHolidayCalendar } from './holiday-calendar';
import { Prisma } from '@prisma/client';

const DAY_MS = 86_400_000;

/** 单次公司考勤报表最大导出天数，防止整年导出占满内存 */
const MAX_COMPANY_EXPORT_DAYS = 92;
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

const DAILY_STATUS_TEXT: Record<string, string> = {
  normal: '正常',
  late: '迟到',
  early: '早退',
  late_early: '迟到/早退',
  absent: '旷工',
  half_absent: '旷工半天',
  abnormal: '异常',
  makeup: '补卡',
  holiday: '节假日',
  leave: '请假',
  weekend: '休息',
};

const LEAVE_COLUMNS = [
  { key: '事假', label: '事假(小时)', unit: 'hour' },
  { key: '调休', label: '调休(小时)', unit: 'hour' },
  { key: '病假', label: '病假(小时)', unit: 'hour' },
  { key: '年假', label: '年假(天)', unit: 'day' },
  { key: '产假', label: '产假(天)', unit: 'day' },
  { key: '陪产假', label: '陪产假(天)', unit: 'day' },
  { key: '婚假', label: '婚假(天)', unit: 'day' },
  { key: '例假', label: '例假(天)', unit: 'day' },
  { key: '丧假', label: '丧假(天)', unit: 'day' },
  { key: '哺乳假', label: '哺乳假(小时)', unit: 'hour' },
];

type CellTone =
  | 'green'
  | 'orange'
  | 'purple'
  | 'red'
  | 'deepRed'
  | 'blue'
  | 'teal'
  | 'yellow'
  | 'lavender'
  | 'gray';

/** 报表状态配色：浅底 + 深色字，打印和屏幕查看都清晰 */
const TONE_STYLES: Record<CellTone, { bg: string; font: string }> = {
  green: { bg: 'FFE8F7EE', font: 'FF166534' },
  orange: { bg: 'FFFFF0D9', font: 'FF9A4A00' },
  purple: { bg: 'FFEDE7FF', font: 'FF5B21B6' },
  red: { bg: 'FFFDE2E2', font: 'FFB91C1C' },
  deepRed: { bg: 'FFF8C9C9', font: 'FF7F1D1D' },
  blue: { bg: 'FFE3F2FD', font: 'FF1D4ED8' },
  teal: { bg: 'FFE0F7F4', font: 'FF0F766E' },
  yellow: { bg: 'FFFFF7D6', font: 'FF854D0E' },
  lavender: { bg: 'FFEFE8FF', font: 'FF6D28D9' },
  gray: { bg: 'FFF2F2F2', font: 'FF6B7280' },
};

function toneForResultText(text: unknown): CellTone | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (t.includes('打卡无效')) return 'gray';
  if (t.includes('旷工')) return 'deepRed';
  if (t.includes('缺卡') || t.includes('未打卡')) return 'red';
  if (t.includes('迟到') && t.includes('早退')) return 'orange';
  if (t.includes('迟到')) return 'orange';
  if (t.includes('早退')) return 'purple';
  if (t.includes('管理员')) return 'lavender';
  if (t.includes('补卡')) return 'yellow';
  if (t.includes('请假')) return 'blue';
  if (t.includes('出差') || t.includes('外出') || t.includes('外勤')) return 'teal';
  if (t.includes('异常')) return 'red';
  if (t.includes('休息') || t.includes('节假日')) return 'gray';
  if (t.includes('正常')) return 'green';
  return null;
}

function hhmm(date: Date): string {
  return beijingDateTimeStr(date).slice(11, 16);
}

function ymdhm(date: Date): string {
  return beijingDateTimeStr(date).slice(0, 16);
}

function mmddhm(date: Date): string {
  return beijingDateTimeStr(date).slice(5, 16);
}

function dateLabel(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  return `${date.slice(2)} 星期${WEEKDAYS[d.getUTCDay()]}`;
}

function dayHeaderLabel(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  const dow = d.getUTCDay();
  if (dow === 0) return '日';
  if (dow === 6) return '六';
  return String(d.getUTCDate());
}

function fieldWorkText(fw: any): string {
  const label = fw.type === 'trip' ? '出差' : '外出';
  return `${label}${mmddhm(fw.startTime)}到${mmddhm(fw.endTime)} ${Number(fw.days)}天`;
}

/** 申请时间区间是否覆盖某个北京业务日（[startTime, endTime) 与当日 [00:00,24:00) 重叠） */
function coversDate(fw: any, date: string): boolean {
  const dayStartUtc = new Date(`${date}T00:00:00.000Z`);
  const start = new Date(dayStartUtc.getTime() - 8 * 3600 * 1000);
  const end = new Date(start.getTime() + DAY_MS);
  return fw.startTime < end && fw.endTime > start;
}

function userDisplayId(emp: any): string {
  if (emp.userId != null) return String(emp.userId);
  const m = String(emp.remark ?? '').match(/钉钉UserId:([^\s;]+)/);
  return m ? m[1] : '';
}

@Injectable()
export class AttendanceReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
  ) {}

  async exportCompanyAttendance(params: {
    startDate: string;
    endDate: string;
    departmentId?: number;
    userId: number;
  }): Promise<Buffer> {
    const { startDate, endDate, departmentId, userId } = params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(endDate ?? '')) {
      throw new BadRequestException({
        code: ERROR_CODES.REPORT_PARAM_MISSING,
        message: '请提供正确的开始/结束日期（YYYY-MM-DD）',
      });
    }
    const rangeStart = new Date(startDate);
    const rangeEnd = new Date(endDate);
    if (rangeStart.getTime() > rangeEnd.getTime()) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '开始日期不能晚于结束日期',
      });
    }
    const exportDays = Math.floor((rangeEnd.getTime() - rangeStart.getTime()) / DAY_MS) + 1;
    if (exportDays > MAX_COMPANY_EXPORT_DAYS) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: `导出时间跨度不能超过 ${MAX_COMPANY_EXPORT_DAYS} 天，请分段导出`,
      });
    }

    const dates: string[] = [];
    for (let cursor = new Date(rangeStart); cursor <= rangeEnd; cursor = new Date(cursor.getTime() + DAY_MS)) {
      dates.push(cursor.toISOString().slice(0, 10));
    }

    const scope = await this.dataScope.visibleScope(userId);
    const empWhere: Prisma.EmployeeWhereInput = {};
    const empAnd: Prisma.EmployeeWhereInput[] = [];
    if (scope.selfEmployeeId) {
      empWhere.id = scope.selfEmployeeId;
    } else if (!scope.all) {
      empWhere.departmentId = { in: scope.ids };
    }
    if (departmentId) {
      if (!scope.all) empAnd.push({ departmentId });
      else empWhere.departmentId = departmentId;
    }
    if (empAnd.length) empWhere.AND = empAnd;

    const employees = await this.prisma.employee.findMany({
      where: empWhere,
      include: {
        department: { select: { name: true } },
        position: { select: { name: true } },
        attendanceGroup: { select: { name: true } },
      },
      orderBy: [{ employeeNo: 'asc' }],
    });

    const employeeIds = employees.map((e) => e.id);
    const employeeNos = employees.map((e) => e.employeeNo);

    const punchStart = beijingDateTime(rangeStart, '00:00');
    const punchEnd = beijingDateTime(rangeEnd, '00:00', 1);

    const [
      punchLogs,
      dailies,
      schedules,
      fieldWorks,
      modifications,
      leaves,
      overtimes,
      calendar,
    ] = employeeIds.length
      ? await Promise.all([
          this.prisma.punchLog.findMany({
            where: {
              employeeNo: { in: employeeNos },
              punchTime: { gte: punchStart, lt: punchEnd },
            },
            orderBy: [{ punchTime: 'asc' }, { id: 'asc' }],
          }),
          this.prisma.attendanceDaily.findMany({
            where: {
              employeeId: { in: employeeIds },
              workDate: { gte: rangeStart, lte: rangeEnd },
            },
            include: {
              shift: {
                select: { id: true, name: true, startTime: true, endTime: true, isNextDay: true, isRest: true },
              },
            },
            orderBy: [{ employeeId: 'asc' }, { workDate: 'asc' }],
          }),
          this.prisma.schedule.findMany({
            where: {
              employeeId: { in: employeeIds },
              workDate: { gte: rangeStart, lte: rangeEnd },
            },
            include: {
              shift: {
                select: { id: true, name: true, startTime: true, endTime: true, isNextDay: true, isRest: true },
              },
            },
          }),
          this.prisma.attendanceFieldWork.findMany({
            where: {
              employeeId: { in: employeeIds },
              status: 'approved',
              type: { in: ['outing', 'trip'] },
              startTime: { lt: punchEnd },
              endTime: { gt: punchStart },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          }),
          this.prisma.attendancePunchModification.findMany({
            where: {
              employeeId: { in: employeeIds },
              workDate: { gte: rangeStart, lte: rangeEnd },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          }),
          this.prisma.leaveRecord.findMany({
            where: {
              employeeId: { in: employeeIds },
              status: 'approved',
              startDate: { lte: rangeEnd },
              endDate: { gte: rangeStart },
            },
            include: { vacationType: { select: { name: true, code: true, unit: true } } },
          }),
          this.prisma.overtimeRecord.findMany({
            where: {
              employeeId: { in: employeeIds },
              status: 'approved',
              overtimeDate: { gte: rangeStart, lte: rangeEnd },
            },
          }),
          loadHolidayCalendar(this.prisma, rangeStart, rangeEnd),
        ])
      : [[], [], [], [], [], [], [], new Map<string, HolidayDayType>()];

    const empById = new Map(employees.map((e) => [e.id, e]));
    const empByNo = new Map(employees.map((e) => [e.employeeNo, e]));
    const empOrderByNo = new Map<string, number>();
    employees.forEach((e, idx) => empOrderByNo.set(e.employeeNo, idx));

    // 索引：打卡按 工号+北京业务日
    const punchesByEmpDate = new Map<string, any[]>();
    for (const p of punchLogs as any[]) {
      const date = beijingBusinessDate(p.punchTime).toISOString().slice(0, 10);
      const key = `${p.employeeNo}:${date}`;
      const list = punchesByEmpDate.get(key) ?? [];
      list.push(p);
      punchesByEmpDate.set(key, list);
    }
    const dailyByEmpDate = new Map<string, any>();
    for (const d of dailies as any[]) {
      dailyByEmpDate.set(`${d.employeeId}:${d.workDate.toISOString().slice(0, 10)}`, d);
    }
    const scheduleByEmpDate = new Map<string, any>();
    for (const s of schedules as any[]) {
      scheduleByEmpDate.set(`${s.employeeId}:${s.workDate.toISOString().slice(0, 10)}`, s);
    }
    const fieldWorksByEmp = new Map<number, any[]>();
    for (const fw of fieldWorks as any[]) {
      const list = fieldWorksByEmp.get(fw.employeeId) ?? [];
      list.push(fw);
      fieldWorksByEmp.set(fw.employeeId, list);
    }
    const modsByEmpDate = new Map<string, any[]>();
    for (const m of modifications as any[]) {
      const key = `${m.employeeId}:${m.workDate.toISOString().slice(0, 10)}`;
      const list = modsByEmpDate.get(key) ?? [];
      list.push(m);
      modsByEmpDate.set(key, list);
    }
    const leavesByEmp = new Map<number, any[]>();
    for (const l of leaves as any[]) {
      const list = leavesByEmp.get(l.employeeId) ?? [];
      list.push(l);
      leavesByEmp.set(l.employeeId, list);
    }
    const overtimesByEmpDate = new Map<string, any[]>();
    for (const o of overtimes as any[]) {
      const key = `${o.employeeId}:${o.overtimeDate.toISOString().slice(0, 10)}`;
      const list = overtimesByEmpDate.get(key) ?? [];
      list.push(o);
      overtimesByEmpDate.set(key, list);
    }

    const fieldWorksForDate = (empId: number, date: string) =>
      (fieldWorksByEmp.get(empId) ?? []).filter((fw) => coversDate(fw, date));

    const leaveShareOnDate = (leave: any, date: string): number => {
      const start = leave.startDate.toISOString().slice(0, 10);
      const end = leave.endDate.toISOString().slice(0, 10);
      if (date < start || date > end) return 0;
      const totalDays = Math.round((new Date(end).getTime() - new Date(start).getTime()) / DAY_MS) + 1;
      const days = Number(leave.days) || 0;
      return totalDays <= 1 ? days : days / totalDays;
    };

    const leaveTypeIndex = (name: string): number => {
      const clean = (name ?? '').trim();
      for (let i = 0; i < LEAVE_COLUMNS.length; i++) {
        if (clean.includes(LEAVE_COLUMNS[i].key)) return i;
      }
      return -1;
    };

    // 反向 map：员工 id → employeeNo（避免每次查找）
    const empNoById = new Map<number, string>();
    for (const e of employees) empNoById.set(e.id, e.employeeNo);

    const buildDayResultText = (empId: number, date: string): string => {
      const parts: string[] = [];
      const daily = dailyByEmpDate.get(`${empId}:${date}`);
      const fwsForDay = fieldWorksForDate(empId, date);
      if (daily) {
        const hasMissing = !!(daily.missingIn || daily.missingOut);
        if (daily.missingIn) parts.push('上班缺卡');
        if (daily.missingOut) parts.push('下班缺卡');
        const statusText = DAILY_STATUS_TEXT[daily.status] ?? daily.status;
        const skipNormalForFieldWork =
          fwsForDay.length > 0 &&
          ['normal', 'weekend', 'holiday'].includes(daily.status) &&
          !hasMissing;
        if (statusText && !(hasMissing && ['normal', 'abnormal'].includes(daily.status)) && !skipNormalForFieldWork) {
          parts.push(statusText);
        }
      }
      for (const fw of fwsForDay) {
        parts.push(fieldWorkText(fw));
      }
      const punches =
        punchesByEmpDate.get(`${empNoById.get(empId) ?? ''}:${date}`) ?? [];
      const labels = new Set<string>();
      for (const p of punches) {
        const label = p.resultLabel as string | null;
        if (!label) continue;
        if (label.includes('补卡审批通过') || label.startsWith('管理员')) labels.add(label);
      }
      for (const label of labels) parts.push(label);
      return parts.join(',');
    };

    const wb = new ExcelJS.Workbook();
    wb.creator = '雷犀考勤系统';
    const generatedAt = beijingDateTimeStr(new Date()).slice(0, 16);

    // =================================================================
    // Sheet 1 打卡时间
    // =================================================================
    const sheetClock = wb.addWorksheet('打卡时间');
    const clockFixed = ['姓名', '考勤组', '部门', '工号', '职位', 'UserId'];
    const clockTotalCols = clockFixed.length + dates.length;
    sheetClock.addRow([`打卡时间 统计日期：${startDate} 至 ${endDate}`]);
    sheetClock.addRow([`报表生成时间：${generatedAt}`]);
    const clockHeaderRow = sheetClock.addRow([...clockFixed, '打卡时间']);
    const clockDayRow = sheetClock.addRow([...Array(clockFixed.length).fill(''), ...dates.map(dayHeaderLabel)]);
    for (const emp of employees as any[]) {
      const row = sheetClock.addRow([
        emp.name,
        emp.attendanceGroup?.name ?? '',
        emp.department?.name ?? '',
        emp.employeeNo,
        emp.position?.name ?? '',
        userDisplayId(emp),
      ]);
      for (const date of dates) {
        const punches = punchesByEmpDate.get(`${emp.employeeNo}:${date}`) ?? [];
        const text = punches
          .map((p) => {
            const label = p.resultLabel as string | null;
            const isField =
              p.fieldWorkType === 'outing' ||
              p.fieldWorkType === 'trip' ||
              (label ?? '').includes('外勤') ||
              (label ?? '').includes('出差');
            return `${hhmm(p.punchTime)}${isField ? '外勤' : ''}`;
          })
          .join('\n');
        const clockCell = row.getCell(clockFixed.length + 1 + dates.indexOf(date));
        clockCell.value = text;
        if (text.includes('外勤')) this.paintCell(clockCell, 'teal');
      }
    }
    this.mergeTitle(sheetClock, clockTotalCols);
    sheetClock.mergeCells(3, clockFixed.length + 1, 3, clockTotalCols);
    sheetClock.getCell(3, clockFixed.length + 1).value = '打卡时间';
    this.styleSheet(sheetClock, {
      headerRows: [3, 4],
      freezeRow: 4,
      rowHeight: 38,
      widths: [
        { w: 12 },
        { w: 14 },
        { w: 18 },
        { w: 12 },
        { w: 14 },
        { w: 18 },
        ...dates.map(() => ({ w: 12 })),
      ],
    });

    // =================================================================
    // Sheet 2 月度汇总
    // =================================================================
    const sheetMonthly = wb.addWorksheet('月度汇总');
    const monthlyFixedCount = 38;
    const monthlyTotalCols = monthlyFixedCount + dates.length;
    sheetMonthly.addRow([`月度汇总 统计日期：${startDate} 至 ${endDate}`]);
    sheetMonthly.addRow([`报表生成时间：${generatedAt}`]);
    const monthlyHeaderTop: any[] = [
      '姓名', '考勤组', '部门', '工号', '职位', 'UserId',
      '出勤天数', '休息天数', '工作时长', '迟到次数', '迟到时长',
      '严重迟到次数', '严重迟到时长', '旷工迟到次数', '早退次数', '早退时长',
      '上班缺卡次数', '下班缺卡次数', '旷工天数', '出差时长', '外出时长',
      '请假',
      ...Array(9).fill(null),
      '加班总时长',
      '加班时长（转调休）', null, null,
      '加班时长（转加班费）', null, null,
      '考勤结果',
      ...Array(Math.max(0, dates.length - 1)).fill(null),
    ];
    const monthlyHeaderSub: any[] = [
      ...Array(21).fill(null),
      ...LEAVE_COLUMNS.map((c) => c.label),
      null,
      '工作日（转调休）', '休息日（转调休）', '节假日（转调休）',
      '工作日（转加班费）', '休息日（转加班费）', '节假日（转加班费）',
      ...dates.map((d) => String(new Date(`${d}T00:00:00.000Z`).getUTCDate())),
    ];
    sheetMonthly.addRow(monthlyHeaderTop);
    sheetMonthly.addRow(monthlyHeaderSub);
    // 合并表头
    for (let c = 1; c <= 21; c++) sheetMonthly.mergeCells(3, c, 4, c);
    sheetMonthly.mergeCells(3, 22, 3, 31);
    sheetMonthly.mergeCells(3, 32, 4, 32);
    sheetMonthly.mergeCells(3, 33, 3, 35);
    sheetMonthly.mergeCells(3, 36, 3, 38);
    sheetMonthly.mergeCells(3, 39, 3, monthlyTotalCols);

    for (const emp of employees as any[]) {
      const empId = emp.id;
      const empDailies = (dailies as any[]).filter((d) => d.employeeId === empId);
      const dailyRecords: DailyRecord[] = empDailies.map((d) => ({
        workDate: d.workDate.toISOString().slice(0, 10),
        status: d.status as DailyRecord['status'],
        lateMinutes: d.lateMinutes,
        earlyMinutes: d.earlyMinutes,
        leaveMinutes: Math.round(Number(d.leaveDays ?? 0) * 480),
        unpaidLeaveMinutes: Math.round(Number(d.unpaidLeaveDays ?? 0) * 480),
        workMinutes: d.workMinutes,
        lateLevel: d.lateLevel,
        missingIn: d.missingIn,
        missingOut: d.missingOut,
      }));
      // 加班分桶
      const otRecords = (overtimes as any[]).filter((o) => o.employeeId === empId);
      const otBuckets: OvertimeBucketRecord[] = otRecords.map((o) => {
        const dayType = resolveDayType(o.overtimeDate, calendar as Map<string, HolidayDayType>);
        return {
          compensation: o.compensation,
          hours: Number(o.hours),
          dayType: dayType === 'weekend' ? 'weekend' : dayType === 'holiday' ? 'holiday' : 'weekday',
        };
      });
      const otSplit = splitOvertimeByCompensation(otBuckets);
      const otWeekday = round2(
        otSplit.compTimeWeekdayHours + otSplit.overtimePayWeekdayHours + otSplit.pendingWeekdayHours,
      );
      const otWeekend = round2(
        otSplit.compTimeWeekendHours + otSplit.overtimePayWeekendHours + otSplit.pendingWeekendHours,
      );
      const otHoliday = round2(
        otSplit.compTimeHolidayHours + otSplit.overtimePayHolidayHours + otSplit.pendingHolidayHours,
      );
      const otTotal = round2(otWeekday + otWeekend + otHoliday);
      const metrics = buildMonthly(dailyRecords, {
        overtimeHours: { weekday: otWeekday, weekend: otWeekend, holiday: otHoliday },
      });

      const tripHours = round2(
        empDailies.reduce((sum, d) => sum + (d.tripMinutes ?? 0), 0) / 60,
      );
      const outingHours = round2(
        empDailies.reduce((sum, d) => sum + (d.outingMinutes ?? 0), 0) / 60,
      );

      // 请假分桶（按覆盖天数折算到统计区间）
      const leaveTotals = Array(LEAVE_COLUMNS.length).fill(0) as number[];
      for (const leave of (leaves as any[]).filter((l) => l.employeeId === empId)) {
        const idx = leaveTypeIndex(leave.vacationType?.name ?? '');
        if (idx < 0) continue;
        let sum = 0;
        for (const date of dates) sum += leaveShareOnDate(leave, date);
        if (sum <= 0) continue;
        const col = LEAVE_COLUMNS[idx];
        leaveTotals[idx] += col.unit === 'hour' ? sum * 8 : sum;
      }

      const row = sheetMonthly.addRow([
        emp.name,
        emp.attendanceGroup?.name ?? '',
        emp.department?.name ?? '',
        emp.employeeNo,
        emp.position?.name ?? '',
        userDisplayId(emp),
        metrics.workDays,
        metrics.restDays,
        metrics.workMinutes,
        metrics.lateCount || '',
        metrics.totalLateMinutes || '',
        metrics.seriousLateCount || '',
        metrics.seriousLateMinutes || '',
        metrics.absentLateCount || '',
        metrics.earlyCount || '',
        metrics.totalEarlyMinutes || '',
        metrics.missingInCount || '',
        metrics.missingOutCount || '',
        Number(metrics.absentDays) || '',
        tripHours || '',
        outingHours || '',
        ...leaveTotals.map((v) => (v ? round2(v) : '')),
        otTotal || '',
        otSplit.compTimeWeekdayHours || '',
        otSplit.compTimeWeekendHours || '',
        otSplit.compTimeHolidayHours || '',
        otSplit.overtimePayWeekdayHours || '',
        otSplit.overtimePayWeekendHours || '',
        otSplit.overtimePayHolidayHours || '',
        ...dates.map((date) => buildDayResultText(empId, date)),
      ]);
      // 指标与逐日考勤结果着色：迟到橙、早退紫、缺卡/旷工红、外出/出差青、请假蓝、加班黄
      this.paintMetric(row.getCell(7), 'green');
      this.paintMetric(row.getCell(8), 'gray');
      for (const c of [10, 11, 12, 13]) this.paintMetric(row.getCell(c), 'orange');
      this.paintMetric(row.getCell(14), 'deepRed');
      for (const c of [15, 16]) this.paintMetric(row.getCell(c), 'purple');
      for (const c of [17, 18]) this.paintMetric(row.getCell(c), 'red');
      this.paintMetric(row.getCell(19), 'deepRed');
      for (const c of [20, 21]) this.paintMetric(row.getCell(c), 'teal');
      for (let c = 22; c <= 31; c++) this.paintMetric(row.getCell(c), 'blue');
      for (let c = 32; c <= 38; c++) this.paintMetric(row.getCell(c), 'yellow');
      for (let c = 39; c <= monthlyTotalCols; c++) this.paintByText(row.getCell(c), row.getCell(c).value);
    }
    this.mergeTitle(sheetMonthly, monthlyTotalCols);
    this.styleSheet(sheetMonthly, {
      headerRows: [3, 4],
      freezeRow: 4,
      rowHeight: 30,
      widths: [
        { w: 12 }, { w: 14 }, { w: 18 }, { w: 12 }, { w: 14 }, { w: 18 },
        { w: 10 }, { w: 10 }, { w: 10 }, { w: 10 }, { w: 10 },
        { w: 12 }, { w: 12 }, { w: 12 }, { w: 10 }, { w: 10 },
        { w: 12 }, { w: 12 }, { w: 10 }, { w: 10 }, { w: 10 },
        ...LEAVE_COLUMNS.map(() => ({ w: 12 })),
        { w: 12 }, { w: 14 }, { w: 14 }, { w: 14 },
        { w: 14 }, { w: 14 }, { w: 14 },
        ...dates.map(() => ({ w: 22 })),
      ],
    });

    // =================================================================
    // Sheet 3 每日统计
    // =================================================================
    const sheetDaily = wb.addWorksheet('每日统计');
    const dailyTotalCols = 54;
    sheetDaily.addRow([`每日统计 统计日期：${startDate} 至 ${endDate}`]);
    sheetDaily.addRow([`报表生成时间：${generatedAt}`]);
    const dailyHeaderTop: any[] = [
      '姓名', '考勤组', '部门', '工号', '职位', 'UserId',
      '日期', 'workDate', '班次',
      '上班1打卡时间', '上班1打卡结果', '下班1打卡时间', '下班1打卡结果',
      '上班2打卡时间', '上班2打卡结果', '下班2打卡时间', '下班2打卡结果',
      '上班3打卡时间', '上班3打卡结果', '下班3打卡时间', '下班3打卡结果',
      '关联的审批单',
      '出勤天数', '休息天数', '工作时长', '迟到次数', '迟到时长',
      '严重迟到次数', '严重迟到时长', '旷工迟到天数', '早退次数', '早退时长',
      '上班缺卡次数', '下班缺卡次数', '旷工天数', '出差时长', '外出时长',
      '请假',
      ...Array(9).fill(null),
      '加班总时长',
      '加班时长（转调休）', null, null,
      '加班时长（转加班费）', null, null,
    ];
    const dailyHeaderSub: any[] = [
      ...Array(37).fill(null),
      ...LEAVE_COLUMNS.map((c) => c.label),
      null,
      '工作日（转调休）', '休息日（转调休）', '节假日（转调休）',
      '工作日（转加班费）', '休息日（转加班费）', '节假日（转加班费）',
    ];
    sheetDaily.addRow(dailyHeaderTop);
    sheetDaily.addRow(dailyHeaderSub);
    for (let c = 1; c <= 37; c++) sheetDaily.mergeCells(3, c, 4, c);
    sheetDaily.mergeCells(3, 38, 3, 47);
    sheetDaily.mergeCells(3, 48, 4, 48);
    sheetDaily.mergeCells(3, 49, 3, 51);
    sheetDaily.mergeCells(3, 52, 3, 54);

    for (const emp of employees as any[]) {
      const empId = emp.id;
      for (const date of dates) {
        const key = `${empId}:${date}`;
        const daily = dailyByEmpDate.get(key);
        const schedule = scheduleByEmpDate.get(key);
        const shift = daily?.shift ?? schedule?.shift ?? null;
        const fws = fieldWorksForDate(empId, date);
        const punches = (punchesByEmpDate.get(`${emp.employeeNo}:${date}`) ?? []).filter(
          (p) => p.status !== 'ignored',
        );
        const slots: Array<{ time: string; result: string }> = [];
        for (const p of punches.slice(0, 6)) {
          const pDate = beijingBusinessDate(p.punchTime).toISOString().slice(0, 10);
          const timeText = `${pDate > date ? '次日 ' : ''}${hhmm(p.punchTime)}`;
          const result =
            p.resultLabel ||
            (p.status === 'matched' ? '正常' : p.status === 'abnormal' ? '异常' : '');
          slots.push({ time: timeText, result });
        }
        // 无打卡时按班次展示缺卡；被外勤审批覆盖时展示外勤结果
        const inResult = slots[0]?.result ?? (fws.length ? (fws[0].type === 'trip' ? '出差' : '外出') : schedule && !shift?.isRest ? '缺卡' : '');
        const outResult = slots[1]?.result ?? (fws.length ? (fws[0].type === 'trip' ? '出差' : '外出') : schedule && !shift?.isRest ? '缺卡' : '');

        const shiftText = shift
          ? (shift.name.includes(shift.startTime) && shift.name.includes(shift.endTime)
              ? shift.name
              : `${shift.name} ${shift.startTime}-${shift.isNextDay ? '次日' : ''}${shift.endTime}`)
          : '';

        // 关联的审批单
        const related: string[] = [];
        for (const fw of fws) related.push(fieldWorkText(fw));
        for (const leave of (leaves as any[]).filter((l) => l.employeeId === empId)) {
          const share = leaveShareOnDate(leave, date);
          if (share > 0) {
            related.push(`${leave.vacationType?.name ?? '请假'} ${round2(Number(leave.days))}天`);
          }
        }
        for (const p of punches) {
          if (p.resultLabel === '补卡审批通过') {
            related.push(`补卡申请 ${ymdhm(p.punchTime)}到${ymdhm(p.punchTime)}`);
          }
        }
        for (const o of overtimesByEmpDate.get(key) ?? []) {
          related.push(`加班 ${Number(o.hours)}小时`);
        }

        // 请假分桶（当日）
        const leaveTotals = Array(LEAVE_COLUMNS.length).fill(0) as number[];
        for (const leave of (leaves as any[]).filter((l) => l.employeeId === empId)) {
          const share = leaveShareOnDate(leave, date);
          if (share <= 0) continue;
          const idx = leaveTypeIndex(leave.vacationType?.name ?? '');
          if (idx < 0) continue;
          leaveTotals[idx] += LEAVE_COLUMNS[idx].unit === 'hour' ? share * 8 : share;
        }
        // 当日加班
        const otRecords = overtimesByEmpDate.get(key) ?? [];
        const otBuckets: OvertimeBucketRecord[] = otRecords.map((o) => {
          const dayType = resolveDayType(o.overtimeDate, calendar as Map<string, HolidayDayType>);
          return {
            compensation: o.compensation,
            hours: Number(o.hours),
            dayType: dayType === 'weekend' ? 'weekend' : dayType === 'holiday' ? 'holiday' : 'weekday',
          };
        });
        const otSplit = splitOvertimeByCompensation(otBuckets);
        const otTotal = round2(
          otSplit.compTimeWeekdayHours + otSplit.compTimeWeekendHours + otSplit.compTimeHolidayHours +
            otSplit.overtimePayWeekdayHours + otSplit.overtimePayWeekendHours + otSplit.overtimePayHolidayHours +
            otSplit.pendingWeekdayHours + otSplit.pendingWeekendHours + otSplit.pendingHolidayHours,
        );

        const restDay = daily ? ['weekend', 'holiday'].includes(daily.status) : false;
        const worked =
          daily
            ? !restDay && daily.status !== 'absent'
            : fws.length > 0 && !schedule?.shift?.isRest;

        const dailyRow = sheetDaily.addRow([
          emp.name,
          emp.attendanceGroup?.name ?? '',
          emp.department?.name ?? '',
          emp.employeeNo,
          emp.position?.name ?? '',
          userDisplayId(emp),
          dateLabel(date),
          new Date(`${date}T00:00:00.000Z`).getTime(),
          shiftText,
          slots[0]?.time ?? '',
          inResult,
          slots[1]?.time ?? '',
          outResult,
          slots[2]?.time ?? '',
          slots[2]?.result ?? '',
          slots[3]?.time ?? '',
          slots[3]?.result ?? '',
          slots[4]?.time ?? '',
          slots[4]?.result ?? '',
          slots[5]?.time ?? '',
          slots[5]?.result ?? '',
          related.join(','),
          worked ? 1 : '',
          restDay ? 1 : '',
          daily?.workMinutes || '',
          daily && daily.lateMinutes > 0 ? 1 : '',
          daily?.lateMinutes || '',
          daily && daily.lateLevel === 'serious' ? 1 : '',
          daily && daily.lateLevel === 'serious' ? daily.lateMinutes || '' : '',
          daily && daily.lateLevel === 'absent_late' ? 1 : '',
          daily && daily.earlyMinutes > 0 ? 1 : '',
          daily?.earlyMinutes || '',
          daily?.missingIn ? 1 : '',
          daily?.missingOut ? 1 : '',
          daily?.status === 'absent' ? 1 : '',
          daily?.tripMinutes ? round2(daily.tripMinutes / 60) : '',
          daily?.outingMinutes ? round2(daily.outingMinutes / 60) : '',
          ...leaveTotals.map((v) => (v ? round2(v) : '')),
          otTotal || '',
          otSplit.compTimeWeekdayHours || '',
          otSplit.compTimeWeekendHours || '',
          otSplit.compTimeHolidayHours || '',
          otSplit.overtimePayWeekdayHours || '',
          otSplit.overtimePayWeekendHours || '',
          otSplit.overtimePayHolidayHours || '',
        ]);
        // 打卡结果与缺卡/迟到/早退等着色
        for (const pair of [
          [10, 11],
          [12, 13],
          [14, 15],
          [16, 17],
          [18, 19],
          [20, 21],
        ]) {
          const resultCell = dailyRow.getCell(pair[1]);
          const tone = toneForResultText(resultCell.value);
          if (tone) {
            this.paintCell(dailyRow.getCell(pair[0]), tone);
            this.paintCell(resultCell, tone);
          }
        }
        this.paintMetric(dailyRow.getCell(23), 'green');
        this.paintMetric(dailyRow.getCell(24), 'gray');
        for (const c of [26, 27, 28, 29]) this.paintMetric(dailyRow.getCell(c), 'orange');
        this.paintMetric(dailyRow.getCell(30), 'deepRed');
        for (const c of [31, 32]) this.paintMetric(dailyRow.getCell(c), 'purple');
        for (const c of [33, 34]) this.paintMetric(dailyRow.getCell(c), 'red');
        this.paintMetric(dailyRow.getCell(35), 'deepRed');
        for (const c of [36, 37]) this.paintMetric(dailyRow.getCell(c), 'teal');
        for (let c = 38; c <= 47; c++) this.paintMetric(dailyRow.getCell(c), 'blue');
        for (let c = 48; c <= 54; c++) this.paintMetric(dailyRow.getCell(c), 'yellow');
      }
    }
    this.mergeTitle(sheetDaily, dailyTotalCols);
    this.styleSheet(sheetDaily, {
      headerRows: [3, 4],
      freezeRow: 4,
      rowHeight: 32,
      widths: [
        { w: 12 }, { w: 14 }, { w: 18 }, { w: 12 }, { w: 14 }, { w: 18 },
        { w: 16 }, { w: 14 }, { w: 26 },
        { w: 14 }, { w: 18 }, { w: 14 }, { w: 18 },
        { w: 14 }, { w: 18 }, { w: 14 }, { w: 18 },
        { w: 14 }, { w: 18 }, { w: 14 }, { w: 18 },
        { w: 24 },
        { w: 10 }, { w: 10 }, { w: 10 }, { w: 10 }, { w: 10 },
        { w: 12 }, { w: 12 }, { w: 12 }, { w: 10 }, { w: 10 },
        { w: 12 }, { w: 12 }, { w: 10 }, { w: 10 }, { w: 10 },
        ...LEAVE_COLUMNS.map(() => ({ w: 12 })),
        { w: 12 }, { w: 14 }, { w: 14 }, { w: 14 },
        { w: 14 }, { w: 14 }, { w: 14 },
      ],
    });

    // =================================================================
    // Sheet 4 原始记录
    // =================================================================
    const sheetRaw = wb.addWorksheet('原始记录');
    const rawHeaders = [
      '姓名', '考勤组', '部门', '工号', '职位', 'UserId',
      '考勤日期', '考勤时间', '打卡时间', '打卡结果', '打卡地址', '打卡备注',
      '异常打卡原因', '打卡图片1', '打卡图片2', '打卡设备', '管理员修改备注',
      '管理员修改备注图片1', '管理员修改备注图片2', '管理员修改备注图片3',
    ];
    sheetRaw.addRow([`原始记录 统计日期：${startDate} 至 ${endDate}`]);
    sheetRaw.addRow([`报表生成时间：${generatedAt}`]);
    sheetRaw.addRow(rawHeaders);

    const rawRows: Array<{ empOrder: number; punchTime: Date; values: any[] }> = [];
    for (const p of punchLogs as any[]) {
      const emp = empByNo.get(p.employeeNo) as any;
      if (!emp) continue;
      const dateKey = beijingBusinessDate(p.punchTime).toISOString().slice(0, 10);
      const daily = dailyByEmpDate.get(`${emp.id}:${dateKey}`);
      let schedule = scheduleByEmpDate.get(`${emp.id}:${dateKey}`);
      let expectedDate = dateKey;
      if (!schedule && p.punchType === 'out') {
        const prevDate = new Date(new Date(`${dateKey}T00:00:00.000Z`).getTime() - DAY_MS)
          .toISOString()
          .slice(0, 10);
        const prevSchedule = scheduleByEmpDate.get(`${emp.id}:${prevDate}`);
        if (prevSchedule?.shift?.isNextDay) {
          schedule = prevSchedule;
          expectedDate = prevDate;
        }
      }
      const shift = daily?.shift ?? schedule?.shift ?? null;
      let expectedTime = ymdhm(p.punchTime);
      if (shift) {
        if (p.punchType === 'in') {
          expectedTime = ymdhm(beijingDateTime(new Date(`${expectedDate}T00:00:00.000Z`), shift.startTime));
        } else if (p.punchType === 'out') {
          expectedTime = ymdhm(
            beijingDateTime(
              new Date(`${expectedDate}T00:00:00.000Z`),
              shift.endTime,
              shift.isNextDay ? 1 : 0,
            ),
          );
        }
      }
      const resultText =
        p.resultLabel ||
        (p.status === 'matched'
          ? '正常'
          : p.status === 'abnormal'
            ? '异常'
            : p.status === 'ignored'
              ? '打卡无效:此记录已被更新'
              : '待匹配');
      const abnormalReason =
        p.locationStatus &&
        !['normal', 'network', 'home'].includes(p.locationStatus)
          ? p.locationNote ?? ''
          : '';
      let adminNote = '';
      if (p.deviceNo === '管理员修改') {
        const mods = modsByEmpDate.get(`${emp.id}:${dateKey}`) ?? [];
        const matched = mods.find(
          (m) =>
            m.punchType === p.punchType &&
            new Date(m.newPunchTime).getTime() === p.punchTime.getTime(),
        );
        adminNote = matched?.note ?? matched?.reason ?? '';
      }
      rawRows.push({
        empOrder: empOrderByNo.get(p.employeeNo) ?? Number.MAX_SAFE_INTEGER,
        punchTime: p.punchTime,
        values: [
          emp.name,
          emp.attendanceGroup?.name ?? '',
          emp.department?.name ?? '',
          emp.employeeNo,
          emp.position?.name ?? '',
          userDisplayId(emp),
          dateLabel(dateKey),
          expectedTime,
          ymdhm(p.punchTime),
          resultText,
          p.address ?? '',
          p.locationNote ?? '',
          abnormalReason,
          '',
          '',
          p.deviceNo,
          adminNote,
          '',
          '',
          '',
        ],
      });
    }
    rawRows.sort((a, b) => {
      if (a.empOrder !== b.empOrder) return a.empOrder - b.empOrder;
      return a.punchTime.getTime() - b.punchTime.getTime();
    });
    for (const r of rawRows) {
      const row = sheetRaw.addRow(r.values);
      this.paintByText(row.getCell(10), row.getCell(10).value);
      const abnormalReason = row.getCell(13).value;
      if (abnormalReason) this.paintCell(row.getCell(13), 'orange');
      const deviceNo = String(row.getCell(16).value ?? '');
      if (deviceNo.includes('管理员')) this.paintCell(row.getCell(16), 'lavender');
      else if (deviceNo.includes('补卡')) this.paintCell(row.getCell(16), 'yellow');
      const adminNote = row.getCell(17).value;
      if (adminNote) this.paintCell(row.getCell(17), 'lavender');
    }
    this.mergeTitle(sheetRaw, rawHeaders.length);
    this.styleSheet(sheetRaw, {
      headerRows: [3],
      freezeRow: 3,
      rowHeight: 30,
      widths: [
        { w: 12 }, { w: 14 }, { w: 18 }, { w: 12 }, { w: 14 }, { w: 18 },
        { w: 16 }, { w: 18 }, { w: 18 }, { w: 20 }, { w: 24 }, { w: 20 },
        { w: 20 }, { w: 12 }, { w: 12 }, { w: 22 }, { w: 20 },
        { w: 16 }, { w: 16 }, { w: 16 },
      ],
    });

    // 敏感导出统一加导出水印：导出人姓名/工号 + 导出时间 + 内部资料
    const exporter = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        realName: true,
        username: true,
        employees: { select: { employeeNo: true }, take: 1 },
      },
    });
    applyExcelWatermark(wb, {
      exporterName: exporter?.realName || exporter?.username || `用户${userId}`,
      exporterEmployeeNo: exporter?.employees?.[0]?.employeeNo ?? null,
    });

    const buffer = await wb.xlsx.writeBuffer();
    return Buffer.from(buffer as any);
  }

  /** 给单元格套用状态背景色 */
  private paintCell(cell: ExcelJS.Cell, tone: CellTone | null) {
    if (!tone) return;
    const style = TONE_STYLES[tone];
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: style.bg } };
    cell.font = {
      ...(cell.font ?? {}),
      bold: true,
      size: Math.max(11, Number((cell.font as any)?.size) || 11),
      color: { argb: style.font },
    };
  }

  /** 按文本内容自动着色（正常/迟到/早退/缺卡/旷工/外勤/请假/补卡/管理员修改等） */
  private paintByText(cell: ExcelJS.Cell, text: unknown) {
    const tone = toneForResultText(text);
    if (tone) this.paintCell(cell, tone);
  }

  /** 数值指标非零时着色 */
  private paintMetric(cell: ExcelJS.Cell, tone: CellTone) {
    const v = cell.value;
    if (v === null || v === undefined || v === '' || Number(v) === 0) return;
    this.paintCell(cell, tone);
  }

  /** 合并第 1/2 行标题到整表宽度 */
  private mergeTitle(ws: ExcelJS.Worksheet, totalCols: number) {
    if (totalCols > 1) {
      ws.mergeCells(1, 1, 1, totalCols);
      ws.mergeCells(2, 1, 2, totalCols);
    }
  }

  /** 基础专业格式：标题加粗、表头浅色填充、边框、冻结表头、列宽、自动换行 */
  private styleSheet(
    ws: ExcelJS.Worksheet,
    opts: { headerRows: number[]; freezeRow: number; widths: Array<{ w: number }>; rowHeight?: number },
  ) {
    const { headerRows, freezeRow, widths, rowHeight = 30 } = opts;
    const maxRow = ws.rowCount;
    const maxCol = ws.columnCount;

    // 标题行
    for (const r of [1, 2]) {
      const cell = ws.getCell(r, 1);
      cell.font = { bold: r === 1, size: r === 1 ? 16 : 11, color: { argb: r === 1 ? 'FF1F2937' : 'FF666666' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
    ws.getRow(1).height = 32;
    ws.getRow(2).height = 24;

    const thinBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFB7C9D9' } },
      left: { style: 'thin', color: { argb: 'FFB7C9D9' } },
      bottom: { style: 'thin', color: { argb: 'FFB7C9D9' } },
      right: { style: 'thin', color: { argb: 'FFB7C9D9' } },
    };

    for (let r = 1; r <= maxRow; r++) {
      const row = ws.getRow(r);
      if (r === 1) row.height = 32;
      else if (r === 2) row.height = 24;
      else if (headerRows.includes(r)) row.height = 38;
      else row.height = Math.max(Number(row.height) || 0, rowHeight);
      for (let c = 1; c <= maxCol; c++) {
        const cell = ws.getCell(r, c);
        cell.border = thinBorder;
        if (headerRows.includes(r)) {
          cell.font = { bold: true, size: 11, color: { argb: 'FF1F2937' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAF7' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        } else if (r >= 3) {
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
          cell.font = { ...(cell.font ?? {}), size: Math.max(11, Number((cell.font as any)?.size) || 11) };
        }
      }
    }

    for (let c = 1; c <= maxCol; c++) {
      const w = widths[c - 1]?.w;
      if (w) ws.getColumn(c).width = Math.max(12, Math.round(w * 1.25 * 10) / 10);
    }

    ws.views = [{ state: 'frozen', ySplit: freezeRow }];
  }
}

import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { AttendanceReportService } from './attendance-report.service';
import { beijingDateTime } from '../common/date.util';

function createMockPrisma() {
  return {
    employee: { findMany: jest.fn() },
    punchLog: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceDaily: { findMany: jest.fn().mockResolvedValue([]) },
    schedule: { findMany: jest.fn().mockResolvedValue([]) },
    attendanceFieldWork: { findMany: jest.fn().mockResolvedValue([]) },
    attendancePunchModification: { findMany: jest.fn().mockResolvedValue([]) },
    leaveRecord: { findMany: jest.fn().mockResolvedValue([]) },
    overtimeRecord: { findMany: jest.fn().mockResolvedValue([]) },
    holiday: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findUnique: jest.fn().mockResolvedValue(null) },
  } as any;
}

async function collectValues(ws: ExcelJS.Worksheet): Promise<string[]> {
  const values: string[] = [];
  ws.eachRow((row) => {
    row.eachCell((cell) => {
      if (cell.value != null) values.push(String(cell.value));
    });
  });
  return values;
}

describe('AttendanceReportService - 公司考勤报表导出', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let service: AttendanceReportService;

  beforeEach(() => {
    prisma = createMockPrisma();
    const dataScope = {
      visibleScope: jest.fn().mockResolvedValue({ all: true, ids: [] }),
    };
    service = new AttendanceReportService(prisma, dataScope as any);
  });

  it('生成包含 打卡时间/月度汇总/每日统计/原始记录 四个 sheet 的 xlsx，并体现外勤与管理员改卡', async () => {
    prisma.employee.findMany.mockResolvedValue([
      {
        id: 1,
        name: '张三',
        employeeNo: 'E001',
        userId: 100,
        department: { name: '技术部' },
        position: { name: '工程师' },
        attendanceGroup: { name: '研发组' },
      },
      {
        id: 2,
        name: '李四',
        employeeNo: 'E002',
        userId: 101,
        department: { name: '技术部' },
        position: { name: '工程师' },
        attendanceGroup: { name: '研发组' },
      },
    ]);
    const adminNewTime = beijingDateTime(new Date('2026-12-08'), '08:30');
    prisma.punchLog.findMany.mockResolvedValue([
      {
        id: 1,
        employeeNo: 'E001',
        deviceNo: 'api',
        punchTime: beijingDateTime(new Date('2026-12-07'), '08:30'),
        punchType: 'in',
        source: 'api',
        status: 'matched',
        resultLabel: '出差\n外勤',
        fieldWorkType: 'trip',
        address: '上海市浦东新区',
        latitude: new Prisma.Decimal(31.2),
        longitude: new Prisma.Decimal(121.4),
        locationStatus: 'outside',
        locationNote: null,
      },
      {
        id: 2,
        employeeNo: 'E001',
        deviceNo: 'DEV01',
        punchTime: beijingDateTime(new Date('2026-12-08'), '08:20'),
        punchType: 'in',
        source: 'import',
        status: 'ignored',
        resultLabel: '打卡无效:此记录已被更新',
        fieldWorkType: null,
        address: null,
        latitude: null,
        longitude: null,
        locationStatus: 'normal',
        locationNote: null,
      },
      {
        id: 3,
        employeeNo: 'E001',
        deviceNo: '管理员修改',
        punchTime: adminNewTime,
        punchType: 'in',
        source: 'manual',
        status: 'matched',
        resultLabel: '管理员李四改为正常',
        fieldWorkType: null,
        address: null,
        latitude: null,
        longitude: null,
        locationStatus: null,
        locationNote: '已核实',
      },
    ]);
    const shift = {
      id: 1,
      name: '早班',
      startTime: '08:30',
      endTime: '17:30',
      isNextDay: false,
      isRest: false,
    };
    prisma.attendanceDaily.findMany.mockResolvedValue([
      {
        employeeId: 1,
        workDate: new Date('2026-12-07T00:00:00.000Z'),
        status: 'normal',
        lateMinutes: 0,
        earlyMinutes: 0,
        workMinutes: 540,
        tripMinutes: 540,
        outingMinutes: 0,
        missingIn: false,
        missingOut: false,
        lateLevel: null,
        leaveDays: new Prisma.Decimal(0),
        unpaidLeaveDays: new Prisma.Decimal(0),
        shift,
      },
      {
        employeeId: 2,
        workDate: new Date('2026-12-07T00:00:00.000Z'),
        status: 'late',
        lateMinutes: 10,
        earlyMinutes: 0,
        workMinutes: 480,
        tripMinutes: 0,
        outingMinutes: 0,
        missingIn: false,
        missingOut: true,
        lateLevel: 'normal',
        leaveDays: new Prisma.Decimal(0),
        unpaidLeaveDays: new Prisma.Decimal(0),
        shift,
      },
      {
        employeeId: 2,
        workDate: new Date('2026-12-08T00:00:00.000Z'),
        status: 'late',
        lateMinutes: 15,
        earlyMinutes: 0,
        workMinutes: 480,
        tripMinutes: 0,
        outingMinutes: 0,
        missingIn: false,
        missingOut: false,
        lateLevel: 'normal',
        leaveDays: new Prisma.Decimal(0),
        unpaidLeaveDays: new Prisma.Decimal(0),
        shift,
      },
    ]);
    prisma.schedule.findMany.mockResolvedValue([
      {
        employeeId: 1,
        workDate: new Date('2026-12-07T00:00:00.000Z'),
        shift,
      },
      {
        employeeId: 2,
        workDate: new Date('2026-12-07T00:00:00.000Z'),
        shift,
      },
      {
        employeeId: 2,
        workDate: new Date('2026-12-08T00:00:00.000Z'),
        shift,
      },
    ]);
    prisma.attendanceFieldWork.findMany.mockResolvedValue([
      {
        employeeId: 1,
        type: 'trip',
        startTime: beijingDateTime(new Date('2026-12-07'), '08:00'),
        endTime: beijingDateTime(new Date('2026-12-08'), '00:00'),
        days: new Prisma.Decimal(1),
      },
    ]);
    prisma.attendancePunchModification.findMany.mockResolvedValue([
      {
        employeeId: 1,
        workDate: new Date('2026-12-08T00:00:00.000Z'),
        punchType: 'in',
        newPunchTime: adminNewTime,
        result: 'normal',
        reason: '核实后补录',
        note: '已核实',
      },
    ]);
    prisma.leaveRecord.findMany.mockResolvedValue([
      {
        employeeId: 1,
        days: new Prisma.Decimal(1),
        startDate: new Date('2026-12-07T00:00:00.000Z'),
        endDate: new Date('2026-12-07T00:00:00.000Z'),
        vacationType: { name: '事假', code: 'personal', unit: 'day' },
      },
    ]);
    prisma.overtimeRecord.findMany.mockResolvedValue([
      {
        employeeId: 1,
        overtimeDate: new Date('2026-12-07T00:00:00.000Z'),
        hours: new Prisma.Decimal(2),
        compensation: 'comp_time',
      },
    ]);

    const buffer = await service.exportCompanyAttendance({
      startDate: '2026-12-07',
      endDate: '2026-12-08',
      userId: 9,
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      '打卡时间',
      '月度汇总',
      '每日统计',
      '原始记录',
    ]);

    const clockValues = await collectValues(wb.getWorksheet('打卡时间')!);
    expect(clockValues).toContain('打卡时间 统计日期：2026-12-07 至 2026-12-08');
    expect(clockValues.some((v) => v.includes('报表生成时间：'))).toBe(true);
    expect(clockValues).toContain('08:30外勤');

    const monthlyValues = await collectValues(wb.getWorksheet('月度汇总')!);
    expect(monthlyValues.some((v) => v.includes('出差12-07 08:00到12-08 00:00 1天'))).toBe(true);
    const monthlySheet = wb.getWorksheet('月度汇总')!;
    let empRow: ExcelJS.Row | null = null;
    monthlySheet.eachRow((row) => {
      if (String(row.getCell(1).value) === '张三') empRow = row;
    });
    expect(empRow).not.toBeNull();
    // 出差时长 540 分钟 = 9 小时
    expect(Number(empRow!.getCell(20).value)).toBe(9);

    const dailyValues = await collectValues(wb.getWorksheet('每日统计')!);
    expect(dailyValues.some((v) => v.includes('出差12-07 08:00到12-08 00:00 1天'))).toBe(true);

    const rawValues = await collectValues(wb.getWorksheet('原始记录')!);
    expect(rawValues).toContain('管理员李四改为正常');
    expect(rawValues).toContain('打卡无效:此记录已被更新');
    expect(rawValues).toContain('管理员修改');
    expect(rawValues).toContain('上海市浦东新区');
  });

  it('导出表格对缺卡/迟到/早退/外勤/管理员改卡等着色，并放大单元格', async () => {
    prisma.employee.findMany.mockResolvedValue([
      {
        id: 1,
        name: '王五',
        employeeNo: 'E001',
        userId: 100,
        department: { name: '技术部' },
        position: { name: '工程师' },
        attendanceGroup: { name: '研发组' },
      },
    ]);
    const shift = {
      id: 1,
      name: '早班',
      startTime: '08:30',
      endTime: '17:30',
      isNextDay: false,
      isRest: false,
    };
    prisma.attendanceDaily.findMany.mockResolvedValue([
      {
        employeeId: 1,
        workDate: new Date('2026-12-07T00:00:00.000Z'),
        status: 'late_early',
        lateMinutes: 10,
        earlyMinutes: 5,
        workMinutes: 470,
        tripMinutes: 0,
        outingMinutes: 0,
        missingIn: true,
        missingOut: false,
        lateLevel: 'normal',
        leaveDays: new Prisma.Decimal(0),
        unpaidLeaveDays: new Prisma.Decimal(0),
        shift,
      },
    ]);
    prisma.schedule.findMany.mockResolvedValue([
      { employeeId: 1, workDate: new Date('2026-12-07T00:00:00.000Z'), shift },
    ]);
    prisma.punchLog.findMany.mockResolvedValue([
      {
        id: 1,
        employeeNo: 'E001',
        deviceNo: 'DEV01',
        punchTime: beijingDateTime(new Date('2026-12-07'), '08:45'),
        punchType: 'in',
        source: 'import',
        status: 'matched',
        resultLabel: '迟到/早退',
        fieldWorkType: null,
        address: null,
        locationStatus: 'normal',
        locationNote: null,
      },
      {
        id: 2,
        employeeNo: 'E001',
        deviceNo: '管理员修改',
        punchTime: beijingDateTime(new Date('2026-12-07'), '17:30'),
        punchType: 'out',
        source: 'manual',
        status: 'matched',
        resultLabel: '管理员李四改为正常',
        fieldWorkType: null,
        address: null,
        locationStatus: null,
        locationNote: '已核实',
      },
    ]);

    const buffer = await service.exportCompanyAttendance({
      startDate: '2026-12-07',
      endDate: '2026-12-07',
      userId: 9,
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);

    const daily = wb.getWorksheet('每日统计')!;
    let dailyRow: ExcelJS.Row | null = null;
    daily.eachRow((row) => {
      if (String(row.getCell(1).value) === '王五') dailyRow = row;
    });
    expect(dailyRow).not.toBeNull();
    // 上班1结果：迟到/早退 → 橙色系；上班1缺卡次数 → 红色系
    expect(dailyRow!.getCell(11).fill).toMatchObject({ type: 'pattern', fgColor: { argb: 'FFFFF0D9' } });
    expect(dailyRow!.getCell(26).fill).toMatchObject({ fgColor: { argb: 'FFFFF0D9' } });
    expect(dailyRow!.getCell(31).fill).toMatchObject({ fgColor: { argb: 'FFEDE7FF' } });
    expect(dailyRow!.getCell(33).fill).toMatchObject({ fgColor: { argb: 'FFFDE2E2' } });
    // 单元格放大：数据行高、字体、列宽
    expect(dailyRow!.height).toBeGreaterThanOrEqual(30);
    expect(dailyRow!.getCell(1).font?.size).toBeGreaterThanOrEqual(11);
    expect(daily.getColumn(11).width).toBeGreaterThanOrEqual(20);

    const monthly = wb.getWorksheet('月度汇总')!;
    let monthlyRow: ExcelJS.Row | null = null;
    monthly.eachRow((row) => {
      if (String(row.getCell(1).value) === '王五') monthlyRow = row;
    });
    expect(monthlyRow).not.toBeNull();
    // 月度考勤结果：上班缺卡,迟到/早退 → 红色系；迟到次数 → 橙色系；早退次数 → 紫色系
    expect(monthlyRow!.getCell(39).fill).toMatchObject({ fgColor: { argb: 'FFFDE2E2' } });
    expect(monthlyRow!.getCell(10).fill).toMatchObject({ fgColor: { argb: 'FFFFF0D9' } });
    expect(monthlyRow!.getCell(15).fill).toMatchObject({ fgColor: { argb: 'FFEDE7FF' } });
    expect(monthlyRow!.getCell(17).fill).toMatchObject({ fgColor: { argb: 'FFFDE2E2' } });

    const raw = wb.getWorksheet('原始记录')!;
    let lateRow: ExcelJS.Row | null = null;
    let adminRow: ExcelJS.Row | null = null;
    raw.eachRow((row) => {
      const result = String(row.getCell(10).value ?? '');
      if (result === '迟到/早退') lateRow = row;
      if (result === '管理员李四改为正常') adminRow = row;
    });
    expect(lateRow).not.toBeNull();
    expect(lateRow!.getCell(10).fill).toMatchObject({ fgColor: { argb: 'FFFFF0D9' } });
    expect(adminRow).not.toBeNull();
    expect(adminRow!.getCell(10).fill).toMatchObject({ fgColor: { argb: 'FFEFE8FF' } });
  });

  it('导出文件带水印：顶部说明 + 页眉页脚 + 打印背景水印，含导出人姓名/工号与导出时间', async () => {
    prisma.user.findUnique.mockResolvedValue({
      realName: '管理员',
      username: 'admin',
      employees: [{ employeeNo: 'ABCD2345' }],
    });
    prisma.employee.findMany.mockResolvedValue([]);

    const buffer = await service.exportCompanyAttendance({
      startDate: '2026-12-07',
      endDate: '2026-12-07',
      userId: 9,
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);

    for (const ws of wb.worksheets) {
      // 顶部说明行
      expect(String(ws.getRow(1).getCell(1).value)).toContain('内部资料｜导出人：管理员（ABCD2345）｜导出时间：');
      // 页眉页脚
      expect(ws.headerFooter.oddHeader).toContain('内部资料｜导出人：管理员（ABCD2345）');
      expect(ws.headerFooter.oddFooter).toContain('内部资料 严禁外传');
      // 打印背景水印（imageId 从 0 开始，0 也是有效值）
      expect(Number.isInteger(Number(ws.getBackgroundImageId()))).toBe(true);
      expect(ws.getBackgroundImageId()).not.toBeUndefined();
    }
  });

  it('日期参数缺失或非法 → 400', async () => {
    await expect(
      service.exportCompanyAttendance({ startDate: '', endDate: '2026-12-18', userId: 9 }),
    ).rejects.toMatchObject({ response: { code: 4302 } });
    await expect(
      service.exportCompanyAttendance({ startDate: '2026-12-19', endDate: '2026-12-18', userId: 9 }),
    ).rejects.toMatchObject({ response: { code: 4000 } });
  });
  it('导出时间跨度过大时拒绝，避免一次导出占满内存', async () => {
    await expect(
      service.exportCompanyAttendance({ startDate: '2026-01-01', endDate: '2026-12-31', userId: 9 }),
    ).rejects.toThrow(/不能超过 92 天/);
  });

});

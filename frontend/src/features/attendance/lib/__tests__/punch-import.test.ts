import {
  parsePunchImportRows,
  buildPunchImportCsv,
  normalizePunchTime,
  isDateOnlyPunchTime,
} from '../punch-import';

describe('normalizePunchTime — Excel/文本打卡时间统一为北京时间', () => {
  it('字符串日期时间补齐秒并规范分隔符', () => {
    expect(normalizePunchTime('2026/9/8 9:05')).toBe('2026-09-08 09:05:00');
    expect(normalizePunchTime('2026-09-08 09:05:30')).toBe('2026-09-08 09:05:30');
  });

  it('Date 单元格按北京时间输出', () => {
    // 北京 2026-09-08 09:05:00 = UTC 01:05
    expect(normalizePunchTime(new Date('2026-09-08T01:05:00Z'))).toBe('2026-09-08 09:05:00');
  });

  it('非法日期返回 null', () => {
    expect(normalizePunchTime('2026-02-30 09:00:00')).toBeNull();
    expect(normalizePunchTime('')).toBeNull();
    expect(normalizePunchTime('abc')).toBeNull();
  });

  it('只有日期没有时分的值判非法，不再静默补 00:00:00', () => {
    expect(isDateOnlyPunchTime('2026-12-16')).toBe(true);
    expect(isDateOnlyPunchTime('2026/12/16')).toBe(true);
    // Excel 日期单元格（cellDates）读出当天零点，同样视为只有日期
    expect(isDateOnlyPunchTime(new Date('2026-12-15T16:00:00Z'))).toBe(true); // 北京 12-16 00:00
    expect(isDateOnlyPunchTime('2026-12-16 09:00:00')).toBe(false);

    expect(normalizePunchTime('2026-12-16')).toBeNull();
    expect(normalizePunchTime(new Date('2026-12-15T16:00:00Z'))).toBeNull();
  });
});

describe('parsePunchImportRows — 打卡导入行解析', () => {
  it('识别表头别名并忽略空行；设备号缺省用 IMPORT', () => {
    const { items, errors } = parsePunchImportRows([
      { 工号: 'E001', 打卡时间: '2026-09-08 09:00:00' },
      { 工号: '', 打卡时间: '' },
      { employeeNo: 'E002', punchTime: '2026/09/08 18:00', deviceNo: 'DEV-1' },
    ]);
    expect(errors).toEqual([]);
    expect(items).toEqual([
      { employeeNo: 'E001', punchTime: '2026-09-08 09:00:00', deviceNo: 'IMPORT' },
      { employeeNo: 'E002', punchTime: '2026-09-08 18:00:00', deviceNo: 'DEV-1' },
    ]);
  });

  it('错误行单独报告，不影响其它行', () => {
    const { items, errors } = parsePunchImportRows([
      { 工号: 'x', 打卡时间: '2026-09-08 09:00:00' },
      { 工号: 'E001', 打卡时间: '不是时间' },
      { 工号: 'E002', 打卡时间: '2026-09-08 09:00:00' },
    ]);
    expect(items).toHaveLength(1);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('第 2 行');
    expect(errors[1]).toContain('第 3 行');
  });

  it('只有日期缺少时分的行直接报错拒绝，不静默补零点入库', () => {
    const { items, errors } = parsePunchImportRows([
      { 工号: 'E001', 打卡时间: '2026-12-16' },
      { 工号: 'E002', 打卡时间: '2026-12-16 09:00:00' },
    ]);
    expect(items).toEqual([
      { employeeNo: 'E002', punchTime: '2026-12-16 09:00:00', deviceNo: 'IMPORT' },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('第 2 行');
    expect(errors[0]).toContain('缺少时分');
  });
});

describe('buildPunchImportCsv', () => {
  it('生成后端约定的 CSV 文本并剔除设备号里的分隔符', () => {
    const csv = buildPunchImportCsv([
      { employeeNo: 'E001', punchTime: '2026-09-08 09:00:00', deviceNo: 'A,B' },
    ]);
    expect(csv).toBe('工号,打卡时间,设备号\nE001,2026-09-08 09:00:00,AB');
  });
});

import { sanitizeCell, exportToExcel } from '@/lib/excel';

jest.mock('xlsx', () => ({
  utils: {
    aoa_to_sheet: jest.fn((aoa: any) => ({ aoa })),
    book_new: jest.fn(() => ({})),
    book_append_sheet: jest.fn(),
  },
  writeFile: jest.fn(),
}));

describe('sanitizeCell 公式注入防护', () => {
  it('数值原样返回', () => {
    expect(sanitizeCell(123)).toBe(123);
    expect(sanitizeCell(0)).toBe(0);
  });

  it('以 = 开头的文本前置单引号', () => {
    expect(sanitizeCell('=HYPERLINK("http://evil.com")')).toBe("'=HYPERLINK(\"http://evil.com\")");
  });

  it('以 + - @ 开头的文本前置单引号', () => {
    expect(sanitizeCell('+1+1')).toBe("'+1+1");
    expect(sanitizeCell('-1+2')).toBe("'-1+2");
    expect(sanitizeCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('以 Tab / 回车开头的文本前置单引号', () => {
    expect(sanitizeCell('\t=cmd')).toBe("'\t=cmd");
    expect(sanitizeCell('\r=cmd')).toBe("'\r=cmd");
  });

  it('普通文本不受影响', () => {
    const v = '张三';
    expect(sanitizeCell(v)).toBe(v);
  });

  it('空串与数字字符串不受影响', () => {
    expect(sanitizeCell('')).toBe('');
    expect(sanitizeCell('42')).toBe('42');
  });
});

describe('exportToExcel 边界与数值单元格', () => {
  const XLSX = jest.requireMock('xlsx');

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('空行数据直接返回 false，不创建文件', async () => {
    const ok = await exportToExcel('a.xlsx', 'sheet', [{ title: '姓名', dataIndex: 'name' }], []);
    expect(ok).toBe(false);
    expect(XLSX.writeFile).not.toHaveBeenCalled();
  });

  it('null/undefined 行数据也视为空数据返回 false', async () => {
    const ok = await exportToExcel(
      'a.xlsx',
      'sheet',
      [{ title: '姓名', dataIndex: 'name' }],
      null as unknown as any[],
    );
    expect(ok).toBe(false);
  });

  it('数值列保持数字单元格（负数不被当成公式加单引号，金额列可直接求和）', async () => {
    const ok = await exportToExcel(
      'money.xlsx',
      '明细',
      [
        { title: '姓名', dataIndex: 'name' },
        { title: '应发', dataIndex: 'income' },
        { title: '扣款', dataIndex: 'deduction' },
        { title: '备注', dataIndex: 'remark' },
      ],
      [{ name: '张三', income: 9000, deduction: -659.67, remark: null }],
    );
    expect(ok).toBe(true);
    const aoa = XLSX.utils.aoa_to_sheet.mock.calls[0][0];
    // 第 0 行为导出水印说明，第 1 行表头，第 2 行起为数据
    expect(String(aoa[0][0])).toContain('内部资料｜导出人：');
    expect(aoa[1]).toEqual(['姓名', '应发', '扣款', '备注']);
    expect(aoa[2]).toEqual(['张三', 9000, -659.67, '']);
  });

  it('文本公式注入仍前置单引号，超长文本与特殊字符原样保留', async () => {
    const longText = 'x'.repeat(5000);
    await exportToExcel(
      'a.xlsx',
      'sheet',
      [
        { title: '名称', dataIndex: 'name' },
        { title: '值', value: (row: any) => row.raw },
      ],
      [
        { name: '=cmd|"/c calc"!A1', raw: '@SUM(A1:A2)' },
        { name: '张三 "特殊", 字符\n第二行', raw: longText },
      ],
    );
    const aoa = XLSX.utils.aoa_to_sheet.mock.calls[0][0];
    expect(aoa[2][0]).toBe('\'=cmd|"/c calc"!A1');
    expect(aoa[2][1]).toBe("'@SUM(A1:A2)");
    expect(aoa[3][0]).toBe('张三 "特殊", 字符\n第二行');
    expect(aoa[3][1]).toBe(longText);
  });

  it('NaN 金额输出空串而不是 NaN 文本', async () => {
    await exportToExcel(
      'a.xlsx',
      'sheet',
      [{ title: '金额', dataIndex: 'amount' }],
      [{ amount: NaN }],
    );
    const aoa = XLSX.utils.aoa_to_sheet.mock.calls[0][0];
    expect(aoa[2][0]).toBe('');
  });

  it('空列配置时仅写水印与表头行，不抛错', async () => {
    const ok = await exportToExcel('a.xlsx', 'sheet', [], [{ id: 1 }]);
    expect(ok).toBe(true);
    const aoa = XLSX.utils.aoa_to_sheet.mock.calls[0][0];
    expect(String(aoa[0][0])).toContain('内部资料｜导出人：');
    expect(aoa.slice(1)).toEqual([[], []]);
  });

  it('数据行缺失列字段时该单元格为空串', async () => {
    await exportToExcel(
      'a.xlsx',
      'sheet',
      [{ title: '姓名', dataIndex: 'name' }, { title: '部门', dataIndex: 'dept.name' }],
      [{ name: '张三' }],
    );
    const aoa = XLSX.utils.aoa_to_sheet.mock.calls[0][0];
    expect(aoa[2]).toEqual(['张三', '']);
  });
});
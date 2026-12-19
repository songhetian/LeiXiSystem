import {
  buildPayslipPrintHtml,
  openPayslipPrintWindow,
  downloadPayslipHtml,
} from '@/lib/payslip-print';
import type { PayslipDetail } from '@/services/payslip';
import type { PayslipSignatureSummary } from '@/features/payroll/lib/signature';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const payslip: PayslipDetail = {
  id: 9,
  runId: 3,
  employeeId: 3,
  month: '2026-11',
  totalAmount: 8340.33,
  status: 'viewed',
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  totalIncome: '9000.00',
  totalDeduction: '-659.67',
  netSalary: '8340.33',
  employeeNo: 'E003',
  employeeName: '张三',
  departmentName: '研发部',
  items: [{ code: 'base', name: '基本工资', amount: 9000, type: 'income' }],
  adjustments: [],
};

const signedHandwriting: PayslipSignatureSummary = {
  method: 'handwriting',
  methodLabel: '手写签名',
  status: 'signed',
  statusLabel: '已签字',
  signedAt: '2026-12-01T02:03:04.000Z',
  imageUrl: '/uploads/payslip-signature/payslip-9.png',
  imageDataUrl: PNG_DATA_URL,
};

describe('工资条打印稿 — 签字区', () => {
  it('未签字：留手写签名线，提示「未签字」而不是空白（打印出来仍能补签）', () => {
    const html = buildPayslipPrintHtml(payslip, { signature: null });

    expect(html).toContain('员工签字');
    expect(html).toContain('未签字');
    expect(html).toContain('sign-blank');
  });

  it('手写已签：内嵌笔迹图片 + 方式与签字时间', () => {
    const html = buildPayslipPrintHtml(payslip, { signature: signedHandwriting });

    expect(html).toContain(`<img src="${PNG_DATA_URL}"`);
    expect(html).toContain('手写签名');
    expect(html).toContain('2026-12-01 10:03');
  });

  it('点击确认：不出现图片，但保留方式、时间与「已确认」标记', () => {
    const html = buildPayslipPrintHtml(payslip, {
      signature: { ...signedHandwriting, method: 'click', methodLabel: '点击确认', imageDataUrl: null, imageUrl: null },
    });

    expect(html).not.toContain('<img src="data:image/png;base64,iVBOR');
    expect(html).toContain('点击确认');
    expect(html).toContain('已确认');
  });
});

describe('工资条打印稿 — 边界 / 特殊字符 / 窗口行为', () => {
  const basePayslip: PayslipDetail = {
    ...payslip,
    items: [],
    adjustments: [],
  };

  it('无收入/扣款明细时不渲染空表格，仍输出汇总与签字区', () => {
    const html = buildPayslipPrintHtml(basePayslip);
    expect(html).not.toContain('<tbody></tbody>');
    expect(html).toContain('应发合计');
    expect(html).toContain('员工签字');
  });

  it('调整项单独成表并参与金额合计（先转分相加避免浮点尾差）', () => {
    const html = buildPayslipPrintHtml({
      ...basePayslip,
      items: [
        { code: 'a', name: '基本工资', amount: 0.1, type: 'income' },
        { code: 'b', name: '补贴', amount: 0.2, type: 'income' },
      ],
      adjustments: [{ code: 'adj', name: '补发', amount: -100.5, type: 'deduction' }],
    });
    expect(html).toContain('调整项');
    expect(html).toContain('补发');
    expect(html).toContain('0.30');
    expect(html).toContain('negative');
    expect(html).toContain('-100.50');
  });

  it('姓名/部门/公司名/签字方式中的 HTML 特殊字符被转义，不产生注入', () => {
    const html = buildPayslipPrintHtml(
      {
        ...basePayslip,
        employeeName: '<img src=x onerror=alert(1)>',
        departmentName: '研发&测试',
      },
      {
        companyName: '<script>alert(1)</script>',
        signature: { ...signedHandwriting, methodLabel: '"><script>x</script>' },
      },
    );
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('研发&amp;测试');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('月份格式异常时工资周期降级为原月份，不抛错', () => {
    const html = buildPayslipPrintHtml({ ...basePayslip, month: '2026-02' });
    expect(html).toContain('2026-02-01 ~ 2026-02-28');
    const bad = buildPayslipPrintHtml({ ...basePayslip, month: 'abc' });
    expect(bad).toContain('abc');
  });

  it('openPayslipPrintWindow 弹窗被拦截时释放 Blob URL 并返回 false', () => {
    const create = jest.fn(() => 'blob:mock');
    const revoke = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: create });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: revoke });
    const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
    try {
      expect(openPayslipPrintWindow('<p>x</p>')).toBe(false);
      expect(revoke).toHaveBeenCalledWith('blob:mock');
    } finally {
      openSpy.mockRestore();
    }
  });

  it('openPayslipPrintWindow 打开成功时在 onload 打印并释放 URL', () => {
    const create = jest.fn(() => 'blob:mock');
    const revoke = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: create });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: revoke });
    const fakeWin: any = { focus: jest.fn(), print: jest.fn(), close: jest.fn(), onload: null, onafterprint: null };
    const openSpy = jest.spyOn(window, 'open').mockReturnValue(fakeWin);
    try {
      expect(openPayslipPrintWindow('<p>x</p>')).toBe(true);
      fakeWin.onload();
      expect(fakeWin.focus).toHaveBeenCalled();
      expect(fakeWin.print).toHaveBeenCalled();
      expect(revoke).toHaveBeenCalledWith('blob:mock');
      fakeWin.onafterprint();
      expect(fakeWin.close).toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('downloadPayslipHtml 创建下载链接并释放 URL', () => {
    const create = jest.fn(() => 'blob:dl');
    const revoke = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: create });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: revoke });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      downloadPayslipHtml('<p>x</p>', '2026-11.html');
      expect(clickSpy).toHaveBeenCalled();
      expect(revoke).toHaveBeenCalledWith('blob:dl');
      expect(document.querySelector('a[download="2026-11.html"]')).toBeNull();
    } finally {
      clickSpy.mockRestore();
    }
  });
});

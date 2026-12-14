import { buildPayslipPrintHtml } from '@/lib/payslip-print';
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

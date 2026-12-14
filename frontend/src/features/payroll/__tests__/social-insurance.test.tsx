import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import SocialInsurancePage from '@/features/payroll/pages/social-insurance';
import { payrollApi } from '@/services/payroll';
import { clearDataCache } from '@/hooks/use-cached-data';

const mockCan = jest.fn();

jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: (code?: string) => mockCan(code) }),
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="page-container">{children}</div>,
}));

jest.mock('@/components/ModalForm', () => ({
  __esModule: true,
  default: ({ visible, title, extra }: any) =>
    visible ? (
      <div data-testid="modal">
        {title}
        {extra}
      </div>
    ) : null,
}));

jest.mock('@/components/StatusTag', () => ({
  __esModule: true,
  default: ({ statusMap, status }: any) => <span data-testid="status-tag">{statusMap?.[status]?.label ?? status}</span>,
}));

jest.mock('@/services/payroll', () => ({
  payrollApi: {
    getInsurancePlans: jest.fn(),
    getInsuranceEnrollments: jest.fn(),
    createInsurancePlan: jest.fn(),
    createInsuranceEnrollment: jest.fn(),
    previewInsuranceAmounts: jest.fn(),
    updateInsuranceEnrollment: jest.fn(),
  },
  INSURANCE_ITEM_LABELS: {
    pension: '养老保险',
    medical: '医疗保险',
    unemployment: '失业保险',
    injury: '工伤保险',
    maternity: '生育保险',
    housing_fund: '住房公积金',
  },
}));

const plans = [
  {
    id: 1,
    code: 'DEMO-BJ-2026',
    name: '演示-北京社保公积金',
    city: '北京',
    rates: {
      pension: { company: 16, personal: 8 },
      medical: { company: 8, personal: 2 },
      housing_fund: { company: 12, personal: 12 },
    },
    baseMin: '4000',
    baseMax: '20000',
    status: 'active',
  },
];

const enrollments = [
  {
    id: 10,
    employeeId: 1,
    planId: 1,
    baseAmount: '5000',
    startMonth: '2026-12',
    month: '2026-12',
    status: 'insured',
    amounts: { pension: { company: 800, personal: 400 }, personalTotal: 1125 },
    employee: { id: 1, employeeNo: 'AP001', name: '张三', department: { id: 2, name: '技术部' } },
    plan: { id: 1, code: 'DEMO-BJ-2026', name: '演示-北京社保公积金', city: '北京' },
  },
];

beforeEach(() => {
  clearDataCache();
  mockCan.mockReset();
  (payrollApi.getInsurancePlans as jest.Mock).mockReset().mockResolvedValue({ code: 0, data: { list: plans, total: 1 } });
  (payrollApi.getInsuranceEnrollments as jest.Mock).mockReset().mockResolvedValue({ code: 0, data: { list: enrollments, total: 1 } });
});

describe('参保管理页', () => {
  it('展示方案列表与险种比例（单位/个人）', async () => {
    render(<SocialInsurancePage />);

    await waitFor(() => expect(screen.getAllByText('演示-北京社保公积金').length).toBeGreaterThan(0));
    // 养老 16% / 8%（单位 / 个人）
    expect(screen.getByText(/养老保险 16% \/ 8%/)).toBeInTheDocument();
    expect(screen.getByText('4,000.00 ~ 20,000.00')).toBeInTheDocument();
  });

  it('参保员工列表：员工、基数、个人承担合计、状态一屏可见', async () => {
    render(<SocialInsurancePage />);

    await waitFor(() => expect(screen.getByText(/张三（AP001）/)).toBeInTheDocument());
    expect(screen.getByText('5,000.00')).toBeInTheDocument();
    expect(screen.getByText(/1,125\.00 元\/月/)).toBeInTheDocument();
    // 方案「启用」 + 参保「在保」两个状态标签都在
    const tags = screen.getAllByTestId('status-tag').map((el) => el.textContent);
    expect(tags).toContain('启用');
    expect(tags).toContain('在保');
  });

  it('无登记月份显示「未登记的员工算薪不扣社保」空态提示', async () => {
    (payrollApi.getInsuranceEnrollments as jest.Mock).mockResolvedValue({ code: 0, data: { list: [], total: 0 } });
    render(<SocialInsurancePage />);

    await waitFor(() => expect(screen.getByText(/尚无参保登记/)).toBeInTheDocument());
    // 空态必须把业务后果说清楚：未登记 = 算薪不扣社保
    expect(screen.getByText(/未登记的员工算薪不扣社保/)).toBeInTheDocument();
  });

  it('无 payroll:manage 权限：写操作按钮不渲染（只读视图）', async () => {
    mockCan.mockImplementation((code?: string) => code !== 'payroll:manage');
    render(<SocialInsurancePage />);

    await waitFor(() => expect(screen.getByText('参保员工')).toBeInTheDocument());
    expect(screen.queryByText('参保登记')).not.toBeInTheDocument();
    expect(screen.queryByText('新增方案')).not.toBeInTheDocument();
  });
});

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import MyPayslipsPage from '@/features/payroll/pages/my-payslips';
import { payslipApi } from '@/services/payslip';
import { authApi } from '@/services/auth';
import { clearDataCache } from '@/hooks/use-cached-data';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// jsdom 不带 canvas 实现，画布组件每次挂载都会打一条 "Not implemented" 噪音；
// 这里显式返回 null，等价于「老浏览器拿不到 2d 上下文」的真实降级路径。
const getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext') as jest.SpyInstance;
beforeAll(() => getContextSpy.mockReturnValue(null));
afterAll(() => getContextSpy.mockRestore());

jest.mock('@/hooks/use-system-info', () => ({
  useSystemInfo: () => ({ info: { name: '雷犀科技', logoUrl: '' }, loading: false, revalidate: jest.fn() }),
}));

jest.mock('@/services/payslip', () => ({
  payslipApi: {
    getMyPayslips: jest.fn(),
    getMyPayslipDetail: jest.fn(),
    markAsViewed: jest.fn(),
    verifyPassword: jest.fn(),
    getMyYearSummary: jest.fn(),
    getMySignature: jest.fn(),
    signMyPayslip: jest.fn(),
  },
}));

jest.mock('@/services/auth', () => ({
  authApi: { getPrivacyPasswordStatus: jest.fn() },
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="page-container">{children}</div>,
}));

jest.mock('@/components/StatusTag', () => ({
  __esModule: true,
  default: ({ status }: any) => <span data-testid={`status-tag-${status}`}>{status}</span>,
}));

// 只保留页面真正用到的能力：行点击 + 单元格 render，避免整表组件干扰断言
jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, rowKey, onRowClick }: any) => (
    <table>
      <tbody>
        {data.map((row: any) => (
          <tr key={row[rowKey]} data-testid="table-row" onClick={() => onRowClick?.(row)}>
            {columns.map((c: any) => (
              <td key={c.dataIndex} data-testid={`cell-${row[rowKey]}-${c.dataIndex}`}>
                {c.render ? c.render(row[c.dataIndex], row) : row[c.dataIndex]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
}));

const payslip = {
  id: 1,
  month: '2026-08',
  status: 'unviewed',
  baseSalary: 5000,
  totalIncome: 5700,
  totalDeduction: 500,
  netSalary: 5200,
  createdAt: '2026-08-13T10:00:00+08:00',
};

const detail = {
  ...payslip,
  employeeNo: 'E001',
  employeeName: '张三',
  departmentName: '技术部',
  items: [{ code: 'BASE_SALARY', name: '基本工资', amount: 5000, type: 'income' }],
  adjustments: [],
};

const pendingSignature = {
  method: null,
  methodLabel: '未签字',
  status: 'pending',
  statusLabel: '待签字',
  signedAt: null,
  imageUrl: null,
  imageDataUrl: null,
};

const signedByClick = {
  method: 'click',
  methodLabel: '点击确认',
  status: 'signed',
  statusLabel: '已签字',
  signedAt: '2026-12-01T02:03:04.000Z',
  imageUrl: null,
  imageDataUrl: null,
};

const signedByHand = {
  ...signedByClick,
  method: 'handwriting',
  methodLabel: '手写签名',
  imageUrl: '/uploads/payslip-signature/payslip-1.png',
  imageDataUrl: PNG_DATA_URL,
};

/** 打开明细：点行 → 二级密码弹窗 → 输入登录密码 → 确认查看 */
async function openDetailWithPassword() {
  const user = userEvent.setup();
  await user.click((await screen.findAllByTestId('table-row'))[0]);
  await user.type(await screen.findByPlaceholderText(/请输入/), 'secret123');
  await user.click(screen.getByRole('button', { name: '确认查看' }));
  await waitFor(() => expect(payslipApi.getMyPayslipDetail).toHaveBeenCalledWith(1));
  return user;
}

describe('MyPayslipsPage — 工资条签字', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    (payslipApi.getMyPayslips as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { list: [payslip], total: 1, page: 1, pageSize: 20 },
    });
    (payslipApi.getMyPayslipDetail as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: detail });
    (payslipApi.markAsViewed as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: payslip });
    (payslipApi.verifyPassword as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { verified: true, expiresInSeconds: 300 },
    });
    (payslipApi.getMyYearSummary as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { year: '2026', months: 1, totalIncome: '5700.00', totalDeduction: '500.00', netSalary: '5200.00' },
    });
    (payslipApi.getMySignature as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: pendingSignature });
    (payslipApi.signMyPayslip as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: signedByClick });
    (authApi.getPrivacyPasswordStatus as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { enabled: false },
    });
  });

  it('未签时在明细弹窗给出两档入口与「待签字」状态', async () => {
    render(<MyPayslipsPage />);
    await openDetailWithPassword();

    const block = await screen.findByTestId('payslip-signature');
    expect(within(block).getByTestId('signature-status')).toHaveTextContent('待签字');
    expect(within(block).getByTestId('signature-click')).toBeInTheDocument();
    expect(within(block).getByTestId('signature-handwriting')).toBeInTheDocument();
  });

  it('点击确认：提交 click 方式，并刷新为「已签字 · 点击确认」', async () => {
    render(<MyPayslipsPage />);
    const user = await openDetailWithPassword();

    await waitFor(() => expect(payslipApi.getMySignature).toHaveBeenCalledWith(1));
    (payslipApi.getMySignature as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: signedByClick });

    await user.click(await screen.findByTestId('signature-click'));

    await waitFor(() => expect(payslipApi.signMyPayslip).toHaveBeenCalledWith(1, { method: 'click' }));
    // 签完必须重拉签字状态，否则页面钉死在「待签字」
    await waitFor(() => expect(payslipApi.getMySignature).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('signature-status')).toHaveTextContent('已签字 · 点击确认');
  });

  it('手写签名：打开画布弹窗，未落笔不能提交', async () => {
    render(<MyPayslipsPage />);
    const user = await openDetailWithPassword();

    await user.click(await screen.findByTestId('signature-handwriting'));

    expect(await screen.findByTestId('signature-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('signature-submit')).toBeDisabled();
  });

  it('已手写签名：展示笔迹图与状态，不再给签字入口', async () => {
    (payslipApi.getMySignature as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: signedByHand });

    render(<MyPayslipsPage />);
    await openDetailWithPassword();

    const block = await screen.findByTestId('payslip-signature');
    await waitFor(() => expect(within(block).getByTestId('signature-status')).toHaveTextContent('已签字 · 手写签名'));
    expect(within(block).getByRole('img', { name: '手写签名' })).toHaveAttribute('src', PNG_DATA_URL);
    expect(within(block).queryByTestId('signature-click')).toBeNull();
  });
});

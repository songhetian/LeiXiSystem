import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import ApprovalApprovedPage from '@/features/approval/pages/approved';
import { approvalApi } from '@/services/approval';
import { clearDataCache } from '@/hooks/use-cached-data';

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('@/services/approval', () => ({
  approvalApi: { listMyApproved: jest.fn() },
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="page-container">{children}</div>,
}));

jest.mock('@/components/StatusTag', () => ({
  __esModule: true,
  default: ({ status }: any) => <span data-testid={`status-${status}`}>{status}</span>,
}));

jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, rowKey, error, onRetry }: any) => (
    <div data-testid="pro-table" data-error={error ?? ''}>
      {error && onRetry && <button type="button" onClick={onRetry}>重试</button>}
      {data.map((row: any) => (
        <div key={row[rowKey]} data-testid="table-row">
          {columns.map((c: any) => (
            <span key={c.dataIndex} data-testid={`cell-${c.dataIndex}`}>
              {c.render ? c.render(row[c.dataIndex], row) : row[c.dataIndex]}
            </span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

jest.mock('@arco-design/web-react', () => {
  const Select = ({ children }: any) => <div data-testid="select">{children}</div>;
  Select.Option = ({ children, value }: any) => <option value={value}>{children}</option>;
  return {
    Select,
    Button: ({ children, onClick }: any) => (
      <button type="button" onClick={onClick}>{children}</button>
    ),
    Empty: ({ description }: any) => <div data-testid="empty">{description}</div>,
  };
});

const mockApproved = [
  {
    id: 1,
    instanceId: 101,
    title: '请假申请-张三',
    workflowName: '请假审批',
    applicantName: '张三',
    nodeName: '部门主管审批',
    action: 'approved',
    actionLabel: '已同意',
    actedAt: '2026-08-13T09:00:00+08:00',
    instanceStatus: 'approved',
  },
];

describe('ApprovalApprovedPage（已办审批）', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    (approvalApi.listMyApproved as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { list: mockApproved, total: 1, page: 1, pageSize: 20 },
    });
  });

  it('正常加载已办列表并渲染标题', async () => {
    render(<ApprovalApprovedPage />);
    expect(await screen.findByText('请假申请-张三')).toBeInTheDocument();
    expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
  });

  it('业务码非 0 时展示错误态（不误显示「暂无已办」），点击重试可恢复', async () => {
    (approvalApi.listMyApproved as jest.Mock).mockResolvedValueOnce({
      code: 500,
      message: '已办列表读取失败',
      data: null,
    });
    render(<ApprovalApprovedPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '已办列表读取失败');
    });
    expect(screen.queryByTestId('table-row')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('请假申请-张三')).toBeInTheDocument();
    expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
  });

  it('接口 reject 时展示错误信息', async () => {
    (approvalApi.listMyApproved as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
    render(<ApprovalApprovedPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '网络错误');
    });
  });

  it('点击标题跳转审批实例详情', async () => {
    render(<ApprovalApprovedPage />);
    fireEvent.click(await screen.findByText('请假申请-张三'));
    expect(mockPush).toHaveBeenCalledWith('/approval/instances/101');
  });
});

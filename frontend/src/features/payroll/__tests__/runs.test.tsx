import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import PayrollRunsPage from '@/features/payroll/pages/runs';
import { payrollApi } from '@/services/payroll';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/payroll', () => ({
  payrollApi: {
    getPayrollRuns: jest.fn(),
    createPayrollRun: jest.fn(),
    confirmPayrollRun: jest.fn(),
    publishPayrollRun: jest.fn(),
    recallPayrollRun: jest.fn(),
  },
}));

// 权限门：默认有 payroll:manage，个别用例切到无权限
const mockCan = jest.fn((_code?: string) => true);
jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: (perm: string) => mockCan(perm) }),
}));

// 二次确认按钮：真实组件会弹 Modal.confirm，这里直接触发 onConfirm，
// 同时把确认文案暴露成属性，便于断言「发布前告知影响范围」
jest.mock('@/components/ConfirmButton', () => ({
  __esModule: true,
  ConfirmButton: ({ children, onConfirm, title, content, disabled }: any) => (
    <button
      type="button"
      data-testid={`confirm-${title}`}
      data-confirm-content={content}
      disabled={disabled}
      onClick={() => onConfirm()}
    >
      {children}
    </button>
  ),
}));


jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ title, action, children }: any) => (
    <div data-testid="page-container">
      {title && <h2 data-testid="page-title">{title}</h2>}
      <div data-testid="page-action">{action}</div>
      <div data-testid="page-content">{children}</div>
    </div>
  ),
}));

jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, rowKey, loading, error, onRetry, searchFields, toolbar, pagination, onSearch, onPageChange }: any) => (
    <div data-testid="pro-table" data-loading={loading} data-error={error ?? ''}>
      {error && onRetry && <button type="button" onClick={onRetry}>重试</button>}
      {searchFields && (
        <div data-testid="search-area">
          {searchFields.map((f: any) => (
            <span key={f.key} data-testid={`search-${f.key}`}>{f.label}</span>
          ))}
        </div>
      )}
      {toolbar && (
        <div data-testid="toolbar">
          {toolbar.map((t: any) => (
            <button
              key={t.key}
              data-testid={`toolbar-${t.key}`}
              disabled={t.disabled}
              onClick={t.onClick}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <table>
        <thead>
          <tr>
            {columns.map((c: any) => (
              <th key={c.dataIndex} data-testid={`col-${c.dataIndex}`}>{c.title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row: any) => (
            <tr key={row[rowKey]} data-testid="table-row">
              {columns.map((c: any) => (
                <td key={c.dataIndex} data-testid={`cell-${row[rowKey]}-${c.dataIndex}`}>
                  {c.render ? c.render(row[c.dataIndex], row) : row[c.dataIndex]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {pagination && pagination !== false && (
        <div data-testid="pagination">
          <span data-testid="page-current">{pagination.current}</span>
          <span data-testid="page-total">{pagination.total}</span>
        </div>
      )}
    </div>
  ),
}));

jest.mock('@/components/StatusTag', () => ({
  __esModule: true,
  default: ({ status }: any) => (
    <span data-testid={`status-tag-${status}`}>{status}</span>
  ),
}));

jest.mock('@/features/payroll/components/RunDetailsModal', () => ({
  __esModule: true,
  default: ({ run, visible, onCancel }: any) =>
    visible && run ? (
      <div data-testid="run-details-modal" data-month={run.month}>
        批次明细 · {run.month}
        <button data-testid="run-details-close" onClick={onCancel}>关闭</button>
      </div>
    ) : null,
}));

jest.mock('@/components/ModalForm', () => ({
  __esModule: true,
  default: ({ visible, title, fields, onOk, onCancel, loading }: any) => (
    visible ? (
      <div data-testid="modal-form" data-title={title} data-loading={loading}>
        {fields?.map((f: any) => (
          <div key={f.key} data-testid={`modal-field-${f.key}`}>{f.label}</div>
        ))}
        <button data-testid="modal-ok" onClick={onOk}>确定</button>
        <button data-testid="modal-cancel" onClick={onCancel}>取消</button>
      </div>
    ) : null
  ),
}));

const mockRuns = [
  {
    id: 1,
    month: '2026-08',
    status: 'draft',
    totalEmployees: 10,
    totalAmount: 50000,
    createdByName: '管理员',
    createdAt: '2026-08-13T10:00:00+08:00',
  },
  {
    id: 2,
    month: '2026-07',
    status: 'confirmed',
    totalEmployees: 10,
    totalAmount: 52000,
    createdByName: '管理员',
    createdAt: '2026-07-31T10:00:00+08:00',
    confirmedByName: 'HR主管',
    confirmedAt: '2026-07-31T15:00:00+08:00',
  },
  {
    id: 3,
    month: '2026-06',
    status: 'published',
    totalEmployees: 10,
    totalAmount: 51000,
    createdByName: '管理员',
    createdAt: '2026-06-30T10:00:00+08:00',
    publishedByName: 'HR主管',
    publishedAt: '2026-06-30T15:00:00+08:00',
  },
];

describe('PayrollRunsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearDataCache();
    mockCan.mockReturnValue(true);
    (payrollApi.publishPayrollRun as jest.Mock).mockResolvedValue({ code: 0, message: 'ok' });
    (payrollApi.recallPayrollRun as jest.Mock).mockResolvedValue({ code: 0, message: 'ok' });
    (payrollApi.getPayrollRuns as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        list: mockRuns,
        total: 3,
        page: 1,
        pageSize: 20,
      },
    });
  });

  describe('正常用例', () => {
    it('不渲染冗余页面大标题（顶部已有全局面包屑）', async () => {
      render(<PayrollRunsPage />);
      expect(screen.queryByTestId('page-title')).toBeNull();
      // 等首屏请求落地，避免测试结束后 setState 落在 act 之外
      await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(3));
    });

    it('renders ProTable with payroll run columns', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('pro-table')).toBeInTheDocument();
      });
      expect(screen.getByTestId('col-month')).toHaveTextContent('月份');
      expect(screen.getByTestId('col-status')).toHaveTextContent('状态');
      expect(screen.getByTestId('col-totalEmployees')).toHaveTextContent('员工数');
      expect(screen.getByTestId('col-totalAmount')).toHaveTextContent('总金额');
      expect(screen.getByTestId('col-createdByName')).toHaveTextContent('创建人');
      expect(screen.getByTestId('col-createdAt')).toHaveTextContent('创建时间');
      expect(screen.getByTestId('col-actions')).toHaveTextContent('操作');
    });

    it('fetches payroll runs on mount', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(payrollApi.getPayrollRuns).toHaveBeenCalled();
      });
    });

    it('renders payroll run data in table', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });
      expect(screen.getByTestId('cell-1-month')).toHaveTextContent('2026-08');
      expect(screen.getByTestId('cell-1-totalEmployees')).toHaveTextContent('10');
      expect(screen.getByTestId('cell-1-totalAmount')).toHaveTextContent('¥ 50,000.00');
    });

    it('renders status tag for each run status', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });
      expect(screen.getAllByTestId('status-tag-draft').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('status-tag-confirmed').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('status-tag-published').length).toBeGreaterThan(0);
    });

    it('has 创建批次 button in toolbar', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('toolbar-create')).toBeInTheDocument();
      });
      expect(screen.getByTestId('toolbar-create')).toHaveTextContent('创建批次');
    });

    it('renders search fields for filtering', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('search-area')).toBeInTheDocument();
      });
      expect(screen.getByTestId('search-month')).toHaveTextContent('月份');
      expect(screen.getByTestId('search-status')).toHaveTextContent('状态');
    });

    it('shows pagination info', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('pagination')).toBeInTheDocument();
        expect(screen.getByTestId('page-total')).toHaveTextContent('3');
      });
    });
  });

  describe('批次明细', () => {
    it('点击明细打开 RunDetailsModal 并可关闭', async () => {
      const user = userEvent.setup();
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });
      await user.click(screen.getAllByText('明细')[0]);
      expect(screen.getByTestId('run-details-modal')).toHaveAttribute('data-month', '2026-08');
      await user.click(screen.getByTestId('run-details-close'));
      await waitFor(() => {
        expect(screen.queryByTestId('run-details-modal')).not.toBeInTheDocument();
      });
    });

    it('未打开明细时不渲染 RunDetailsModal', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(payrollApi.getPayrollRuns).toHaveBeenCalled();
      });
      expect(screen.queryByTestId('run-details-modal')).not.toBeInTheDocument();
    });

    it('「核对确认」进入批次明细勾选确认，不直接发确认请求', async () => {
      const user = userEvent.setup();
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });

      await user.click(screen.getByText('核对确认'));

      // 后端要求至少抽检 3 名员工，行内直接确认必然被 400 挡回，所以入口只能指向明细
      expect(screen.getByTestId('run-details-modal')).toHaveAttribute('data-month', '2026-08');
      expect(payrollApi.confirmPayrollRun).not.toHaveBeenCalled();
    });
  });

  describe('发布与撤回', () => {
    it('发布前二次确认，确认文案写明月份与影响人数，确认后调接口并刷新', async () => {
      const user = userEvent.setup();
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });

      const publishBtn = screen.getByTestId('confirm-发布工资条');
      expect(publishBtn).toHaveAttribute(
        'data-confirm-content',
        expect.stringContaining('2026-07'),
      );
      expect(publishBtn).toHaveAttribute(
        'data-confirm-content',
        expect.stringContaining('10 名员工'),
      );

      await user.click(publishBtn);
      await waitFor(() => expect(payrollApi.publishPayrollRun).toHaveBeenCalledWith(2));
      await waitFor(() => expect(payrollApi.getPayrollRuns).toHaveBeenCalledTimes(2));
    });

    it('撤回同样需要二次确认，确认后才调撤回接口', async () => {
      const user = userEvent.setup();
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });

      expect(screen.getByTestId('confirm-撤回工资条')).toHaveAttribute(
        'data-confirm-content',
        expect.stringContaining('需重新发布'),
      );

      await user.click(screen.getByTestId('confirm-撤回工资条'));
      await waitFor(() => expect(payrollApi.recallPayrollRun).toHaveBeenCalledWith(3));
    });
  });

  describe('权限门', () => {
    // 11.6-3：无权限写操作按钮不渲染（而非 disabled 灰置）
    it('无 payroll:manage 时创建/核对确认/发布/撤回不渲染，明细仍可见', async () => {
      mockCan.mockReturnValue(false);
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(3);
      });

      expect(screen.queryByTestId('toolbar-create')).not.toBeInTheDocument();
      expect(screen.queryByText('核对确认')).not.toBeInTheDocument();
      expect(screen.queryByTestId('confirm-发布工资条')).not.toBeInTheDocument();
      expect(screen.queryByTestId('confirm-撤回工资条')).not.toBeInTheDocument();
      // 只读角色仍可查看明细
      expect(screen.getAllByText('明细')[0].closest('button')).toBeEnabled();
    });

    it('权限判定使用 payroll:manage', async () => {
      render(<PayrollRunsPage />);
      await waitFor(() => expect(payrollApi.getPayrollRuns).toHaveBeenCalled());
      expect(mockCan).toHaveBeenCalledWith('payroll:manage');
    });
  });

  describe('创建批次', () => {
    it('opens create modal when create button clicked', async () => {
      const user = userEvent.setup();
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('toolbar-create')).toBeInTheDocument();
      });
      await user.click(screen.getByTestId('toolbar-create'));
      expect(screen.getByTestId('modal-form')).toBeInTheDocument();
      expect(screen.getByTestId('modal-form')).toHaveAttribute('data-title', '创建算薪批次');
    });

    it('calls createPayrollRun when modal ok clicked', async () => {
      const user = userEvent.setup();
      (payrollApi.createPayrollRun as jest.Mock).mockResolvedValue({
        code: 0,
        message: 'ok',
        data: { id: 4, month: '2026-09', status: 'draft' },
      });
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('toolbar-create')).toBeInTheDocument();
      });
      await user.click(screen.getByTestId('toolbar-create'));
      await user.click(screen.getByTestId('modal-ok'));
      await waitFor(() => {
        expect(payrollApi.createPayrollRun).toHaveBeenCalled();
      });
    });

    it('refreshes list after successful create', async () => {
      const user = userEvent.setup();
      (payrollApi.createPayrollRun as jest.Mock).mockResolvedValue({
        code: 0,
        data: { id: 4, month: '2026-09', status: 'draft' },
      });
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(payrollApi.getPayrollRuns).toHaveBeenCalledTimes(1);
      });
      await user.click(screen.getByTestId('toolbar-create'));
      await user.click(screen.getByTestId('modal-ok'));
      await waitFor(() => {
        expect(payrollApi.getPayrollRuns).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('时间展示', () => {
    it('创建时间按北京时间格式化，不泄漏 ISO 原始串', async () => {
      (payrollApi.getPayrollRuns as jest.Mock).mockResolvedValue({
        code: 0,
        message: 'ok',
        data: {
          list: [
            {
              id: 9,
              month: '2026-09',
              status: 'draft',
              totalEmployees: 1,
              totalAmount: 1,
              createdByName: '管理员',
              createdAt: '2026-09-28T10:36:44.000Z',
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        },
      });
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('table-row')).toHaveLength(1);
      });
      expect(screen.getByTestId('cell-9-createdAt')).toHaveTextContent('2026-09-28 18:36');
      expect(screen.queryByText(/2026-09-28T10:36:44/)).toBeNull();
    });
  });

  describe('边界用例', () => {
    it('shows loading state while fetching', () => {
      let resolveFn: (value: any) => void;
      (payrollApi.getPayrollRuns as jest.Mock).mockImplementation(
        () => new Promise((resolve) => { resolveFn = resolve; }),
      );
      render(<PayrollRunsPage />);
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-loading', 'true');
    });

    it('handles empty list', async () => {
      (payrollApi.getPayrollRuns as jest.Mock).mockResolvedValue({
        code: 0,
        data: { list: [], total: 0, page: 1, pageSize: 20 },
      });
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(payrollApi.getPayrollRuns).toHaveBeenCalled();
      });
      expect(screen.queryAllByTestId('table-row')).toHaveLength(0);
    });
  });

  describe('异常用例', () => {
    it('handles duplicate month error (code 3001)', async () => {
      const user = userEvent.setup();
      (payrollApi.createPayrollRun as jest.Mock).mockResolvedValue({
        code: 3001,
        message: '该月份批次已存在',
      });
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('toolbar-create')).toBeInTheDocument();
      });
      await user.click(screen.getByTestId('toolbar-create'));
      await user.click(screen.getByTestId('modal-ok'));
      await waitFor(() => {
        expect(payrollApi.createPayrollRun).toHaveBeenCalled();
      });
    });

    it('handles permission error (code 5003)', async () => {
      (payrollApi.getPayrollRuns as jest.Mock).mockResolvedValue({
        code: 5003,
        message: '无权限访问该数据',
      });
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('pro-table')).toHaveAttribute(
          'data-error',
          '无权限访问该数据',
        );
      });
    });

    it('接口 reject 展示错误信息，点击重试重新拉取成功', async () => {
      (payrollApi.getPayrollRuns as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
      render(<PayrollRunsPage />);
      await waitFor(() => {
        expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '网络错误');
      });
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
      await waitFor(() => {
        expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
      });
    });
  });
});

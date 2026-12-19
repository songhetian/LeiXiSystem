import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import ApprovalTodoPage from '@/features/approval/pages/todo';
import { approvalApi } from '@/services/approval';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/approval', () => ({
  approvalApi: {
    listTodos: jest.fn(),
    listMySubmissions: jest.fn(),
    approve: jest.fn(),
    reject: jest.fn(),
  },
}));


jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ title, children }: any) => (
    <div data-testid="page-container">
      {title && <h2 data-testid="page-title">{title}</h2>}
      <div data-testid="page-content">{children}</div>
    </div>
  ),
}));

jest.mock('@/components/StatusTag', () => ({
  __esModule: true,
  default: ({ status }: any) => (
    <span data-testid={`status-tag-${status}`}>{status}</span>
  ),
}));

// 页面已迁公共组件 ProTable（内部依赖 SearchForm/DatePicker 等），按仓库约定直接 mock
jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, rowKey, pagination, onPageChange, error, onRetry }: any) => (
    <div data-testid="table" data-error={error ?? ''}>
      {error && onRetry && <button type="button" onClick={onRetry}>重试</button>}
      <table>
        <thead>
          <tr>
            {columns.map((col: any) => (
              <th key={col.dataIndex} data-testid={`col-${col.dataIndex}`}>{col.title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row: any) => (
            <tr key={row[rowKey]} data-testid="table-row">
              {columns.map((col: any) => (
                <td key={col.dataIndex} data-testid={`cell-${row[rowKey]}-${col.dataIndex}`}>
                  {col.render ? col.render(row[col.dataIndex], row) : row[col.dataIndex]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {pagination && (
        <div data-testid="pagination">
          <span data-testid="page-current">{pagination.current}</span>
          <span data-testid="page-total">{pagination.total}</span>
          <button
            data-testid="page-prev"
            onClick={() => onPageChange?.(pagination.current - 1, pagination.pageSize)}
          >上一页</button>
          <button
            data-testid="page-next"
            onClick={() => onPageChange?.(pagination.current + 1, pagination.pageSize)}
          >下一页</button>
        </div>
      )}
    </div>
  ),
}));

jest.mock('@arco-design/web-react', () => {
  const Button = ({ children, onClick, type }: any) => (
    <button type="button" data-testid={`btn-${children}`} onClick={onClick}>
      {children}
    </button>
  );

  const Modal = ({ visible, title, onOk, onCancel, confirmLoading, okText, cancelText, children }: any) => {
    if (!visible) return null;
    return (
      <div role="dialog" data-testid="action-modal" data-confirm-loading={confirmLoading}>
        <div data-testid="modal-title">{title}</div>
        <div data-testid="modal-body">{children}</div>
        <button data-testid="modal-cancel" onClick={onCancel}>{cancelText || '取消'}</button>
        <button data-testid="modal-ok" onClick={onOk} disabled={confirmLoading}>
          {okText || '确定'}
        </button>
      </div>
    );
  };

  const TextArea = ({ value, onChange, placeholder, style }: any) => (
    <textarea
      data-testid="comment-textarea"
      value={value || ''}
      placeholder={placeholder}
      onChange={(e) => onChange?.(e.target.value)}
      style={style}
    />
  );

  const Input = { TextArea };

  const Card = ({ children, style }: any) => (
    <div data-testid="card" style={style}>{children}</div>
  );

  const Table = ({ columns, data, rowKey, loading, pagination }: any) => {
    const onPageChange = pagination?.onChange;
    return (
    <div data-testid="table" data-loading={loading}>
      <table>
        <thead>
          <tr>
            {columns.map((col: any) => (
              <th key={col.dataIndex} data-testid={`col-${col.dataIndex}`}>{col.title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row: any) => (
            <tr key={row[rowKey]} data-testid="table-row">
              {columns.map((col: any) => (
                <td key={col.dataIndex} data-testid={`cell-${row[rowKey]}-${col.dataIndex}`}>
                  {col.render ? col.render(row[col.dataIndex], row) : row[col.dataIndex]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {pagination && (
        <div data-testid="pagination">
          <span data-testid="page-current">{pagination.current}</span>
          <span data-testid="page-total">{pagination.total}</span>
          <button
            data-testid="page-prev"
            onClick={() => onPageChange?.(pagination.current - 1, pagination.pageSize)}
          >上一页</button>
          <button
            data-testid="page-next"
            onClick={() => onPageChange?.(pagination.current + 1, pagination.pageSize)}
          >下一页</button>
        </div>
      )}
    </div>
  );
  };

  const Tag = ({ color, children }: any) => (
    <span data-testid="tag" data-color={color}>{children}</span>
  );

  const Space = ({ children }: any) => <div data-testid="space">{children}</div>;

  const Message = {
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
  };

  return { Button, Modal, TextArea, Input, Card, Table, Tag, Space, Message };
});

const mockTodos = [
  { id: 1, instanceId: 101, title: '请假申请-张三', workflowName: '请假审批', submitterName: '张三', submitterDepartment: '技术部', submitTime: '2026-08-13T09:00:00+08:00', currentNodeName: '部门主管审批', status: 'pending' },
  { id: 2, instanceId: 102, title: '加班申请-李四', workflowName: '加班审批', submitterName: '李四', submitterDepartment: '产品部', submitTime: '2026-08-12T14:00:00+08:00', currentNodeName: '部门主管审批', status: 'pending' },
];

describe('ApprovalTodoPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // useCachedData 模块级共享缓存需在用例间清空，防止缓存串数据
    clearDataCache();
    (approvalApi.listTodos as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: mockTodos, total: 2, page: 1, pageSize: 20 },
    });
  });

  describe('正常用例', () => {
    it('不渲染冗余页面大标题（顶部已有全局面包屑）', () => {
      render(<ApprovalTodoPage />);
      expect(screen.queryByTestId('page-title')).toBeNull();
    });

    /**
     * 页面级 Tab（待办 / 已办 / 我的申请）由 approval/mine.tsx 的 MergedTabs 承担。
     * 本组件再自带 Tabs 会变成 Tab 套 Tab，且「我的申请」内外两层各有一份，
     * 因此这里确认它只渲染待办列表。
     */
    it('不自带 Tabs（页面级 Tab 在 MergedTabs 层）', () => {
      render(<ApprovalTodoPage />);
      expect(screen.queryByTestId('tabs')).toBeNull();
      expect(screen.queryByTestId('tab-todos')).toBeNull();
    });

    it('loads todo list on mount', async () => {
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(approvalApi.listTodos).toHaveBeenCalled();
      });
    });
  });

  describe('待办列表', () => {
    it('renders todo items with correct columns', async () => {
      render(<ApprovalTodoPage />);
      // 数据层已迁 useCachedData（异步 setState），等数据渲染后再断言
      await screen.findByText('请假申请-张三');
      expect(screen.getByText('加班申请-李四')).toBeInTheDocument();
    });

    it('renders workflow name and submitter info', async () => {
      render(<ApprovalTodoPage />);
      await screen.findByText('请假审批');
      expect(screen.getByText('张三')).toBeInTheDocument();
      expect(screen.getByText('技术部')).toBeInTheDocument();
    });

    it('renders status tag for pending items', async () => {
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('status-tag-pending').length).toBeGreaterThan(0);
      });
    });

    it('has 同意 and 驳回 buttons on todo items', async () => {
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-同意').length).toBeGreaterThan(0);
      });
      expect(screen.getAllByTestId('btn-驳回').length).toBeGreaterThan(0);
    });
  });

  describe('审批操作', () => {
    it('opens approve modal when 同意 clicked', async () => {
      const user = userEvent.setup();
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-同意').length).toBeGreaterThan(0);
      });
      const approveBtn = screen.getAllByTestId('btn-同意')[0];
      await user.click(approveBtn);
      expect(screen.getByTestId('action-modal')).toBeInTheDocument();
      expect(screen.getByTestId('modal-title')).toHaveTextContent('同意');
    });

    it('opens reject modal when 驳回 clicked', async () => {
      const user = userEvent.setup();
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-驳回').length).toBeGreaterThan(0);
      });
      const rejectBtn = screen.getAllByTestId('btn-驳回')[0];
      await user.click(rejectBtn);
      expect(screen.getByTestId('action-modal')).toBeInTheDocument();
      expect(screen.getByTestId('modal-title')).toHaveTextContent('驳回');
    });

    it('calls approve API when confirming approve', async () => {
      const user = userEvent.setup();
      (approvalApi.approve as jest.Mock).mockResolvedValue({
        code: 0,
        message: 'ok',
      });
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-同意').length).toBeGreaterThan(0);
      });
      const approveBtn = screen.getAllByTestId('btn-同意')[0];
      await user.click(approveBtn);
      await user.click(screen.getByTestId('modal-ok'));
      expect(approvalApi.approve).toHaveBeenCalled();
    });

    it('calls reject API when confirming reject with comment', async () => {
      const user = userEvent.setup();
      (approvalApi.reject as jest.Mock).mockResolvedValue({
        code: 0,
        message: 'ok',
      });
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-驳回').length).toBeGreaterThan(0);
      });
      const rejectBtn = screen.getAllByTestId('btn-驳回')[0];
      await user.click(rejectBtn);
      await user.click(screen.getByTestId('modal-ok'));
      expect(approvalApi.reject).toHaveBeenCalled();
    });

    it('refreshes todo list after successful approve', async () => {
      const user = userEvent.setup();
      (approvalApi.approve as jest.Mock).mockResolvedValue({ code: 0 });
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(approvalApi.listTodos).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-同意').length).toBeGreaterThan(0);
      });
      const approveBtn = screen.getAllByTestId('btn-同意')[0];
      await user.click(approveBtn);
      await user.click(screen.getByTestId('modal-ok'));
      await waitFor(() => {
        expect(approvalApi.listTodos).toHaveBeenCalledTimes(2);
      });
    });

    it('closes modal on cancel', async () => {
      const user = userEvent.setup();
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-同意').length).toBeGreaterThan(0);
      });
      const approveBtn = screen.getAllByTestId('btn-同意')[0];
      await user.click(approveBtn);
      expect(screen.getByTestId('action-modal')).toBeInTheDocument();
      await user.click(screen.getByTestId('modal-cancel'));
      expect(screen.queryByTestId('action-modal')).not.toBeInTheDocument();
    });
  });

  describe('边界用例', () => {
    it('handles empty todo list', async () => {
      (approvalApi.listTodos as jest.Mock).mockResolvedValue({
        code: 0,
        data: { list: [], total: 0, page: 1, pageSize: 20 },
      });
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(approvalApi.listTodos).toHaveBeenCalled();
      });
      expect(screen.queryByText('请假申请-张三')).not.toBeInTheDocument();
    });
  });

  describe('异常用例', () => {
    it('handles already approved error (code 3001)', async () => {
      const user = userEvent.setup();
      (approvalApi.approve as jest.Mock).mockResolvedValue({
        code: 3001,
        message: '该审批已被处理',
      });
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getAllByTestId('btn-同意').length).toBeGreaterThan(0);
      });
      const approveBtn = screen.getAllByTestId('btn-同意')[0];
      await user.click(approveBtn);
      await user.click(screen.getByTestId('modal-ok'));
      await waitFor(() => {
        expect(approvalApi.approve).toHaveBeenCalled();
      });
    });
  });

  describe('错误态与重试', () => {
    it('接口 reject 时展示错误信息，点击重试重新拉取成功', async () => {
      (approvalApi.listTodos as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('table')).toHaveAttribute('data-error', '网络错误');
      });
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
      await waitFor(() => {
        expect(screen.getByTestId('table')).toHaveAttribute('data-error', '');
        expect(screen.getAllByTestId('table-row')).toHaveLength(2);
      });
    });

    it('业务码非 0 时按错误态处理，不渲染成空列表', async () => {
      (approvalApi.listTodos as jest.Mock).mockResolvedValueOnce({
        code: 500,
        message: '待办列表读取失败',
        data: null,
      });
      render(<ApprovalTodoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('table')).toHaveAttribute('data-error', '待办列表读取失败');
      });
      expect(screen.queryAllByTestId('table-row')).toHaveLength(0);
    });
  });
});

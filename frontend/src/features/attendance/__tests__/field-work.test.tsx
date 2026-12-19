import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import FieldWorkPage from '@/features/attendance/pages/field-work';
import { attendanceApi } from '@/services/attendance';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    listFieldWorks: jest.fn(),
    createFieldWork: jest.fn(),
    submitFieldWork: jest.fn(),
    cancelFieldWork: jest.fn(),
  },
}));

jest.mock('@arco-design/web-react', () => {
  const actual = jest.requireActual('@arco-design/web-react');
  return {
    ...actual,
    Message: { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() },
  };
});

jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: () => true }),
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="page-container">{children}</div>,
}));

jest.mock('@/components/ConfirmButton', () => ({
  ConfirmButton: ({ children, onConfirm }: any) => (
    <button type="button" data-testid={`confirm-${children}`} onClick={() => onConfirm()}>
      {children}
    </button>
  ),
}));

jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({
    columns,
    data,
    loading,
    error,
    onRetry,
    searchFields = [],
    toolbar = [],
    pagination,
    onSearch,
    emptyElement,
  }: any) => (
    <div
      data-testid="pro-table"
      data-loading={String(!!loading)}
      data-error={error ?? ''}
      data-rows={data.length}
      data-total={pagination?.total ?? 0}
    >
      {searchFields.map((f: any) => (
        <span key={f.key} data-testid={`search-${f.key}`} data-type={f.type}>
          {f.label}
        </span>
      ))}
      <button
        type="button"
        data-testid="trigger-search"
        onClick={() =>
          onSearch?.({
            type: 'outing',
            status: 'approved',
            startDate: '2026-12-01',
            endDate: '2026-12-18',
          })
        }
      >
        查询
      </button>
      {error && onRetry && (
        <button type="button" onClick={onRetry}>
          重试
        </button>
      )}
      {toolbar.map((t: any) => (
        <button key={t.key} type="button" data-testid={`toolbar-${t.key}`} onClick={t.onClick}>
          {t.label}
        </button>
      ))}
      {data.length === 0 ? emptyElement : null}
      {data.map((row: any) => (
        <div key={row.id} data-testid="table-row">
          {columns.map((c: any) => (
            <span key={c.dataIndex} data-testid={`cell-${row.id}-${c.dataIndex}`}>
              {c.render ? c.render(row[c.dataIndex], row, 0) : row[c.dataIndex]}
            </span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

jest.mock('@/components/ModalForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ visible, title, fields, onOk, onCancel }: any) => {
      const [values, setValues] = React.useState({} as Record<string, any>);
      React.useEffect(() => {
        if (visible) setValues({});
      }, [visible]);
      if (!visible) return null;
      return (
        <div data-testid="modal-form" data-title={title}>
          {fields.map((f: any) => (
            <div key={f.key} data-testid={`field-${f.key}`}>
              <span>{f.label}</span>
              <input
                data-testid={`input-${f.key}`}
                value={values[f.key] ?? ''}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            </div>
          ))}
          <button type="button" data-testid="modal-ok" onClick={() => onOk(values)}>
            确定
          </button>
          <button type="button" data-testid="modal-cancel" onClick={onCancel}>
            取消
          </button>
        </div>
      );
    },
  };
});

const pendingRow = {
  id: 1,
  employeeId: 1,
  employeeName: '张三',
  employeeNo: 'E001',
  departmentName: '研发部',
  type: 'outing',
  typeLabel: '外出',
  startTime: '2026-12-20T01:00:00.000Z',
  endTime: '2026-12-20T10:00:00.000Z',
  days: 1,
  reason: '拜访客户',
  status: 'pending',
  statusLabel: '待提交',
  approvalInstanceId: null,
  approvedAt: null,
  createdAt: '2026-12-18T02:00:00.000Z',
};

const approvingRow = {
  ...pendingRow,
  id: 2,
  type: 'trip',
  typeLabel: '出差',
  reason: '外地出差',
  status: 'approving',
  statusLabel: '审批中',
};

describe('FieldWorkPage（外勤申请）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearDataCache();
    (attendanceApi.listFieldWorks as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [pendingRow, approvingRow], total: 2, page: 1, pageSize: 20 },
    });
    (attendanceApi.createFieldWork as jest.Mock).mockResolvedValue({ code: 0, data: pendingRow });
    (attendanceApi.submitFieldWork as jest.Mock).mockResolvedValue({ code: 0, data: pendingRow });
    (attendanceApi.cancelFieldWork as jest.Mock).mockResolvedValue({ code: 0, data: approvingRow });
  });

  it('挂载后按分页参数加载列表并渲染类型/时间/事由/状态', async () => {
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    expect(attendanceApi.listFieldWorks).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
    expect(screen.getByTestId('cell-1-type')).toHaveTextContent('外出');
    expect(screen.getByTestId('cell-1-startTime')).toHaveTextContent('2026-12-20 09:00');
    expect(screen.getByTestId('cell-1-reason')).toHaveTextContent('拜访客户');
    expect(screen.getByTestId('cell-1-status')).toHaveTextContent('待提交');
    expect(screen.getByTestId('cell-2-type')).toHaveTextContent('出差');
    expect(screen.getByTestId('cell-2-status')).toHaveTextContent('审批中');
  });

  it('提供类型/状态/起止日期筛选字段，查询时透传筛选条件', async () => {
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    expect(screen.getByTestId('search-type')).toHaveTextContent('类型');
    expect(screen.getByTestId('search-status')).toHaveTextContent('状态');
    expect(screen.getByTestId('search-startDate')).toHaveTextContent('开始日期');
    expect(screen.getByTestId('search-endDate')).toHaveTextContent('结束日期');

    fireEvent.click(screen.getByTestId('trigger-search'));
    await waitFor(() =>
      expect(attendanceApi.listFieldWorks).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        type: 'outing',
        status: 'approved',
        startDate: '2026-12-01',
        endDate: '2026-12-18',
      }),
    );
  });

  it('加载中展示 loading 状态', async () => {
    let resolveFn: (value: any) => void;
    (attendanceApi.listFieldWorks as jest.Mock).mockImplementation(
      () => new Promise((resolve) => { resolveFn = resolve; }),
    );
    render(<FieldWorkPage />);
    expect(screen.getByTestId('pro-table')).toHaveAttribute('data-loading', 'true');
    await act(async () => {
      resolveFn!({ code: 0, data: { list: [], total: 0, page: 1, pageSize: 20 } });
    });
  });

  it('空列表展示空态文案', async () => {
    (attendanceApi.listFieldWorks as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [], total: 0, page: 1, pageSize: 20 },
    });
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getByText('暂无外勤申请')).toBeInTheDocument());
    expect(screen.queryAllByTestId('table-row')).toHaveLength(0);
  });

  it('接口异常时展示错误态，点击重试可恢复', async () => {
    (attendanceApi.listFieldWorks as jest.Mock)
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce({
        code: 0,
        data: { list: [pendingRow], total: 1, page: 1, pageSize: 20 },
      });
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '网络错误'));

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
      expect(screen.getAllByTestId('table-row')).toHaveLength(1);
    });
  });

  it('业务码非 0 时按错误态处理，不伪装成空列表', async () => {
    (attendanceApi.listFieldWorks as jest.Mock).mockResolvedValue({
      code: 500,
      message: '外勤申请读取失败',
      data: null,
    });
    render(<FieldWorkPage />);
    await waitFor(() =>
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '外勤申请读取失败'),
    );
  });

  it('新建弹窗填写类型/起止时间/事由后调用创建接口并刷新列表', async () => {
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    fireEvent.click(screen.getByTestId('toolbar-add'));
    expect(screen.getByTestId('modal-form')).toHaveAttribute('data-title', '新建外勤申请');
    expect(screen.getByTestId('field-type')).toHaveTextContent('类型');
    expect(screen.getByTestId('field-startTime')).toHaveTextContent('开始时间');
    expect(screen.getByTestId('field-endTime')).toHaveTextContent('结束时间');
    expect(screen.getByTestId('field-reason')).toHaveTextContent('事由');

    fireEvent.change(screen.getByTestId('input-type'), { target: { value: 'outing' } });
    fireEvent.change(screen.getByTestId('input-startTime'), { target: { value: '2026-12-20 09:00' } });
    fireEvent.change(screen.getByTestId('input-endTime'), { target: { value: '2026-12-20 18:00' } });
    fireEvent.change(screen.getByTestId('input-reason'), { target: { value: '拜访客户' } });
    fireEvent.click(screen.getByTestId('modal-ok'));

    await waitFor(() =>
      expect(attendanceApi.createFieldWork).toHaveBeenCalledWith({
        type: 'outing',
        startTime: '2026-12-20 09:00',
        endTime: '2026-12-20 18:00',
        reason: '拜访客户',
      }),
    );
    await waitFor(() => expect(attendanceApi.listFieldWorks).toHaveBeenCalledTimes(2));
  });

  it('待提交记录可提交审批，成功后刷新列表', async () => {
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    fireEvent.click(screen.getByTestId('cell-1-actions').querySelector('button')!);
    await waitFor(() => expect(attendanceApi.submitFieldWork).toHaveBeenCalledWith(1));
    await waitFor(() => expect(attendanceApi.listFieldWorks).toHaveBeenCalledTimes(2));
  });

  it('审批中记录可撤销，成功后刷新列表', async () => {
    (attendanceApi.listFieldWorks as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [approvingRow], total: 1, page: 1, pageSize: 20 },
    });
    render(<FieldWorkPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    fireEvent.click(screen.getByTestId('confirm-撤销'));
    await waitFor(() => expect(attendanceApi.cancelFieldWork).toHaveBeenCalledWith(2));
    await waitFor(() => expect(attendanceApi.listFieldWorks).toHaveBeenCalledTimes(2));
  });
});

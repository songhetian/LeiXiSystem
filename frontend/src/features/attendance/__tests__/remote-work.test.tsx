import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import RemoteWorkPage from '@/features/attendance/pages/remote-work';
import { attendanceApi } from '@/services/attendance';
import { employeeApi } from '@/services/employee';
import { clearDataCache } from '@/hooks/use-cached-data';
import { Message } from '@arco-design/web-react';

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    listRemoteWorks: jest.fn(),
    createRemoteWork: jest.fn(),
    cancelRemoteWork: jest.fn(),
    removeRemoteWork: jest.fn(),
  },
}));

jest.mock('@/services/employee', () => ({
  employeeApi: {
    getOptions: jest.fn().mockResolvedValue({ code: 0, data: [] }),
  },
}));

jest.mock('@/hooks/use-departments', () => ({
  useDepartments: () => ({ departments: [{ id: 3, name: '运营部' }] }),
}));

jest.mock('@arco-design/web-react', () => {
  const actual = jest.requireActual('@arco-design/web-react');
  return {
    ...actual,
    Message: { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() },
  };
});

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div>{children}</div>,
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
  default: ({ columns, data, searchFields = [], toolbar = [], emptyElement }: any) => (
    <div data-testid="pro-table">
      {searchFields.map((f: any) => (
        <span key={f.key} data-testid={`search-${f.key}`} data-type={f.type}>
          {f.label}
        </span>
      ))}
      {toolbar.map((t: any) => (
        <button key={t.key} type="button" data-testid={`toolbar-${t.key}`} onClick={t.onClick}>
          {t.label}
        </button>
      ))}
      {data.length === 0 ? emptyElement : null}
      {data.map((row: any) => (
        <div key={row.id} data-testid={`row-${row.id}`}>
          {columns.map((c: any) => (
            <span key={c.dataIndex} data-testid={`cell-${row.id}-${c.dataIndex}`}>
              {c.render ? c.render(row[c.dataIndex], row) : row[c.dataIndex]}
            </span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

const activeRow = {
  id: 1,
  scopeType: 'employee',
  scopeLabel: '员工',
  employeeId: 7,
  employeeName: '张三',
  employeeNo: 'ABCD2345',
  departmentId: null,
  departmentName: '运营部',
  type: 'home',
  typeLabel: '居家办公',
  startTime: '2026-12-22T01:00:00.000Z',
  endTime: '2026-12-23T10:00:00.000Z',
  city: null,
  address: null,
  note: null,
  status: 'active',
  effectiveStatus: 'active',
  effectiveStatusLabel: '生效中',
  createdAt: '2026-12-22T00:00:00.000Z',
};

const expiredRow = {
  ...activeRow,
  id: 2,
  type: 'remote',
  typeLabel: '异地办公',
  city: '上海市',
  address: '浦东新区张江路 1 号',
  effectiveStatus: 'expired',
  effectiveStatusLabel: '已过期',
};

describe('RemoteWorkPage 居家/异地办公授权管理', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    (employeeApi.getOptions as jest.Mock).mockResolvedValue({ code: 0, data: [] });
    (attendanceApi.listRemoteWorks as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [activeRow, expiredRow], total: 2, page: 1, pageSize: 20 },
    });
  });

  it('展示授权列表、生效状态与异地城市地址，并带生效状态筛选项', async () => {
    render(<RemoteWorkPage />);
    expect(await screen.findByTestId('row-1')).toBeInTheDocument();
    expect(screen.getByTestId('cell-1-effectiveStatus')).toHaveTextContent('生效中');
    expect(screen.getByTestId('cell-2-effectiveStatus')).toHaveTextContent('已过期');
    expect(screen.getByTestId('cell-2-address')).toHaveTextContent('上海市 浦东新区张江路 1 号');
    expect(screen.getByTestId('cell-1-address')).toHaveTextContent('不限');
    const statusField = screen.getByTestId('search-effectiveStatus');
    expect(statusField).toHaveAttribute('data-type', 'select');
  });

  it('生效中的授权可「结束授权」，调用 cancelRemoteWork 并刷新列表', async () => {
    (attendanceApi.cancelRemoteWork as jest.Mock).mockResolvedValue({ code: 0, data: { success: true } });
    const user = userEvent.setup();
    render(<RemoteWorkPage />);
    await screen.findByTestId('row-1');

    // 生效中/未开始才显示结束授权；已过期不显示
    expect(screen.getByTestId('confirm-结束授权')).toBeInTheDocument();
    await user.click(screen.getByTestId('confirm-结束授权'));

    await waitFor(() => {
      expect(attendanceApi.cancelRemoteWork).toHaveBeenCalledWith(1);
    });
    expect(attendanceApi.listRemoteWorks).toHaveBeenCalledTimes(2);
  });

  it('新增授权未选择员工时提示并阻止提交', async () => {
    const user = userEvent.setup();
    render(<RemoteWorkPage />);
    await screen.findByTestId('row-1');

    await user.click(screen.getByTestId('toolbar-add'));
    expect(await screen.findByText('新增居家/异地办公授权')).toBeInTheDocument();
    const okBtn = document.querySelector('[role="dialog"] .arco-btn-primary') as HTMLButtonElement;
    await user.click(okBtn);
    await waitFor(() => {
      expect(Message.warning).toHaveBeenCalledWith('请选择员工');
    });
    expect(attendanceApi.createRemoteWork).not.toHaveBeenCalled();
  });
});

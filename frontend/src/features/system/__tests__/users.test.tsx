import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import SystemUsersPage from '@/features/system/pages/users';
import { systemApi } from '@/services/system';
import { useAuthStore } from '@/store/auth';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/system', () => ({
  systemApi: {
    listUsers: jest.fn(),
    listRoles: jest.fn(),
    createUser: jest.fn(),
    updateUser: jest.fn(),
    deleteUser: jest.fn(),
    assignUserRoles: jest.fn(),
    batchCreateEmployeeAccounts: jest.fn(),
    exportEmployeeAccounts: jest.fn(),
  },
}));

jest.mock('@/services/employee', () => ({
  employeeApi: {
    getOptions: jest.fn().mockResolvedValue({ code: 0, data: [] }),
  },
}));

// 按钮级权限走真实 usePermission + PermissionGate，仅 mock auth store 的用户与权限点
jest.mock('@/store/auth', () => ({ useAuthStore: jest.fn() }));
const mockUseAuthStore = jest.mocked(useAuthStore);

jest.mock('@/hooks/use-departments', () => ({
  useDepartments: () => ({ departments: [] }),
  usePositions: () => ({ positions: [] }),
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div>{children}</div>,
}));

// 精简 ProTable：渲染工具栏按钮 + 行数据（columns.render 直接调用），便于断言按钮级权限
jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, rowKey, toolbar, error, onRetry }: any) => (
    <div data-testid="pro-table" data-error={error ?? ''}>
      {error && onRetry && <button type="button" onClick={onRetry}>重试</button>}
      {(toolbar || []).map((a: any) => (
        <button key={a.key} onClick={a.onClick}>{a.label}</button>
      ))}
      <table>
        <tbody>
          {(data || []).map((row: any) => (
            <tr key={String(row[rowKey || 'id'])}>
              {columns.map((c: any) => (
                <td key={c.dataIndex}>{c.render ? c.render(row[c.dataIndex], row) : row[c.dataIndex]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
}));

const mockUsers = [
  {
    id: 1,
    username: 'admin',
    name: '系统管理员',
    status: 'active',
    roles: [{ id: 1, name: '管理员' }],
    createdAt: '2026-01-01T00:00:00Z',
  },
];

describe('用户管理 · 按钮级权限（REFACTOR_PLAN 11.6-3）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // 使用 useCachedData 的页面测试必须清空共享缓存，防止跨用例串数据
    clearDataCache();
    (systemApi.listUsers as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: mockUsers, page: 1, pageSize: 20, total: 1 },
    });
    (systemApi.listRoles as jest.Mock).mockResolvedValue({ code: 0, data: [] });
  });

  it('admin（含 system:user:manage）渲染新建/编辑/分配角色/删除按钮', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:user:manage'] },
    } as any); return typeof sel === 'function' ? sel(state) : state; });
    render(<SystemUsersPage />);
    expect(await screen.findByText('系统管理员')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建用户' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '分配角色' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除' })).toBeInTheDocument();
  });

  it('无 system:user:manage 时新建/编辑/分配角色/删除按钮不渲染', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 2, username: 'staff', name: '王小明', permissions: ['system:user:view'] },
    } as any); return typeof sel === 'function' ? sel(state) : state; });
    render(<SystemUsersPage />);
    // 列表数据仍可见（只读），但全部写操作按钮被 PermissionGate 隐藏
    expect(await screen.findByText('系统管理员')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建用户' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '分配角色' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
  });

  it('用户列表业务码非 0 时展示错误态，点击重试可恢复', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:user:manage'] },
    } as any); return typeof sel === 'function' ? sel(state) : state; });
    (systemApi.listUsers as jest.Mock).mockResolvedValueOnce({
      code: 500,
      message: '用户列表读取失败',
      data: null,
    });
    render(<SystemUsersPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '用户列表读取失败');
    });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('系统管理员')).toBeInTheDocument();
    expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
  });

  it('用户列表接口 reject 时展示错误信息', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:user:view'] },
    } as any); return typeof sel === 'function' ? sel(state) : state; });
    (systemApi.listUsers as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
    render(<SystemUsersPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '网络错误');
    });
  });

  it('有权限时可按范围批量开通账号，并导出带水印 Excel 清单', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:user:manage'] },
    } as any); return typeof sel === 'function' ? sel(state) : state; });
    (systemApi.batchCreateEmployeeAccounts as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        accounts: [
          {
            employeeId: 1,
            name: '程继伟',
            employeeNo: 'NQDS2598',
            username: '程继伟',
            initialPassword: 'InitPass23',
            role: 'staff',
          },
        ],
        skipped: 2,
        total: 1,
      },
    });
    (systemApi.exportEmployeeAccounts as jest.Mock).mockResolvedValue(new Blob(['xlsx']));

    const user = userEvent.setup();
    render(<SystemUsersPage />);
    await screen.findByText('系统管理员');
    await user.click(screen.getByRole('button', { name: '批量开通员工账号' }));

    // 范围选择弹窗出现，默认全部未开通员工
    expect(await screen.findByText('开通范围')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '开始开通' }));

    await waitFor(() => {
      expect(systemApi.batchCreateEmployeeAccounts).toHaveBeenCalledWith({});
    });
    expect(await screen.findByText(/成功开通 1 个/)).toBeInTheDocument();
    expect(screen.getByText('InitPass23')).toBeInTheDocument();
    // 关闭提醒 + 下载走带水印 Excel 导出接口
    expect(screen.getByText(/关闭后将无法再次查看/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '下载账号清单（Excel）' }));
    await waitFor(() => {
      expect(systemApi.exportEmployeeAccounts).toHaveBeenCalledWith([
        expect.objectContaining({ username: '程继伟', initialPassword: 'InitPass23' }),
      ]);
    });
  });

  it('无 system:user:manage 时不展示「批量开通员工账号」', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 2, username: 'staff', name: '王小明', permissions: ['system:user:view'] },
    } as any); return typeof sel === 'function' ? sel(state) : state; });
    render(<SystemUsersPage />);
    await screen.findByText('系统管理员');
    expect(screen.queryByRole('button', { name: '批量开通员工账号' })).not.toBeInTheDocument();
  });
});

import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ProtectedRoute from '@/components/ProtectedRoute';
import { useAuthStore } from '@/store/auth';
import { usePathname, useRouter } from 'next/navigation';

const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockPathname = '/';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  usePathname: () => mockPathname,
}));

jest.mock('@/store/auth', () => ({
  useAuthStore: jest.fn(),
}));

// 启动态会展示系统品牌信息：测试里给固定值，避免真实请求干扰
jest.mock('@/hooks/use-system-info', () => ({
  useSystemInfo: () => ({
    info: { name: '雷犀管理系统', logoUrl: '' },
    loading: false,
    revalidate: jest.fn(),
  }),
}));

describe('ProtectedRoute', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockPush.mockClear();
    mockPathname = '/';
  });

  describe('认证检查', () => {
    it('已认证时渲染子内容', () => {
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = ({
        isAuthenticated: true,
        checkAuth: () => Promise.resolve(true),
        user: { permissions: [] },
      }); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="protected-content">Secret</div>
        </ProtectedRoute>,
      );

      expect(screen.getByTestId('protected-content')).toBeInTheDocument();
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('未认证时重定向到登录页', async () => {
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = ({
        isAuthenticated: false,
        checkAuth: () => Promise.resolve(false),
        user: null,
      }); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="protected-content">Secret</div>
        </ProtectedRoute>,
      );

      await waitFor(() => {
        expect(mockReplace).toHaveBeenCalledWith('/login');
      });
      expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
    });

    it('检查认证中显示加载状态', () => {
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = ({
        isAuthenticated: false,
        checkAuth: () => Promise.resolve(false),
        user: null,
      }); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="protected-content">Secret</div>
        </ProtectedRoute>,
      );

      expect(screen.getByText(/正在进入工作台/i)).toBeInTheDocument();
      // 用 min-h-dvh 而非 100vh，避免移动端地址栏占高导致内容被推出视口（SC 1.4.10）
      expect(screen.getByText(/正在进入工作台/i).closest('.min-h-dvh')).toBeInTheDocument();
      expect(screen.getByText('雷犀管理系统')).toBeInTheDocument();
    });
  });

  describe('首次登录强制改密', () => {
    const mockMustChange = () => {
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => {
        const state = {
          isAuthenticated: true,
          checkAuth: () => Promise.resolve(true),
          user: { id: 2, name: '于虹玉', permissions: [], mustChangePassword: true },
        };
        return typeof sel === 'function' ? sel(state) : state;
      });
    };

    it('未改密时访问其他页面会被引导到个人中心修改密码', () => {
      mockPathname = '/';
      mockMustChange();

      render(
        <ProtectedRoute>
          <div data-testid="protected-content">Secret</div>
        </ProtectedRoute>,
      );

      expect(mockReplace).toHaveBeenCalledWith('/profile?tab=password');
      expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
    });

    it('未改密时允许访问个人中心修改密码', () => {
      mockPathname = '/profile';
      mockMustChange();

      render(
        <ProtectedRoute>
          <div data-testid="protected-content">修改密码</div>
        </ProtectedRoute>,
      );

      expect(screen.getByTestId('protected-content')).toBeInTheDocument();
      expect(mockReplace).not.toHaveBeenCalled();
    });
  });

  describe('权限检查', () => {
    const mockAuthenticatedUser = (permissions: string[]) => ({
      isAuthenticated: true,
      checkAuth: () => Promise.resolve(true),
      user: { id: 1, name: '测试用户', permissions },
    });

    it('路径无权限要求时直接放行', () => {
      mockPathname = '/dashboard';
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
        mockAuthenticatedUser([])); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="content">首页内容</div>
        </ProtectedRoute>,
      );

      expect(screen.getByTestId('content')).toBeInTheDocument();
    });

    it('用户有对应页面权限时正常访问', () => {
      mockPathname = '/employees';
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
        mockAuthenticatedUser(['employee:view'])); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="content">员工列表</div>
        </ProtectedRoute>,
      );

      expect(screen.getByTestId('content')).toBeInTheDocument();
    });

    it('用户没有对应页面权限时显示 403', () => {
      mockPathname = '/payroll';
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
        mockAuthenticatedUser(['employee:view'])); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="content">薪资页面</div>
        </ProtectedRoute>,
      );

      expect(screen.getByText('403')).toBeInTheDocument();
      expect(screen.getByText(/没有权限访问此页面/)).toBeInTheDocument();
      expect(screen.queryByTestId('content')).not.toBeInTheDocument();
    });

    it('403 页面有返回首页按钮', () => {
      mockPathname = '/system';
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
        mockAuthenticatedUser(['employee:view'])); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div>系统管理</div>
        </ProtectedRoute>,
      );

      const btn = screen.getByRole('button', { name: /返回首页/ });
      expect(btn).toBeInTheDocument();
    });

    it('最长前缀匹配：子路径继承父路径权限', () => {
      mockPathname = '/employees/123/detail';
      (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
        mockAuthenticatedUser(['employee:view'])); return typeof sel === 'function' ? sel(state) : state; });

      render(
        <ProtectedRoute>
          <div data-testid="content">员工详情</div>
        </ProtectedRoute>,
      );

      expect(screen.getByTestId('content')).toBeInTheDocument();
    });

    it('所有权限映射路径都能正确匹配', () => {
      const testCases = [
        { path: '/employees', perm: 'employee:view' },
        { path: '/attendance', perm: 'attendance:view' },
        { path: '/approval/todo', perm: 'approval:todo:view' },
        { path: '/payroll/runs', perm: 'payroll:view' },
        { path: '/expense/my-list', perm: 'reimbursement:view' },
        { path: '/knowledge/list', perm: 'knowledge:view' },
        { path: '/reports', perm: 'reports:view' },
        { path: '/system/users', perm: 'system:user:view' },
        { path: '/settings', perm: 'system:setting:view' },
      ];

      for (const { path, perm } of testCases) {
        mockPathname = path;
        (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
          mockAuthenticatedUser([perm])); return typeof sel === 'function' ? sel(state) : state; });

        const { unmount } = render(
          <ProtectedRoute>
            <div data-testid={`content-${path}`}>{path}</div>
          </ProtectedRoute>,
        );

        expect(screen.getByTestId(`content-${path}`)).toBeInTheDocument();
        unmount();
      }
    });

    // 单权限的深层管理页：需要独立管理权限，不能被父级 view 权限放行
    const deepRouteCases = [
      { path: '/expense/settings', parentPerm: 'reimbursement:view', required: 'reimbursement:manage' },
      { path: '/knowledge/admin', parentPerm: 'knowledge:view', required: 'knowledge:manage' },
      { path: '/system/broadcasts', parentPerm: 'system:user:view', required: 'system:broadcast:manage' },
      { path: '/system/logs', parentPerm: 'system:user:view', required: 'system:log:view' },
      { path: '/notifications/settings', parentPerm: 'system:user:view', required: 'system:notification:settings' },
      { path: '/okr', parentPerm: 'employee:view', required: 'okr:view' },
      { path: '/helpdesk', parentPerm: 'employee:view', required: 'helpdesk:view' },
      { path: '/performance/cycles', parentPerm: 'employee:view', required: 'performance:view' },
      { path: '/finance/budgets', parentPerm: 'employee:view', required: 'finance:budget:view' },
      { path: '/finance/expense-standards', parentPerm: 'employee:view', required: 'finance:expense-standard:view' },
    ];

    // 合并入口：内部多个 Tab 权限不同，拥有任意一个即可进入（Tab 再按权限裁一次）
    const mergedRouteCases = [
      {
        path: '/attendance/rules',
        anyOf: ['attendance:deduction:view', 'attendance:exception:view', 'vacation:manage', 'attendance:manage'],
      },
      { path: '/attendance/punch-settings', anyOf: ['employee:view', 'attendance:view', 'attendance:manage'] },
      { path: '/approval/config', anyOf: ['approval:workflow:manage', 'approval:manage'] },
      { path: '/system/organization', anyOf: ['department:manage', 'position:manage'] },
      { path: '/system/access', anyOf: ['system:user:manage', 'system:role:manage', 'system:role:view'] },
      { path: '/employees/movements', anyOf: ['employee:view', 'transfer:view'] },
    ];

    it('合并入口：拥有任一 Tab 权限即可进入（不要求父级 view 权限）', () => {
      for (const { path, anyOf } of mergedRouteCases) {
        for (const permission of anyOf) {
          mockPathname = path;
          (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (mockAuthenticatedUser([permission])); return typeof sel === 'function' ? sel(state) : state; });

          const { unmount } = render(
            <ProtectedRoute>
              <div data-testid={`merged-${path}`}>{path}</div>
            </ProtectedRoute>,
          );

          expect(screen.getByTestId(`merged-${path}`)).toBeInTheDocument();
          unmount();
        }
      }
    });

    it('合并入口：没有任何相关权限时仍显示 403', () => {
      for (const { path } of mergedRouteCases) {
        mockPathname = path;
        (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (mockAuthenticatedUser(['system:log:view'])); return typeof sel === 'function' ? sel(state) : state; });

        const { unmount } = render(
          <ProtectedRoute>
            <div data-testid={`denied-${path}`}>{path}</div>
          </ProtectedRoute>,
        );

        expect(screen.getByText('403')).toBeInTheDocument();
        unmount();
      }
    });

    it('仅持父级 view 权限访问深层管理页时显示 403', () => {
      for (const { path, parentPerm } of deepRouteCases) {
        mockPathname = path;
        (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
          mockAuthenticatedUser([parentPerm])); return typeof sel === 'function' ? sel(state) : state; });

        const { unmount } = render(
          <ProtectedRoute>
            <div data-testid={`deep-${path}`}>{path}</div>
          </ProtectedRoute>,
        );

        expect(screen.getByText('403')).toBeInTheDocument();
        unmount();
      }
    });

    it('持对应管理权限时可访问深层管理页', () => {
      for (const { path, required } of deepRouteCases) {
        mockPathname = path;
        (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
          mockAuthenticatedUser([required])); return typeof sel === 'function' ? sel(state) : state; });

        const { unmount } = render(
          <ProtectedRoute>
            <div data-testid={`deep-${path}`}>{path}</div>
          </ProtectedRoute>,
        );

        expect(screen.getByTestId(`deep-${path}`)).toBeInTheDocument();
        unmount();
      }
    });

    it('无权限要求的公开页面不被限制', () => {
      for (const path of ['/broadcasts', '/notifications', '/profile']) {
        mockPathname = path;
        (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (mockAuthenticatedUser([])); return typeof sel === 'function' ? sel(state) : state; });

        const { unmount } = render(
          <ProtectedRoute>
            <div data-testid={`open-${path}`}>{path}</div>
          </ProtectedRoute>,
        );

        expect(screen.getByTestId(`open-${path}`)).toBeInTheDocument();
        unmount();
      }
    });

    it('所有权限映射路径 - 无权限时都显示 403', () => {
      const testCases = [
        { path: '/employees', perm: 'employee:view' },
        { path: '/attendance', perm: 'attendance:view' },
        { path: '/approval', perm: 'approval:todo:view' },
        { path: '/payroll', perm: 'payroll:view' },
        { path: '/expense', perm: 'reimbursement:view' },
        { path: '/knowledge', perm: 'knowledge:view' },
        { path: '/reports', perm: 'reports:view' },
        { path: '/system', perm: 'system:user:view' },
        { path: '/settings', perm: 'system:setting:view' },
      ];

      for (const { path } of testCases) {
        mockPathname = path;
        (useAuthStore as unknown as jest.Mock).mockImplementation((sel?: any) => { const state = (
          mockAuthenticatedUser([])); return typeof sel === 'function' ? sel(state) : state; });

        const { unmount } = render(
          <ProtectedRoute>
            <div>{path}</div>
          </ProtectedRoute>,
        );

        expect(screen.getByText('403')).toBeInTheDocument();
        unmount();
      }
    });
  });
});

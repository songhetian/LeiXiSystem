import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import AppLayout from '@/components/AppLayout';
import AppSider from '@/components/AppSider';
import AppHeader from '@/components/AppHeader';
import { useAccentStore } from '@/store/accent';

jest.mock('@arco-design/web-react', () => {
  const Menu = ({ children, selectedKeys, onClickMenuItem, style, className }: any) => (
    <div role="menu" style={style} className={className} data-selected={selectedKeys?.join(',')}>
      {children}
    </div>
  );
  Menu.Item = ({ children, onClick, _key, style, className }: any) => (
    <div role="menuitem" style={style} className={className} onClick={onClick}>
      {children}
    </div>
  );
  Menu.SubMenu = ({ children, title }: any) => (
    <div role="menu-group">
      <div>{title}</div>
      {children}
    </div>
  );

  const Layout = ({ children, style }: any) => <div data-testid="layout" style={style}>{children}</div>;
  Layout.Header = ({ children, style }: any) => <header data-testid="layout-header" style={style}>{children}</header>;
  Layout.Sider = ({ children, style, width }: any) => <aside data-testid="layout-sider" style={style}>{children}</aside>;
  Layout.Content = ({ children, style }: any) => <main data-testid="layout-content" style={style}>{children}</main>;

  const Avatar = ({ children, size, style }: any) => <div data-testid="avatar" style={style}>{children}</div>;

  const Dropdown = ({ children, droplist, position }: any) => (
    <div data-testid="dropdown">{children}</div>
  );

  // 顶栏主题色入口用的是 Popover（点击展开面板），mock 必须同时渲染
  // 触发元素与面板内容，否则入口存在但点开是空的，测试会假绿
  const Popover = ({ children, content }: any) => (
    <div data-testid="popover">
      {children}
      <div data-testid="popover-content">
        {typeof content === 'function' ? content() : content}
      </div>
    </div>
  );

  const Typography = {
    Title: ({ heading, children, style }: any) => <h6 data-testid="logo-title" style={style}>{children}</h6>,
  };

  const Badge = ({ children, count, offset }: any) => (
    <span data-testid="badge" data-count={count}>{children}</span>
  );

  return { Layout, Menu, Avatar, Dropdown, Popover, Typography, Badge };
});

// 侧边栏/命令面板使用大量图标。为避免固定 mock 遗漏新图标导致渲染崩溃，
// 用 Proxy 兜底：任意图标名都返回可渲染的组件（data-testid=`icon-${name}`）。
jest.mock('@arco-design/web-react/icon', () => {
  const React = require('react');
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === '__esModule') return true;
        if (typeof prop === 'symbol') return undefined;
        const name = String(prop);
        return (props: any) =>
          React.createElement('span', { 'data-testid': `icon-${name}`, ...props });
      },
    },
  );
});

const mockPush = jest.fn();
const mockPathname = { current: '/' };

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => mockPathname.current,
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  mockPathname.current = '/';
  mockPush.mockClear();
});

// AppLayout 现在调用 useSocket() 初始化实时连接；测试中置为空操作，避免真实建连
jest.mock('@/hooks/use-socket', () => ({
  useSocket: () => null,
}));

// AppHeader 头部角标会拉取未读数；mock 掉避免真实网络请求
jest.mock('@/services/notification', () => ({
  notificationApi: {
    list: jest.fn(),
    unreadCount: jest.fn().mockResolvedValue({ code: 0, data: { count: 0 } }),
    markRead: jest.fn(),
    markAllRead: jest.fn(),
  },
}));

jest.mock('@/store/auth', () => {
  const state = {
    user: {
      id: 1,
      username: 'admin',
      name: '管理员',
      permissions: [
        'employee:view', 'attendance:view', 'attendance:manage',
        'attendance:exception:view', 'attendance:deduction:view',
        'approval:todo:view', 'approval:submitted:view', 'approval:workflow:manage',
        'payroll:view', 'reimbursement:view', 'reimbursement:approve',
        'knowledge:view', 'knowledge:manage',
        'performance:view', 'okr:view',
        'finance:budget:view', 'finance:expense-standard:view',
        'helpdesk:view',
        'system:user:view', 'system:user:manage', 'system:role:manage',
        'department:manage', 'system:broadcast:manage', 'system:log:view',
        'system:setting:view',
      ],
    },
    logout: jest.fn(),
    refreshUser: jest.fn(),
    isAuthenticated: true,
    checkAuth: () => Promise.resolve(true),
  };
  // 同时支持无参调用（返回整个 store）和 selector 调用（返回选中片段）
  const useAuthStore = jest.fn((selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state,
  );
  (useAuthStore as any).getState = () => state;
  return { useAuthStore };
});

jest.mock('@/components/ProtectedRoute', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe('AppSider — 一级业务域可折叠 / 二级分组 / 页面', () => {
  // 域开合是 localStorage 里的本机偏好：用例之间必须清掉，
  // 否则上一个用例展开的域会漏到下一个（曾把「点人员反而收起」测成假绿）
  beforeEach(() => {
    localStorage.removeItem('lx_side_domains');
  });

  /**
   * 层级口径（2026-12-15 按内容合并拆分）：一级 = 业务域（可折叠、带图标）；
   * 工作台是单项域，域头即直达链接；二级 = 域内分组小标题（不可点击）；
   * 三级 = 页面（只有它能跳转）。
   */
  it('渲染六个业务域，默认全收起（当前页所在域强制展开）', () => {
    render(<AppSider activeKey="dashboard" />);

    for (const domain of ['工作台', '审批', '人事', '考勤', '报销', '系统']) {
      expect(screen.getByRole('button', { name: domain })).toBeInTheDocument();
    }
    expect(screen.queryByText('考核')).not.toBeInTheDocument();

    // 工作台是单项域：域头直达，没有展开/收起两态
    const dash = screen.getByRole('button', { name: '工作台' });
    expect(dash).not.toHaveAttribute('aria-expanded');
    // 考勤收起：域内页面不在 DOM
    expect(screen.queryByText('考勤日报')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('点工作台域头直达首页（单项域不折叠）', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);
    await user.click(screen.getByRole('button', { name: '工作台' }));
    expect(mockPush).toHaveBeenCalledWith('/');
  });

  it('点域头展开该域，再次点击收起（aria-expanded 同步）', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(screen.getByText('考勤日报')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(screen.queryByText('考勤日报')).not.toBeInTheDocument();
  });

  it('用户开合的域记在本机（localStorage），刷新后仍是这个状态', async () => {
    localStorage.removeItem('lx_side_domains');
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(JSON.parse(localStorage.getItem('lx_side_domains') as string)).toContain('attendance');
    localStorage.removeItem('lx_side_domains');
  });

  it('域内分组是小字标题，不是可点击节点（分组与入口不再混为一谈）', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '人事' }));
    expect(screen.getByText('员工档案')).toHaveClass('side-section-title');
    expect(screen.getByText('薪酬与绩效')).toHaveClass('side-section-title');
    // 分组标题不是按钮：点不到、也不出现在可访问名里
    expect(screen.queryByRole('button', { name: '员工档案' })).not.toBeInTheDocument();
  });

  it('组织架构/岗位挂在人事域「组织」分组下（不再压在系统或独立小域）', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '人事' }));
    const section = screen.getByText('组织').closest('.side-section')!;
    const labels = Array.from(section.querySelectorAll('.side-item')).map((el) => el.textContent);
    expect(labels).toEqual(['组织架构', '岗位管理']);
  });

  it('绩效管理挂在人事域的「薪酬与绩效」分组，而不是自成一组或塞进薪资', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '人事' }));
    const section = screen.getByText('薪酬与绩效').closest('.side-section')!;
    const labels = Array.from(section.querySelectorAll('.side-item')).map((el) => el.textContent);
    expect(labels).toEqual(['算薪批次', '参保管理', '工资条管理', '我的工资条', '绩效管理']);
  });

  it('审批从常用拆出独立域：个人审批流与流程配置分两组', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '审批' }));
    expect(screen.getByText('我的审批')).toHaveClass('side-section-title');
    expect(screen.getByText('流程配置')).toHaveClass('side-section-title');
    const mine = screen.getByText('我的审批').closest('.side-section')!;
    const labels = Array.from(mine.querySelectorAll('.side-item')).map((el) => el.textContent);
    expect(labels).toEqual(['待办审批', '已办审批', '我的申请']);
  });

  it('排班并入考勤域：排班管理/班次/考勤组挂在「排班与班组」分组', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(screen.getByText('我的考勤')).toHaveClass('side-section-title');
    expect(screen.getByText('排班与班组')).toHaveClass('side-section-title');
    // 旧「排班」一级域不复存在
    expect(screen.queryByRole('button', { name: '排班' })).not.toBeInTheDocument();
  });

  it('点击页面触发 onMenuClick（叶子 key 不变，页签/KeepAlive 上游逻辑不受影响）', async () => {
    const user = userEvent.setup();
    const onMenuClick = jest.fn();
    render(<AppSider activeKey="dashboard" onMenuClick={onMenuClick} />);

    await user.click(screen.getByRole('button', { name: '考勤' }));
    await user.click(screen.getByText('考勤日报'));
    expect(onMenuClick).toHaveBeenCalledWith('attendance-daily');
  });

  it('高亮当前页；activeKey 变化后其所在域自动展开（不被折叠藏住）', async () => {
    const { rerender } = render(<AppSider activeKey="dashboard" />);
    expect(screen.queryByText('考勤日报')).not.toBeInTheDocument();

    rerender(<AppSider activeKey="attendance-daily" />);
    expect(screen.getByText('考勤日报').closest('.side-item')).toHaveClass('active');
    expect(screen.getByRole('button', { name: '考勤' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('按权限裁剪：无权限的页面不渲染，整域为空时连域头也不出现', () => {
    render(<AppSider permissions={['employee:view', 'attendance:view']} activeKey="dashboard" />);

    expect(screen.getByRole('button', { name: '人事' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toBeInTheDocument();
    // staff 只有 payroll:my:view，薪资页面需要 payroll:view → 该分组内相关页面全部消失
    expect(screen.queryByRole('button', { name: '系统' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '报销' })).not.toBeInTheDocument();
  });

  it('没有权限时只剩不受限的域（工作台单项域）', () => {
    render(<AppSider permissions={[]} activeKey="dashboard" />);
    expect(screen.getByText('工作台')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '人员' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '考勤' })).not.toBeInTheDocument();
  });

  it('侧栏提供搜索入口（与顶栏 Ctrl K 同一命令面板）', () => {
    render(<AppSider />);
    expect(screen.getByLabelText('搜索菜单')).toBeInTheDocument();
  });

  it('已下线模块（知识库/工单客服/财务预算/OKR/公告/我的通知）不再出现', async () => {
    const user = userEvent.setup();
    render(<AppSider />);
    // 全展开后再断言，避免"因为折叠才看不到"的假绿
    for (const domain of ['审批', '人事', '考勤', '报销', '系统']) {
      await user.click(screen.getByRole('button', { name: domain }));
    }
    for (const gone of ['知识库', '工单客服', '财务预算', '绩效 OKR', 'OKR 目标', '公告', '我的通知', '通知设置', '考勤报表', '假期与出勤']) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
  });

  it('折叠成图标栏时只留域图标（点图标进该域第一个页面）', async () => {
    const user = userEvent.setup();
    render(<AppSider collapsed />);
    expect(screen.queryByText('工作台')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(mockPush).toHaveBeenCalledWith('/attendance/punch');
  });
});

describe('AppHeader', () => {
  it('renders breadcrumb from current pathname', () => {
    render(<AppHeader title="工作台" />);
    // 面包屑由 config/navigation 派生：/ 即「工作台」（不再叫「首页」）
    expect(screen.getByText('工作台')).toBeInTheDocument();
  });

  it('renders user avatar and name', () => {
    render(<AppHeader title="工作台" />);
    expect(screen.getByTestId('avatar')).toBeInTheDocument();
    expect(screen.getByText('管理员')).toBeInTheDocument();
  });

  it('unregistered path falls back to URL last segment', () => {
    mockPathname.current = '/some-unknown-page';
    render(<AppHeader title="工作台" />);
    expect(screen.getByText('some-unknown-page')).toBeInTheDocument();
  });

  it('renders dropdowns for theme and user menu', () => {
    render(<AppHeader title="工作台" />);
    expect(screen.getAllByTestId('dropdown').length).toBeGreaterThanOrEqual(2);
  });

  it('面包屑按「业务域 / 域内分组 / 页面」三级展开（/attendance/statistics）', () => {
    mockPathname.current = '/attendance/statistics';
    render(<AppHeader title="考勤统计" />);
    expect(screen.getByText('考勤')).toBeInTheDocument();
    expect(screen.getByText('考勤管理')).toBeInTheDocument();
    expect(screen.getAllByText('考勤统计').length).toBeGreaterThan(0);
  });

  /**
   * 主题色入口：顶栏右侧必须能直接换色（不用进系统设置）。
   * 颜色不写在内联 style 里 —— 只切 `<html data-accent>`，色值由 globals.css 决定，
   * 这样色板可被对比度闸门静态取证，也不会出现「JS 一套、CSS 一套」的双源。
   */
  it('顶栏提供主题色入口，点选后切换 data-accent（不是写内联色值）', () => {
    localStorage.removeItem('lx_accent');
    document.documentElement.removeAttribute('data-accent');

    render(<AppHeader title="工作台" />);

    expect(screen.getByLabelText('主题色')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '靛蓝' }));

    expect(document.documentElement.getAttribute('data-accent')).toBe('indigo');
    // 只切换标记，不往根节点写死颜色
    expect(document.documentElement.style.getPropertyValue('--lx-primary')).toBe('');
  });

  it('重开页面读回本机偏好色（localStorage 持久化）', () => {
    localStorage.setItem('lx_accent', 'rose');
    useAccentStore.getState().init();
    expect(document.documentElement.getAttribute('data-accent')).toBe('rose');
    localStorage.removeItem('lx_accent');
  });
});

describe('AppLayout', () => {
  it('renders sider, header and content area', () => {
    render(
      <AppLayout>
        <div data-testid="page-content">Page Content</div>
      </AppLayout>,
    );
    expect(document.querySelector('.app-sider')).toBeInTheDocument();
    expect(document.querySelector('.app-header')).toBeInTheDocument();
    expect(document.querySelector('.app-content')).toBeInTheDocument();
    expect(screen.getByTestId('page-content')).toBeInTheDocument();
  });

  it('renders logo and menus inside sider', () => {
    render(
      <AppLayout>
        <div>Content</div>
      </AppLayout>,
    );
    expect(screen.getByText(/雷犀管理系统/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toBeInTheDocument();
  });  it('内容区是 role=tabpanel 且 id 与页签的 aria-controls 对应（SC 4.1.2）', () => {
    render(
      <AppLayout>
        <div>Content</div>
      </AppLayout>,
    );
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveClass('app-content');
    expect(panel).toHaveAttribute('id', 'app-tabpanel');
  });

  it('提供「跳到主内容」跳过块，且主内容是有效的聚焦落点（SC 2.4.1, A）', () => {
    render(
      <AppLayout>
        <div>Content</div>
      </AppLayout>,
    );
    const skip = screen.getByRole('link', { name: /跳转到主内容/ });
    expect(skip).toHaveAttribute('href', '#app-tabpanel');
    expect(skip).toHaveClass('lx-skip-link');
    // 跳过块的目标需可编程聚焦（tabIndex=-1），否则焦点不会真正落到 main
    expect(screen.getByRole('tabpanel')).toHaveAttribute('tabindex', '-1');
  });

  it('tabpanel 通过 aria-labelledby 关联当前激活页签（SC 4.1.2）', () => {
    render(
      <AppLayout>
        <div>Content</div>
      </AppLayout>,
    );
    const panel = screen.getByRole('tabpanel');
    const labelledby = panel.getAttribute('aria-labelledby');
    expect(labelledby).toBeTruthy();
    const activeTab = screen.getByRole('tab', { selected: true });
    expect(activeTab).toHaveAttribute('id', labelledby as string);
  });

  it('移动端抽屉遮罩对辅助技术隐藏，且可用 Escape 关闭（SC 2.1.1）', async () => {
    const original = window.innerWidth;
    // jsdom 默认 1024px（走桌面分支），这里压到手机宽度触发抽屉
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    try {
      render(
        <AppLayout>
          <div>Content</div>
        </AppLayout>,
      );
      const user = userEvent.setup();
      // 遮罩只在抽屉打开时存在
      expect(document.querySelector('.drawer-mask')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '菜单' }));
      const mask = document.querySelector('.drawer-mask') as HTMLElement;
      expect(mask).toBeInTheDocument();
      // 遮罩是纯装饰元素：不应出现在可访问性树里（键盘通路交给 Escape）
      expect(mask).toHaveAttribute('aria-hidden', 'true');

      await user.keyboard('{Escape}');
      expect(document.querySelector('.drawer-mask')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: original, configurable: true });
    }
  });

  it('renders children inside content', () => {
    render(
      <AppLayout>
        <div data-testid="child">Hello World</div>
      </AppLayout>,
    );
    const content = document.querySelector('.app-content');
    expect(content).toContainElement(screen.getByTestId('child'));
  });

  it('passes activeMenu to sider', () => {
    render(
      <AppLayout activeMenu="attendance-daily">
        <div>Content</div>
      </AppLayout>,
    );
    const item = screen.getByText(/考勤日报/i).closest('.side-item');
    expect(item).toHaveClass('active');
  });

  it('navigates to /attendance/statistics when 考勤统计 is clicked（先展开考勤域）', async () => {
    const user = userEvent.setup();
    render(
      <AppLayout>
        <div>Content</div>
      </AppLayout>,
    );
    await user.click(screen.getByRole('button', { name: '考勤' }));
    await user.click(screen.getByText('考勤统计'));
    expect(mockPush).toHaveBeenCalledWith('/attendance/statistics');
  });
});

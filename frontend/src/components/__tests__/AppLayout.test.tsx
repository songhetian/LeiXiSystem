import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

  const Tooltip = ({ children, content }: any) => (
    <div data-testid="tooltip" data-content={typeof content === 'string' ? content : undefined}>
      {children}
    </div>
  );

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

  // ErrorBoundary 兜底 UI 用到 Result / Button
  const Result = ({ title, subTitle, extra }: any) => (
    <div data-testid="result">
      <div>{title}</div>
      <div>{subTitle}</div>
      {extra}
    </div>
  );
  const Button = ({ children, onClick }: any) => (
    <button type="button" onClick={onClick}>{children}</button>
  );

  return { Layout, Menu, Avatar, Tooltip, Dropdown, Popover, Typography, Badge, Result, Button };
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

describe('AppSider — 业务域 + 页面两层', () => {
  // 域开合是 localStorage 里的本机偏好：用例之间必须清掉，
  // 否则上一个用例收起的域会漏到下一个
  beforeEach(() => {
    localStorage.removeItem('lx_side_closed_domains');
  });

  /**
   * 层级口径（2026-12-15 页面合并）：一级 = 业务域（小字标题 + 单色图标，
   * 默认全展开、可整域收起）；二级 = 页面（唯一可跳转节点）。
   * 合并后的多页面入口内部用 Tab 切换，Tab 不进侧栏。
   */
  it('渲染六个业务域，默认只展开当前页面所在域，其余域收起', () => {
    render(<AppSider activeKey="attendance-reports" />);

    // 工作台是单项域：域头即导航链接（支持 Cmd/Ctrl+点击新标签）
    expect(screen.getByRole('link', { name: '工作台' })).toBeInTheDocument();
    // 其余七个域是折叠按钮
    for (const domain of ['审批', '人事', '考勤', '考勤设置', '薪酬绩效', '报销', '系统']) {
      expect(screen.getByRole('button', { name: domain })).toBeInTheDocument();
    }
    expect(screen.queryByText('考核')).not.toBeInTheDocument();

    // 只展开当前所在域：考勤页面直接可见，其他域收起，减少一屏入口数量
    expect(screen.getByRole('button', { name: '考勤' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '人事' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('考勤报表')).toBeInTheDocument();
    expect(screen.getByText('我的考勤')).toBeInTheDocument();
    expect(screen.queryByText('员工列表')).not.toBeInTheDocument();
    // 分组小标题这一层已随页面合并删除
    expect(document.querySelector('.side-section-title')).not.toBeInTheDocument();
    expect(document.querySelector('.side-domain')).toBeInTheDocument();
  });

  it('合并后侧栏入口共 21 个（工作台 + 20 个页面入口）', () => {
    localStorage.setItem('lx_side_closed_domains', JSON.stringify([]));
    render(<AppSider activeKey="dashboard" />);
    // 工作台是单项域（域头即入口），其余五个域合计 20 个页面项
    // （员工标签已并入组织与岗位，外勤申请已并入我的考勤）
    expect(document.querySelectorAll('.side-item')).toHaveLength(20);
    expect(screen.getByRole('link', { name: '工作台' })).toHaveClass('is-link');
  });

  it('工作台入口是真实链接（可新标签打开），不是 button + router.push', () => {
    render(<AppSider activeKey="dashboard" />);
    expect(screen.getByRole('link', { name: '工作台' })).toHaveAttribute('href', '/');
  });

  it('点域头展开/收起该域（aria-expanded 同步）', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="dashboard" />);

    const head = screen.getByRole('button', { name: '考勤' });
    expect(head).toHaveAttribute('aria-expanded', 'false');

    await user.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('考勤报表')).toBeInTheDocument();

    await user.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('考勤报表')).not.toBeInTheDocument();
  });

  it('当前页面所在的一级导航也可以手动收起，不再强制展开', async () => {
    const user = userEvent.setup();
    render(<AppSider activeKey="attendance-reports" />);

    const head = screen.getByRole('button', { name: '考勤' });
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('考勤报表')).toBeInTheDocument();

    await user.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('考勤报表')).not.toBeInTheDocument();
  });

  it('用户手动展开/收起的域记在本机（localStorage），刷新后仍是这个状态', async () => {
    const user = userEvent.setup();
    localStorage.setItem('lx_side_closed_domains', JSON.stringify([]));
    render(<AppSider activeKey="dashboard" />);

    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(JSON.parse(localStorage.getItem('lx_side_closed_domains') as string)).toContain('attendance');
  });

  it('当前页面所在域即使被收起也强制展开（高亮项不被藏住）', () => {
    localStorage.setItem('lx_side_closed_domains', JSON.stringify(['attendance']));
    render(<AppSider activeKey="attendance-reports" />);

    expect(screen.getByText('考勤报表')).toBeInTheDocument();
    expect(screen.getByText('考勤报表').closest('.side-item')).toHaveClass('active');
  });

  it('点击页面触发 onMenuClick（key 为合并后的入口 key），且该行是真实链接', async () => {
    const user = userEvent.setup();
    const onMenuClick = jest.fn();
    render(<AppSider activeKey="attendance-reports" onMenuClick={onMenuClick} />);

    const link = screen.getByRole('link', { name: '考勤报表' });
    expect(link).toHaveAttribute('href', '/attendance/reports');

    await user.click(link);
    expect(onMenuClick).toHaveBeenCalledWith('attendance-reports');
  });

  it('按权限裁剪：无权限的页面不渲染，整域为空时连域头也不出现', () => {
    render(<AppSider permissions={['employee:view', 'attendance:view']} activeKey="attendance-reports" />);

    expect(screen.getByRole('button', { name: '人事' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toBeInTheDocument();
    // 系统/报销没有任何一个可见入口 → 整域不渲染
    expect(screen.queryByRole('button', { name: '系统' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '报销' })).not.toBeInTheDocument();
    // 薪资管理需要 payroll:view → 不可见
    expect(screen.queryByText('薪资管理')).not.toBeInTheDocument();
    // 我的考勤三个 Tab 都只要 attendance:view → 入口可见
    expect(screen.getByText('我的考勤')).toBeInTheDocument();
  });

  it('带 Tab 的入口：只要有一个 Tab 有权限就显示（用户与权限）', () => {
    render(<AppSider permissions={['system:role:view']} activeKey="system-access" />);
    expect(screen.getByText('用户与权限')).toBeInTheDocument();
  });

  it('没有权限时只剩不受限的域（工作台单项域）', () => {
    render(<AppSider permissions={[]} activeKey="dashboard" />);
    expect(screen.getByText('工作台')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '人事' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '考勤' })).not.toBeInTheDocument();
  });

  it('侧栏提供搜索入口（与顶栏 Ctrl K 同一命令面板）', () => {
    render(<AppSider />);
    expect(screen.getByLabelText('搜索菜单')).toBeInTheDocument();
  });

  it('已下线模块与被合并的旧入口不再出现在侧栏', () => {
    render(<AppSider />);
    for (const gone of [
      '知识库', '工单客服', '财务预算', 'OKR 目标', '我的通知', '通知设置',
      // 这些页面已并入其它入口，只作为页内 Tab 存在
      '打卡设备', '考勤日报', '考勤月报', '算薪批次', '员工事务',
    ]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
  });

  it('折叠成图标栏时只留域图标（点图标进该域第一个页面）', async () => {
    const user = userEvent.setup();
    render(<AppSider collapsed />);
    expect(screen.queryByText('工作台')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '考勤' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '考勤' }));
    expect(mockPush).toHaveBeenCalledWith('/attendance/mine');
  });
});

  it('支持把页面置顶到「常用」并记住本机偏好，再次点击可取消', async () => {
    const user = userEvent.setup();
    localStorage.removeItem('lx_side_favorites');
    render(<AppSider activeKey="attendance-reports" />);

    const pin = screen.getByRole('button', { name: '置顶 考勤报表' });
    await user.click(pin);

    const favorites = document.querySelector('.side-favorites');
    expect(favorites).toBeInTheDocument();
    expect(favorites).toHaveTextContent('常用');
    expect(favorites?.querySelector('.side-item')).toHaveTextContent('考勤报表');
    expect(JSON.parse(localStorage.getItem('lx_side_favorites') as string)).toContain('attendance-reports');

    const unpin = favorites!.querySelector('.side-pin-btn') as HTMLElement;
    await user.click(unpin);
    expect(document.querySelector('.side-favorites')).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('lx_side_favorites') as string)).not.toContain('attendance-reports');
  });

  it('折叠态域图标提供包含首个页面名称的 Tooltip 提示', () => {
    render(<AppSider collapsed activeKey="dashboard" />);
    const tips = Array.from(document.querySelectorAll('[data-testid="tooltip"]')).map((el) =>
      el.getAttribute('data-content'),
    );
    expect(tips).toContain('考勤 · 我的考勤');
    expect(tips).toContain('工作台');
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

  it('面包屑按「业务域 / 页面」两级展开（/attendance/reports）', () => {
    mockPathname.current = '/attendance/reports';
    render(<AppHeader title="考勤报表" />);
    expect(screen.getByText('考勤')).toBeInTheDocument();
    expect(screen.getAllByText('考勤报表').length).toBeGreaterThan(0);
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
  });

  it('内容区是 role=tabpanel 且 id 与页签的 aria-controls 对应（SC 4.1.2）', () => {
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

  it('移动端显示底部快捷导航，桌面端不显示', () => {
    const original = window.innerWidth;
    try {
      const { unmount } = render(
        <AppLayout>
          <div>Content</div>
        </AppLayout>,
      );
      // 桌面宽度（默认 1024）不渲染底部导航
      expect(
        screen.queryByRole('navigation', { name: '移动端快捷导航' }),
      ).not.toBeInTheDocument();
      unmount();

      Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
      render(
        <AppLayout>
          <div>Content</div>
        </AppLayout>,
      );
      expect(
        screen.getByRole('navigation', { name: '移动端快捷导航' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /打卡/ })).toHaveAttribute(
        'href',
        '/attendance/mine?tab=punch',
      );
      expect(document.querySelector('.app-main')).toHaveClass('app-main--mobile');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: original, configurable: true });
    }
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
      <AppLayout activeMenu="attendance-reports">
        <div>Content</div>
      </AppLayout>,
    );
    const item = screen.getByText(/考勤报表/i).closest('.side-item');
    expect(item).toHaveClass('active');
  });

  it('侧栏「考勤报表」是链接，href 指向合并入口 /attendance/reports', () => {
    render(
      <AppLayout activeMenu="attendance-reports">
        <div>Content</div>
      </AppLayout>,
    );
    expect(screen.getByRole('link', { name: '考勤报表' })).toHaveAttribute('href', '/attendance/reports');
  });

  it('桌面端点击折叠按钮切换侧栏折叠状态', async () => {
    const user = userEvent.setup();
    render(
      <AppLayout>
        <div>Content</div>
      </AppLayout>,
    );
    const toggle = screen.getByRole('button', { name: '折叠侧边栏' });
    await user.click(toggle);
    expect(screen.getByRole('button', { name: '展开侧边栏' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '展开侧边栏' }));
    expect(screen.getByRole('button', { name: '折叠侧边栏' })).toBeInTheDocument();
  });

  it('移动端打开抽屉后切换到桌面端会收起抽屉，再切回移动端不残留打开态', async () => {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    try {
      const user = userEvent.setup();
      render(
        <AppLayout>
          <div>Content</div>
        </AppLayout>,
      );
      await user.click(screen.getByRole('button', { name: '菜单' }));
      expect(document.querySelector('.drawer-mask')).toBeInTheDocument();

      // 切到桌面宽度（useResponsive 有 100ms 防抖）
      Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
      fireEvent(window, new Event('resize'));
      await waitFor(
        () => {
          expect(document.querySelector('.drawer-mask')).not.toBeInTheDocument();
          expect(screen.getByRole('button', { name: '折叠侧边栏' })).toBeInTheDocument();
        },
        { timeout: 1500 },
      );

      // 再切回移动端：抽屉不应自动重新打开
      Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
      fireEvent(window, new Event('resize'));
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: '菜单' })).toBeInTheDocument();
        },
        { timeout: 1500 },
      );
      expect(document.querySelector('.drawer-mask')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: original, configurable: true });
    }
  });

  it('页面子组件抛错时错误边界兜底，不白屏且保留布局框架', () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    function Bomb(): JSX.Element {
      throw new Error('页面渲染炸了');
    }
    try {
      render(
        <AppLayout>
          <Bomb />
        </AppLayout>,
      );
      expect(screen.getByText('页面出错了')).toBeInTheDocument();
      expect(screen.getByText('页面渲染炸了')).toBeInTheDocument();
      // 布局框架仍在（侧栏/顶栏没有一起崩掉）
      expect(document.querySelector('.app-sider')).toBeInTheDocument();
      expect(document.querySelector('.app-header')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    } finally {
      consoleSpy.mockRestore();
    }
  });
});

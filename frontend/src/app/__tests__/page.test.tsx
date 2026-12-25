import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import HomePage from '@/app/(dashboard)/page';
import { dashboardApi } from '@/services/dashboard';
import { attendanceApi } from '@/services/attendance';
import { approvalApi } from '@/services/approval';
import { broadcastApi } from '@/services/broadcast';
import { clearDataCache } from '@/hooks/use-cached-data';

const mockedGetStats = dashboardApi.getStats as jest.Mock;
const mockedGetTodayPunch = attendanceApi.getTodayPunch as jest.Mock;
const mockedGetMyBalances = attendanceApi.getMyBalances as jest.Mock;

// 角色开关：工作台 KPI / 考勤概览按 isAdmin 分两套，测试按需切换
let mockIsAdmin = true;
jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({
    can: (code?: string) => (code ? mockIsAdmin : false),
  }),
}));

// 部门下拉的可选项来自共享缓存 hook，测试里直接给固定部门，避免真实请求
jest.mock('@/hooks/use-departments', () => ({
  useDepartments: () => ({
    departments: [
      { id: 2, name: '研发部' },
      { id: 3, name: '客服部' },
    ],
    loading: false,
  }),
}));

// ECharts 在 jsdom 里无法测量画布：图表只 stub 成数据摘要，
// option 口径由 lib/__tests__/dashboard-trend.test.ts 单独覆盖
jest.mock('@/components/TrendChart', () => ({
  __esModule: true,
  default: ({ points, label }: any) => (
    <div data-testid="trend-chart" data-label={label}>
      {points.map((p: any) => `${p.date}:${p.present}`).join(',')}
    </div>
  ),
}));

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    getTodayPunch: jest.fn().mockResolvedValue({ code: 0, data: null }),
    getMyBalances: jest.fn().mockResolvedValue({ code: 0, data: [] }),
    clockIn: jest.fn().mockResolvedValue({ code: 0, data: { status: 'normal' } }),
    clockOut: jest.fn().mockResolvedValue({ code: 0, data: { status: 'normal' } }),
    reverseGeocode: jest.fn().mockResolvedValue({ code: 0, data: { address: '' } }),
  },
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ title, subTitle, action, children }: any) => (
    <div data-testid="page-container">
      {title && <div data-testid="page-title">{title}</div>}
      {/* subTitle 是工作台的"统计口径"说明：mock 必须照实现渲染，否则口径断言测不到 */}
      {subTitle && <div data-testid="page-subtitle">{subTitle}</div>}
      <div data-testid="page-action">{action}</div>
      {children}
    </div>
  ),
}));

// 首页自身测试的 seam：不深入真实布局（真实布局由 AppLayout.test 覆盖）
jest.mock('@/components/AppLayout', () => ({
  __esModule: true,
  default: ({ title, activeMenu, children }: any) => (
    <div data-testid="app-layout" data-title={title} data-active-menu={activeMenu}>
      {children}
    </div>
  ),
}));

jest.mock('@/services/dashboard', () => ({
  dashboardApi: {
    getStats: jest.fn().mockResolvedValue({ code: 0, data: null }),
    // 组织看板（管理员可见）依赖这两个接口，缺 mock 会在渲染期抛「不是函数」
    getDepartmentStats: jest.fn().mockResolvedValue({ code: 0, data: [] }),
    getAttendanceTrend: jest.fn().mockResolvedValue({ code: 0, data: [] }),
  },
}));

// 审批分段面板的「我的申请 / 已办」数量请求：默认空列表，测试按需覆盖
jest.mock('@/services/approval', () => ({
  approvalApi: {
    listMySubmissions: jest
      .fn()
      .mockResolvedValue({ code: 0, data: { list: [], total: 0, page: 1, pageSize: 3 } }),
    listMyApproved: jest
      .fn()
      .mockResolvedValue({ code: 0, data: { list: [], total: 0, page: 1, pageSize: 3 } }),
  },
}));

// 右列公告面板：默认无公告，避免落到真实 axios 请求
jest.mock('@/services/broadcast', () => ({
  broadcastApi: {
    getPublicList: jest
      .fn()
      .mockResolvedValue({ code: 0, data: { list: [], total: 0, page: 1, pageSize: 4 } }),
  },
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// 任意图标名都返回可渲染组件，避免固定 mock 遗漏导致渲染崩溃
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

jest.mock('@arco-design/web-react', () => {
  const React = require('react');
  const List: any = ({ dataSource, render }: any) => (
    <div data-testid="list">
      {dataSource?.map((item: any, i: number) => (
        <div key={item.id ?? i}>{render ? render(item) : null}</div>
      ))}
    </div>
  );
  List.Item = ({ children, key }: any) => <div data-testid="list-item" data-key={key}>{children}</div>;
  List.Item.Meta = ({ avatar, title, description }: any) => (
    <div data-testid="meta">{avatar}{title}{description}</div>
  );
  return {
    Card: ({ children, onClick, className, style, title, extra, bodyStyle, loading }: any) => (
      <div
        data-testid="card"
        data-card-title={title}
        data-loading={String(loading)}
        data-body-style-padding={bodyStyle?.padding}
        onClick={onClick}
        className={className}
        style={style}
      >
        {title}
        {extra}
        {children}
      </div>
    ),
    Grid: {
      Row: ({ children }: any) => <div data-testid="grid-row">{children}</div>,
      Col: ({ children, span }: any) => <div data-testid="grid-col" data-span={span}>{children}</div>,
    },
    Typography: {
      Title: ({ heading, style, children }: any) => <h5 data-testid="title" style={style}>{children}</h5>,
      Text: ({ children, type }: any) => <span data-type={type}>{children}</span>,
    },
    Button: ({ children, onClick, loading, disabled, icon }: any) => (
      <button data-testid={`btn-${children}`} onClick={onClick} disabled={disabled || loading}>
        {icon}
        {children}
      </button>
    ),
    Tag: ({ children, color }: any) => <span data-tag-color={color}>{children}</span>,
    Avatar: ({ children }: any) => <span data-testid="avatar">{children}</span>,
    Badge: ({ children }: any) => <span data-testid="badge">{children}</span>,
    // 工作台四区块空态现在直接在 HomePage 渲染 Empty（此前仅在未渲染的 OrgChart 中使用）
    Empty: ({ description }: any) => <div data-testid="empty">{description}</div>,
    // DataState（OrgChart 骨架/错误态）依赖的组件
    Skeleton: ({ children }: any) => <div data-testid="skeleton">{children}</div>,
    Result: ({ subTitle, extra }: any) => (
      <div data-testid="result">{subTitle}{extra}</div>
    ),
    List,
    Message: { success: jest.fn(), error: jest.fn() },
    // 快捷操作管理面板（QuickActionsManager）用到的组件，缺一个就会在渲染期抛
    // "Element type is invalid"，导致整页测试全挂
    Modal: ({ visible, children, title, footer }: any) =>
      visible ? (
        <div data-testid="qa-modal">
          <div data-testid="qa-modal-title">{title}</div>
          {children}
          <div data-testid="qa-modal-footer">{footer}</div>
        </div>
      ) : null,
    Input: ({ value, onChange, placeholder, 'aria-label': ariaLabel }: any) => (
      <input
        value={value ?? ''}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => onChange?.(e.target.value)}
      />
    ),
    Checkbox: ({ checked, onChange, 'aria-label': ariaLabel }: any) => (
      <input type="checkbox" checked={!!checked} aria-label={ariaLabel} onChange={onChange} />
    ),
    // 部门筛选下拉：把可选项渲染成按钮，测试就能像用户一样"选一个部门"
    Select: ({ value, options = [], onChange, 'aria-label': ariaLabel }: any) => (
      <div data-testid="dept-select" data-value={String(value)} aria-label={ariaLabel}>
        {options.map((o: any) => (
          <button key={String(o.value)} type="button" onClick={() => onChange?.(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    ),
  };
});

describe('HomePage', () => {
  beforeEach(() => {
    clearDataCache();
    mockPush.mockClear();
    mockIsAdmin = true;
  });

  it('wraps content with PageContainer', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByTestId('page-container')).toBeInTheDocument());
  });

  it('不渲染冗余页面大标题（顶部已有全局面包屑）', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.queryByTestId('page-title')).toBeNull());
  });

  it('标题与日期按北京时间渲染（不受宿主机时区影响）', async () => {
    jest.useFakeTimers();
    // 2026-10-27T16:30:00Z = 北京时间 2026-10-28 00:30（周三）
    jest.setSystemTime(new Date('2026-10-27T16:30:00Z'));

    render(<HomePage />);

    // 标题是页面名字，不再随时段变成「夜深了，欢迎回来」
    expect(screen.getByText('今日概览')).toBeInTheDocument();
    expect(screen.getByText('10月28日 · 星期三')).toBeInTheDocument();
    jest.useRealTimers();
  });

  it('renders dashboard metric cards', async () => {
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText('在职员工')).toBeInTheDocument();
      expect(screen.getByText('今日出勤')).toBeInTheDocument();
      expect(screen.getAllByText('待审批').length).toBeGreaterThan(0);
      expect(screen.getByText('本月加班')).toBeInTheDocument();
    });
  });

  it('renders quick action entries', async () => {
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText('员工管理')).toBeInTheDocument();
      expect(screen.getByText('打卡')).toBeInTheDocument();
      expect(screen.getByText('考勤日报')).toBeInTheDocument();
      expect(screen.getByText('报销申请')).toBeInTheDocument();
    });
    // 下线模块（知识库/工单客服）不应再出现在首页快捷入口
    expect(screen.queryByText('知识库')).not.toBeInTheDocument();
    expect(screen.queryByText('工单客服')).not.toBeInTheDocument();
  });

  it('快捷入口是语义 button（键盘可达，WCAG SC 2.1.1）', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('员工管理')).toBeInTheDocument());
    const entry = screen.getByRole('button', { name: /员工管理/ });
    expect(entry.tagName).toBe('BUTTON');
    expect(entry).toHaveAttribute('type', 'button');
  });

  it('键盘 Enter 可触发快捷入口（与鼠标点击等价）', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('员工管理')).toBeInTheDocument());
    const entry = screen.getByRole('button', { name: /员工管理/ });
    entry.focus();
    expect(document.activeElement).toBe(entry);
    await user.keyboard('{Enter}');
    expect(mockPush).toHaveBeenCalledWith('/employees');
  });

  it('「查看全部 / 查看详情」入口是 button 而非仅 hover 可点的 span', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('待办事项')).toBeInTheDocument());
    for (const name of [/查看全部/, /查看详情/]) {
      const btns = screen.getAllByRole('button', { name });
      expect(btns.length).toBeGreaterThan(0);
      for (const b of btns) expect(b.tagName).toBe('BUTTON');
    }
  });

  it('navigates when a quick action card is clicked', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('员工管理')).toBeInTheDocument());
    await user.click(screen.getByText('员工管理'));
    expect(mockPush).toHaveBeenCalledWith('/employees');
    await user.click(screen.getByText('报销申请'));
    expect(mockPush).toHaveBeenCalledWith('/expense?tab=my');
  });
});

// ============================================================
// 工作台四区块接真实接口字段（todoTop / notificationTop / myWeek / mySubmissionsTop）
// ============================================================

const FULL_STATS = {
  employeeCount: 12,
  attendanceCount: 8,
  todayLateCount: 1,
  monthOvertimeHours: 6.5,
  pendingApprovals: 2,
  monthlySalary: null,
  employeeId: 1,
  todoTop: [
    { id: 11, instanceId: 3, title: '张三的请假申请', createdAt: new Date().toISOString() },
    { id: 12, instanceId: 4, title: '李四的报销申请', createdAt: new Date().toISOString() },
  ],
  notificationTop: [
    { id: 21, title: '本月工资条已发放', type: 'system', read: false, createdAt: new Date().toISOString() },
  ],
  mySubmissionsTop: [
    { id: 31, title: '年假申请（2天）', status: 'approved', createdAt: new Date().toISOString() },
    { id: 32, title: '加班申请（3小时）', status: 'pending', createdAt: new Date().toISOString() },
  ],
  myWeek: { workDays: 4, lateDays: 1, absentDays: 0, avgWorkHours: 8.5 },
};

describe('HomePage — 工作台四区块渲染 stats 新字段', () => {  beforeEach(() => {
    clearDataCache();
    mockIsAdmin = true;
    mockedGetStats.mockResolvedValue({ code: 0, data: { ...FULL_STATS } });
  });

  afterEach(() => {
    // 还原为文件顶部模块级 mock 的默认返回，避免污染其他 describe
    mockedGetStats.mockResolvedValue({ code: 0, data: null });
  });

  it('待办事项渲染 todoTop 条目并直达单据详情', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('张三的请假申请')).toBeInTheDocument());
    expect(screen.getByText('李四的报销申请')).toBeInTheDocument();

    // 跳跃列表页直达详情，用户不必在列表里二次查找
    await user.click(screen.getByText('张三的请假申请'));
    expect(mockPush).toHaveBeenCalledWith('/approval/instances/3');
    await user.click(screen.getByText('李四的报销申请'));
    expect(mockPush).toHaveBeenCalledWith('/approval/instances/4');
  });

  it('最新通知渲染 notificationTop 条目', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('本月工资条已发放')).toBeInTheDocument());
  });

  it('本周考勤概览渲染 myWeek 数值（出勤/迟到/缺勤/平均工时）', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('正常出勤')).toBeInTheDocument());
    // KPI 数值随 stats 异步到达，需 waitFor
    await waitFor(() => expect(screen.getByText('4')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('8.5h')).toBeInTheDocument());
  });

  it('KPI 展示本月加班与今日迟到人数（后端已在算，别再挂着恒为 — 的假工资卡）', async () => {
    render(<HomePage />);

    // 本月加班：后端 monthOvertimeHours 的真实聚合值（StatCard 有数字滚动，需等终值）
    await waitFor(() => expect(screen.getByText('本月加班')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('6.5')).toBeInTheDocument());
    // 迟到人数作为「今日出勤」的补充说明，而不是摆一个空卡
    expect(screen.getByText('其中迟到 1 人')).toBeInTheDocument();
    // 恒为 null 的薪资字段不再占 KPI 位
    expect(screen.queryByText('本月工资')).toBeNull();
    expect(screen.queryByText(/¥/)).toBeNull();
  });

  it('没有迟到时「今日出勤」改报出勤率，不显示「其中迟到 0 人」', async () => {
    mockedGetStats.mockResolvedValue({
      code: 0,
      data: { ...FULL_STATS, todayLateCount: 0 },
    });
    render(<HomePage />);

    // 8 / 12 = 67%，比「今日打卡」这种把标签换个说法的填充词更有信息量
    await waitFor(() => expect(screen.getByText('出勤率 67%')).toBeInTheDocument());
    expect(screen.queryByText(/其中迟到/)).toBeNull();
  });

  it('今日无人打卡时明说「暂无打卡记录」，避免用户误判数据没同步', async () => {
    mockedGetStats.mockResolvedValue({
      code: 0,
      data: { ...FULL_STATS, attendanceCount: 0, todayLateCount: 0 },
    });
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('今日暂无打卡记录')).toBeInTheDocument());
    expect(screen.queryByText(/出勤率/)).toBeNull();
  });

  it('我的申请进度渲染 mySubmissionsTop 并按状态映射文案与颜色', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /我的申请/ })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: /我的申请/ }));
    await waitFor(() => expect(screen.getByText('年假申请（2天）')).toBeInTheDocument());
    expect(screen.getByText('已通过')).toBeInTheDocument();
    expect(screen.getByText('审批中')).toBeInTheDocument();
  });

  it('stats 为 null 时各区块走空态（待办 / 通知 / 申请 / 已办 / 考勤概览）', async () => {
    mockedGetStats.mockResolvedValue({ code: 0, data: null });
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('暂无待办')).toBeInTheDocument());
    expect(screen.getByText('暂无通知')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /我的申请/ }));
    await waitFor(() => expect(screen.getByText('暂无申请')).toBeInTheDocument());

    await user.click(screen.getByRole('tab', { name: /已办/ }));
    await waitFor(() => expect(screen.getByText('暂无已办')).toBeInTheDocument());

    // myWeek 为 null → 四个 KPI 值显示 '—'
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);
  });

  it('统计接口失败时 KPI 区展示错误态与重试，不再伪装成 0', async () => {
    mockedGetStats.mockRejectedValueOnce(new Error('统计数据加载失败'));
    render(<HomePage />);

    await waitFor(() =>
      expect(screen.getAllByRole('alert')[0]).toHaveTextContent('统计数据加载失败'),
    );
    expect(screen.getAllByRole('button', { name: '重试' }).length).toBeGreaterThan(0);
    // 失败时不应把「在职员工 0 人」这类假数据摆出来
    expect(screen.queryByText('在职员工')).toBeNull();

    mockedGetStats.mockResolvedValue({ code: 0, data: { ...FULL_STATS } });
    await userEvent.click(screen.getAllByRole('button', { name: '重试' })[0]);
    await waitFor(() => expect(screen.getByText('在职员工')).toBeInTheDocument());
  });

  it('统计接口失败时四个区块不把失败伪装成「暂无待办 / 暂无通知 / 暂无申请」', async () => {
    mockedGetStats.mockRejectedValueOnce(new Error('统计数据加载失败'));
    render(<HomePage />);

    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(screen.queryByText('暂无待办')).toBeNull();
    expect(screen.queryByText('暂无通知')).toBeNull();
    expect(screen.queryByText('暂无申请')).toBeNull();
    // 本周考勤概览也不能以「—」冒充真实结果
    expect(screen.queryByText('正常出勤')).toBeNull();
  });

  it('统计接口加载中不先摆出 0 人 0 项', async () => {
    mockedGetStats.mockReturnValue(new Promise(() => {}));
    render(<HomePage />);

    await waitFor(() => expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0));
    expect(screen.queryByText('在职员工')).toBeNull();
    expect(screen.queryByText('暂无待办')).toBeNull();
  });
});

// ============================================================
// 角色差异化 / 今日状态 / 交互断链
// ============================================================

describe('HomePage — 角色差异化与今日状态', () => {
  beforeEach(() => {
    clearDataCache();
    mockPush.mockClear();
    mockIsAdmin = true;
    mockedGetStats.mockResolvedValue({ code: 0, data: { ...FULL_STATS } });
    mockedGetTodayPunch.mockResolvedValue({ code: 0, data: null });
    mockedGetMyBalances.mockResolvedValue({ code: 0, data: [] });
  });

  afterEach(() => {
    mockedGetStats.mockResolvedValue({ code: 0, data: null });
  });

  it('普通员工看不到全局人力数字，只看与自己相关的指标', async () => {
    mockIsAdmin = false;
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('本周出勤')).toBeInTheDocument());
    // 全局人力/全员加班对普通员工没有决策价值
    expect(screen.queryByText('在职员工')).toBeNull();
    expect(screen.queryByText('今日出勤')).toBeNull();
    expect(screen.queryByText('本月加班')).toBeNull();
    // 本周考勤概览与组织看板同属管理者视角，员工侧重复数据不再出现
    expect(screen.queryByText('正常出勤')).toBeNull();
  });

  it('管理员保留全局视角，且组织看板下沉到页面末尾', async () => {
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('在职员工')).toBeInTheDocument());
    // 管理员侧不出现员工专属指标，两套卡不混排
    expect(screen.queryByText('本周出勤')).toBeNull();
    // 组织看板标题在「最新通知」之后（DOM 顺序上处于页尾）
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings.indexOf('部门人力分布')).toBeGreaterThan(headings.indexOf('最新通知'));
  });

  it('今日打卡渲染上下班时间、班次与后端口径的准入提示', async () => {
    mockedGetTodayPunch.mockResolvedValue({
      code: 0,
      data: {
        status: 'normal',
        firstPunch: '2026-10-30T01:02:00.000Z', // 北京时间 09:02
        lastPunch: null,
        hasSchedule: true,
        isRestDay: false,
        shift: { startTime: '09:00', endTime: '18:00' },
        clockIn: { allowed: false, message: '已打卡上班' },
        clockOut: { allowed: false, message: '还需等待 45 分钟' },
      },
    });
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('09:02')).toBeInTheDocument());
    expect(screen.getByText('09:00–18:00')).toBeInTheDocument();
    expect(screen.getByText('正常')).toBeInTheDocument();
    // 提示文案直接取后端准入 message，与打卡页保持同一口径
    expect(screen.getByText('还需等待 45 分钟')).toBeInTheDocument();
  });

  it('休息日 / 未排班给出明确原因，而不是把按钮置灰让人猜', async () => {
    mockedGetTodayPunch.mockResolvedValue({
      code: 0,
      data: { status: 'rest', hasSchedule: true, isRestDay: true, clockIn: null, clockOut: null },
    });
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('休息日，无需打卡')).toBeInTheDocument());
  });

  it('未排班时提示先去排班', async () => {
    mockedGetTodayPunch.mockResolvedValue({
      code: 0,
      data: { status: 'absent', hasSchedule: false, isRestDay: false, clockIn: null, clockOut: null },
    });
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('今日未排班，请先联系排班人')).toBeInTheDocument());
  });

  it('首页今日打卡可直接一键上班打卡', async () => {
    const user = userEvent.setup();
    mockedGetTodayPunch.mockResolvedValue({
      code: 0,
      data: {
        status: 'absent',
        firstPunch: null,
        lastPunch: null,
        hasSchedule: true,
        isRestDay: false,
        punchPolicy: 'any',
        clockIn: { allowed: true, message: '可打卡' },
        clockOut: { allowed: false, message: '请先上班打卡' },
      },
    });
    render(<HomePage />);

    const btn = await screen.findByRole('button', { name: '上班打卡' });
    await user.click(btn);
    await waitFor(() => expect(attendanceApi.clockIn).toHaveBeenCalledWith({}));
  });

  it('需要定位但设备不支持定位时，提示按公司网络校验且仍可打卡', async () => {
    const originalGeo = window.navigator.geolocation;
    Object.defineProperty(window.navigator, 'geolocation', {
      value: undefined,
      configurable: true,
    });
    try {
      const user = userEvent.setup();
      mockedGetTodayPunch.mockResolvedValue({
        code: 0,
        data: {
          status: 'absent',
          firstPunch: null,
          lastPunch: null,
          hasSchedule: true,
          isRestDay: false,
          punchPolicy: 'office',
          locations: [{ id: 1, name: '总部', latitude: 31.2, longitude: 121.4, radius: 200 }],
          clockIn: { allowed: true, message: '可打卡' },
          clockOut: { allowed: false, message: '请先上班打卡' },
        },
      });
      render(<HomePage />);

      await waitFor(() =>
        expect(screen.getByText(/台式机通常没有 GPS/)).toBeInTheDocument(),
      );
      const btn = screen.getByRole('button', { name: '上班打卡' });
      expect(btn).not.toBeDisabled();
      await user.click(btn);
      await waitFor(() => expect(attendanceApi.clockIn).toHaveBeenCalledWith({}));
    } finally {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: originalGeo,
        configurable: true,
      });
    }
  });

  it('假期余额优先展示年假，剩余天数 = 总额度 − 已用', async () => {
    mockedGetMyBalances.mockResolvedValue({
      code: 0,
      data: [
        { id: 1, vacationType: { code: 'personal', name: '事假', isPaid: false }, totalDays: 10, usedDays: 3 },
        { id: 2, vacationType: { code: 'annual', name: '年假', isPaid: true }, totalDays: 5, usedDays: 2 },
      ],
    });
    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('年假剩余')).toBeInTheDocument());
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('已用')).toBeInTheDocument();
  });

  it('我的申请条目可点击（不再是只读死块）', async () => {
    const user = userEvent.setup();
    render(<HomePage />);

    await waitFor(() => expect(screen.getByRole('tab', { name: /我的申请/ })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: /我的申请/ }));
    await waitFor(() => expect(screen.getByText('年假申请（2天）')).toBeInTheDocument());
    await user.click(screen.getByText('年假申请（2天）'));
    expect(mockPush).toHaveBeenCalledWith('/approval/mine?tab=submissions');
  });

  it('hero 展示数据更新时间，让「0 人」这类数值可自证新鲜度', async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText(/更新于/)).toBeInTheDocument());
  });
});
// ============================================================
// 整页跟随部门（ADR-0036）：KPI / 趋势图 / 部门分布同一口径
// ============================================================

const TREND_30 = Array.from({ length: 30 }, (_, i) => ({
  date: `2026-11-${String(15 + i).padStart(2, '0')}`,
  present: i % 7 === 0 ? 0 : 8,
  late: i % 5 === 0 ? 1 : 0,
  leave: 0,
  absent: 0,
}));

const SCOPED_STATS = {
  ...FULL_STATS,
  departmentScope: { all: true, visibleIds: [], appliedIds: null },
};

describe('HomePage — 整页跟随部门筛选', () => {
  const mockedGetTrend = dashboardApi.getAttendanceTrend as jest.Mock;
  const mockedGetDeptStats = dashboardApi.getDepartmentStats as jest.Mock;

  beforeEach(() => {
    clearDataCache();
    mockIsAdmin = true;
    mockedGetStats.mockResolvedValue({ code: 0, data: { ...SCOPED_STATS } });
    mockedGetTrend.mockResolvedValue({ code: 0, data: TREND_30 });
    mockedGetDeptStats.mockResolvedValue({ code: 0, data: [] });
  });

  afterEach(() => {
    mockedGetStats.mockResolvedValue({ code: 0, data: null });
    mockedGetTrend.mockResolvedValue({ code: 0, data: [] });
  });

  it('默认不传部门（全公司口径），口径文案说清楚', async () => {
    render(<HomePage />);

    await waitFor(() => expect(mockedGetStats).toHaveBeenCalledWith(undefined));
    expect(screen.getByText('统计口径：全部部门')).toBeInTheDocument();
  });

  it('选部门后 KPI、趋势图、部门分布一起按该部门重取（不再是"只有一张图跟着变"）', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByTestId('dept-select')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '研发部' }));

    await waitFor(() => expect(mockedGetStats).toHaveBeenCalledWith(2));
    await waitFor(() => expect(mockedGetTrend).toHaveBeenCalledWith(30, 2));
    await waitFor(() => expect(mockedGetDeptStats).toHaveBeenCalledWith(2));
    expect(screen.getByText('统计口径：研发部（含子部门）')).toBeInTheDocument();
  });

  it('趋势图标题带上口径，图例交给 ECharts 自己的图例', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByTestId('trend-chart')).toBeInTheDocument());
    expect(screen.getByTestId('trend-chart')).toHaveAttribute(
      'data-label',
      '近 30 日出勤趋势（全部部门）',
    );

    await user.click(screen.getByRole('button', { name: '客服部' }));
    await waitFor(() =>
      expect(screen.getByTestId('trend-chart')).toHaveAttribute(
        'data-label',
        '近 30 日出勤趋势（客服部）',
      ),
    );
  });

  it('部门的「本月加班」说明改成「某部累计」，不再说全员', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('全员累计')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '研发部' }));
    await waitFor(() => expect(screen.getByText('研发部累计')).toBeInTheDocument());
    expect(screen.queryByText('全员累计')).toBeNull();
  });

  it('受限用户的部门下拉只列可见部门（选了也查不到的部门不给选）', async () => {
    mockedGetStats.mockResolvedValue({
      code: 0,
      data: { ...SCOPED_STATS, departmentScope: { all: false, visibleIds: [3], appliedIds: [3] } },
    });
    render(<HomePage />);
    await waitFor(() => expect(screen.getByTestId('dept-select')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: '客服部' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '研发部' })).toBeNull();
  });
});

// ============================================================
// 工作台 Workplace 改造：分段审批面板 / 公告 / 部门环形图
// ============================================================

describe('HomePage — 工作台 Workplace 改造', () => {
  const mockedListApproved = approvalApi.listMyApproved as jest.Mock;
  const mockedListSubmissions = approvalApi.listMySubmissions as jest.Mock;
  const mockedBroadcasts = broadcastApi.getPublicList as jest.Mock;
  const mockedGetDeptStats = dashboardApi.getDepartmentStats as jest.Mock;

  const emptyPage = (pageSize: number) => ({
    code: 0,
    data: { list: [], total: 0, page: 1, pageSize },
  });

  beforeEach(() => {
    clearDataCache();
    mockPush.mockClear();
    mockIsAdmin = true;
    mockedGetStats.mockResolvedValue({ code: 0, data: { ...FULL_STATS } });
    mockedListApproved.mockResolvedValue(emptyPage(3));
    mockedListSubmissions.mockResolvedValue(emptyPage(3));
    mockedBroadcasts.mockResolvedValue(emptyPage(4));
    mockedGetDeptStats.mockResolvedValue({ code: 0, data: [] });
  });

  afterEach(() => {
    mockedGetStats.mockResolvedValue({ code: 0, data: null });
    mockedListApproved.mockResolvedValue(emptyPage(3));
    mockedListSubmissions.mockResolvedValue(emptyPage(3));
    mockedBroadcasts.mockResolvedValue(emptyPage(4));
    mockedGetDeptStats.mockResolvedValue({ code: 0, data: [] });
  });

  it('待办分段带数量，切到已办显示已办条目并可直达单据', async () => {
    const user = userEvent.setup();
    mockedListApproved.mockResolvedValue({
      code: 0,
      data: {
        list: [
          {
            id: 51,
            instanceId: 9,
            title: '王五的采购申请',
            workflowName: '采购审批',
            workflowCode: 'purchase',
            applicantName: '王五',
            nodeName: '部门审批',
            action: 'approve',
            instanceStatus: 'approved',
            handledAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
          },
        ],
        total: 5,
        page: 1,
        pageSize: 3,
      },
    });
    render(<HomePage />);
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /待办/ })).toHaveTextContent('2'),
    );
    await waitFor(() => expect(screen.getByRole('tab', { name: /已办/ })).toHaveTextContent('5'));

    await user.click(screen.getByRole('tab', { name: /已办/ }));
    await waitFor(() => expect(screen.getByText('王五的采购申请')).toBeInTheDocument());
    await user.click(screen.getByText('王五的采购申请'));
    expect(mockPush).toHaveBeenCalledWith('/approval/instances/9');
  });

  it('我的申请分段展示总数（来自列表接口 total）', async () => {
    mockedListSubmissions.mockResolvedValue({
      code: 0,
      data: {
        list: [
          {
            id: 61,
            instanceId: 7,
            title: '病假申请',
            module: 'attendance',
            workflowName: '请假审批',
            currentNodeName: '部门审批',
            status: 'pending',
            submitTime: new Date().toISOString(),
          },
        ],
        total: 4,
        page: 1,
        pageSize: 3,
      },
    });
    render(<HomePage />);
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /我的申请/ })).toHaveTextContent('4'),
    );
  });

  it('右列公告面板渲染已发布公告并可跳公告中心', async () => {
    const user = userEvent.setup();
    mockedBroadcasts.mockResolvedValue({
      code: 0,
      data: {
        list: [
          {
            id: 71,
            title: '春节放假安排',
            content: '...',
            status: 'published',
            recipientType: 'all',
            priority: 'important',
            publishedAt: new Date().toISOString(),
            read: false,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 4,
      },
    });
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('春节放假安排')).toBeInTheDocument());
    await user.click(screen.getByText('春节放假安排'));
    expect(mockPush).toHaveBeenCalledWith('/broadcasts');
  });

  it('部门人力分布用环形图 + 图例呈现（人数与占比）', async () => {
    mockedGetDeptStats.mockResolvedValue({
      code: 0,
      data: [
        { id: 2, name: '研发部', count: 8 },
        { id: 3, name: '客服部', count: 4 },
      ],
    });
    render(<HomePage />);
    await waitFor(() =>
      expect(screen.getByRole('img', { name: '部门人数分布，共 12 人' })).toBeInTheDocument(),
    );
    expect(screen.getByText('8 人')).toBeInTheDocument();
    expect(screen.getByText('67%')).toBeInTheDocument();
    expect(screen.getByText('33%')).toBeInTheDocument();
  });
});


describe('HomePage — 今日考勤异常', () => {
  beforeEach(() => {
    clearDataCache();
    mockIsAdmin = true;
    mockedGetStats.mockResolvedValue({
      code: 0,
      data: {
        ...FULL_STATS,
        todayExceptions: [
          {
            id: 101,
            employeeId: 8,
            employeeName: '张三',
            departmentName: '客服部',
            status: 'late',
            lateMinutes: 15,
            earlyMinutes: 0,
            missingIn: true,
            missingOut: false,
          },
        ],
      },
    });
  });

  afterEach(() => {
    mockedGetStats.mockResolvedValue({ code: 0, data: null });
  });

  it('管理员首屏展示今日考勤异常并可直接跳转日报处理', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await waitFor(() => expect(screen.getByText('今日考勤异常')).toBeInTheDocument());
    expect(screen.getByText('张三')).toBeInTheDocument();
    expect(screen.getByText('上班缺卡')).toBeInTheDocument();
    expect(screen.getByText('迟到 15 分钟')).toBeInTheDocument();

    await user.click(screen.getByText('张三'));
    expect(mockPush).toHaveBeenCalledWith('/attendance/reports?tab=daily');
  });
});

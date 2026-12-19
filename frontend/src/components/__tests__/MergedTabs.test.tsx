import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import MergedTabs, { type MergedTab } from '@/components/MergedTabs';

const mockReplace = jest.fn();
const mockSearchParams = { current: new URLSearchParams() };

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  usePathname: () => '/attendance/reports',
  useSearchParams: () => mockSearchParams.current,
}));

jest.mock('@/store/auth', () => {
  const state = {
    user: { permissions: ['attendance:view', 'attendance:manage'] },
  };
  const useAuthStore = jest.fn((selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state,
  );
  (useAuthStore as any).getState = () => state;
  return { useAuthStore };
});

// Arco Tabs 桩：把 TabPane 的 title 渲染成按钮，只渲染当前激活 pane 的内容
jest.mock('@arco-design/web-react', () => {
  const Tabs = ({ children, activeTab, onChange }: any) => {
    const panes = (Array.isArray(children) ? children : [children]).filter(Boolean);
    return (
      <div>
        <div role="tablist">
          {panes.map((pane: any) => (
            <button
              key={pane.key}
              role="tab"
              aria-selected={pane.key === activeTab}
              onClick={() => onChange(pane.key)}
            >
              {pane.props.title}
            </button>
          ))}
        </div>
        {/* 与 Arco 一致：已挂载的 pane 切走后隐藏而非卸载，否则「切回保留状态」不成立 */}
        {panes.map((pane: any) => (
          <div key={pane.key} hidden={pane.key !== activeTab}>
            {pane.props.children}
          </div>
        ))}
      </div>
    );
  };
  Tabs.TabPane = ({ children }: any) => <>{children}</>;
  const Empty = ({ description }: any) => <div data-testid="empty">{description}</div>;
  return { Tabs, Empty };
});

const TABS: MergedTab[] = [
  { key: 'daily', label: '考勤日报', permission: 'attendance:view', render: () => <div>日报内容</div> },
  { key: 'monthly', label: '考勤月报', permission: 'attendance:view', render: () => <div>月报内容</div> },
  { key: 'rules', label: '规则配置', permission: 'attendance:manage', render: () => <div>规则内容</div> },
];

beforeEach(() => {
  mockReplace.mockClear();
  mockSearchParams.current = new URLSearchParams();
});

describe('MergedTabs — 合并页的页内 Tab', () => {
  it('无 tab 参数时默认打开第一个可见 Tab', () => {
    render(<MergedTabs tabs={TABS} />);
    expect(screen.getByText('日报内容')).toBeInTheDocument();
    expect(screen.queryByText('月报内容')).not.toBeInTheDocument();
  });

  it('URL 里的 tab 参数决定当前 Tab（刷新/分享链接可回到同一视图）', () => {
    mockSearchParams.current = new URLSearchParams('tab=monthly');
    render(<MergedTabs tabs={TABS} />);
    expect(screen.getByText('月报内容')).toBeInTheDocument();
  });

  it('点击 Tab 用 replace 同步 URL，不新增历史记录', async () => {
    const user = userEvent.setup();
    render(<MergedTabs tabs={TABS} />);

    await user.click(screen.getByRole('tab', { name: '考勤月报' }));
    expect(mockReplace).toHaveBeenCalledWith('/attendance/reports?tab=monthly', { scroll: false });
  });

  it('切换 Tab 不携带上一个 Tab 的筛选参数（避免筛选条件串页）', async () => {
    const user = userEvent.setup();
    mockSearchParams.current = new URLSearchParams('tab=daily&status=late&departmentId=2');
    render(<MergedTabs tabs={TABS} />);

    await user.click(screen.getByRole('tab', { name: '考勤月报' }));
    expect(mockReplace).toHaveBeenCalledWith('/attendance/reports?tab=monthly', { scroll: false });
  });

  it('无权限的 Tab 不渲染（合并入口内部的权限裁剪）', () => {
    render(<MergedTabs tabs={[{ ...TABS[2], permission: 'vacation:manage' }]} />);
    expect(screen.getByTestId('empty')).toBeInTheDocument();
    expect(screen.queryByText('规则内容')).not.toBeInTheDocument();
  });

  it('切走再切回保留已访问 Tab 的挂载状态（不丢筛选条件）', async () => {
    const user = userEvent.setup();
    const tabs: MergedTab[] = [
      { key: 'a', label: 'A', render: () => <input aria-label="A 输入框" /> },
      { key: 'b', label: 'B', render: () => <div>B 内容</div> },
    ];
    const { rerender } = render(<MergedTabs tabs={tabs} />);

    await user.type(screen.getByLabelText('A 输入框'), '保留我');

    // 模拟路由更新：URL 换成 tab=b 后重渲染
    mockSearchParams.current = new URLSearchParams('tab=b');
    rerender(<MergedTabs tabs={tabs} />);
    expect(screen.getByText('B 内容')).toBeInTheDocument();

    mockSearchParams.current = new URLSearchParams('tab=a');
    rerender(<MergedTabs tabs={tabs} />);
    expect(screen.getByLabelText('A 输入框')).toHaveValue('保留我');
  });
});

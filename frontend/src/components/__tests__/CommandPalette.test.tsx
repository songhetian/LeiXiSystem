import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import CommandPalette from '@/components/CommandPalette';
import { usePaletteStore } from '@/store/palette';
import { useAuthStore } from '@/store/auth';
import { employeeApi } from '@/services/employee';
import { clearDataCache } from '@/hooks/use-cached-data';

const mockPush = jest.fn();

jest.mock('@/services/employee', () => ({
  employeeApi: { getList: jest.fn() },
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

/** 浮层外放一个可聚焦按钮，用来验证「关闭后焦点还回去」 */
function renderWithOutsideTrigger() {
  return render(
    <>
      <button>外部触发按钮</button>
      <CommandPalette />
    </>,
  );
}

async function openPalette(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard('{Control>}k{/Control}');
  return screen.findByRole('dialog', { name: '命令面板' });
}

describe('CommandPalette - 手写浮层的焦点管理', () => {
  beforeEach(() => {
    mockPush.mockClear();
    (employeeApi.getList as jest.Mock).mockReset();
    clearDataCache();
    useAuthStore.setState({ user: null, isAuthenticated: false, isMockUser: false });
    // store 是模块级单例：用例间复位开关，避免上一个用例的 open 状态泄漏
    usePaletteStore.setState({ open: false });
  });

  it('用 Ctrl+K 打开后暴露 dialog 语义（role=dialog + aria-modal）', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();

    const dialog = await openPalette(user);

    expect(dialog).toHaveAttribute('aria-modal', 'true');
  });

  it('打开后焦点自动进入浮层内的搜索框', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();

    await openPalette(user);

    expect(screen.getByPlaceholderText('搜索页面、员工...')).toHaveFocus();
  });

  it('搜索框是唯一可聚焦元素时，按 Tab 不逃出浮层（焦点仍留在浮层内）', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();

    const dialog = await openPalette(user);
    const input = screen.getByPlaceholderText('搜索页面、员工...');

    await user.tab();

    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(input).toHaveFocus();
  });

  it('按 Esc 关闭后，焦点回到打开浮层前的元素', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();

    const trigger = screen.getByText('外部触发按钮');
    await user.click(trigger);
    expect(trigger).toHaveFocus();

    await openPalette(user);
    expect(screen.getByPlaceholderText('搜索页面、员工...')).toHaveFocus();

    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '命令面板' })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });
});

describe('CommandPalette - 边界、权限与错误态', () => {
  const employee = { id: 7, employeeNo: 'E007', name: '张三', departmentName: '研发部' };

  beforeEach(() => {
    mockPush.mockClear();
    (employeeApi.getList as jest.Mock).mockReset();
    clearDataCache();
    usePaletteStore.setState({ open: false });
    useAuthStore.setState({ user: null, isAuthenticated: false, isMockUser: false });
  });

  it('空查询展示全部可见页面命令', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
    expect(screen.queryByText('未找到匹配结果')).not.toBeInTheDocument();
  });

  it('无匹配结果时展示空态，Enter 不跳转', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    await user.type(screen.getByPlaceholderText('搜索页面、员工...'), 'zzzz-no-match');
    expect(await screen.findByText('未找到匹配结果')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('超长查询不会崩溃且展示空态', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    await user.type(screen.getByPlaceholderText('搜索页面、员工...'), 'x'.repeat(500));
    expect(await screen.findByText('未找到匹配结果')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '命令面板' })).toBeInTheDocument();
  });

  it('无 employee:view 权限时即使输入 ≥2 字符也不请求员工接口', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    await user.type(screen.getByPlaceholderText('搜索页面、员工...'), '张三');
    await new Promise((r) => setTimeout(r, 350));
    expect(employeeApi.getList).not.toHaveBeenCalled();
  });

  it('有 employee:view 权限时防抖搜索员工并展示员工分组', async () => {
    useAuthStore.setState({
      user: { id: 1, username: 'u', name: 'U', permissions: ['employee:view'] },
      isAuthenticated: true,
      isMockUser: false,
    });
    (employeeApi.getList as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [employee], total: 1, page: 1, pageSize: 5 },
    });
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    await user.type(screen.getByPlaceholderText('搜索页面、员工...'), '张三');

    await waitFor(() => expect(employeeApi.getList).toHaveBeenCalled(), { timeout: 2000 });
    expect(await screen.findByText('张三')).toBeInTheDocument();
    expect(screen.getByText('员工')).toBeInTheDocument();
  });

  it('员工搜索接口 reject 时展示失败文案（而不是「未找到匹配结果」）', async () => {
    useAuthStore.setState({
      user: { id: 1, username: 'u', name: 'U', permissions: ['employee:view'] },
      isAuthenticated: true,
      isMockUser: false,
    });
    (employeeApi.getList as jest.Mock).mockRejectedValue(new Error('网络错误'));
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    await user.type(screen.getByPlaceholderText('搜索页面、员工...'), '张三');

    expect(await screen.findByText('员工搜索失败，请稍后重试', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.queryByText('未找到匹配结果')).not.toBeInTheDocument();
  });

  it('员工搜索业务码非 0 同样按失败处理', async () => {
    useAuthStore.setState({
      user: { id: 1, username: 'u', name: 'U', permissions: ['employee:view'] },
      isAuthenticated: true,
      isMockUser: false,
    });
    (employeeApi.getList as jest.Mock).mockResolvedValue({ code: 500, message: '服务异常', data: { list: [] } });
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    await user.type(screen.getByPlaceholderText('搜索页面、员工...'), '张三');

    expect(await screen.findByText('员工搜索失败，请稍后重试', {}, { timeout: 2000 })).toBeInTheDocument();
  });

  it('键盘边界：↑ 在首项不越界，↓ 在末项不越界，Enter 选中当前项', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowUp}');
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');

    // 连续 ↓ 到底后继续按不越界
    for (let i = 0; i < options.length + 3; i += 1) await user.keyboard('{ArrowDown}');
    const after = screen.getAllByRole('option');
    expect(after[after.length - 1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Enter}');
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(usePaletteStore.getState().open).toBe(false);
  });

  it('点击结果条目跳转并关闭面板', async () => {
    const user = userEvent.setup();
    renderWithOutsideTrigger();
    await openPalette(user);
    const first = screen.getAllByRole('option')[0];
    const label = first.querySelector('.cmdk-item-label')?.textContent || '';
    await user.click(first);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(label).toBeTruthy();
    expect(usePaletteStore.getState().open).toBe(false);
  });

  it('点击遮罩关闭面板', async () => {
    const user = userEvent.setup();
    const { container } = renderWithOutsideTrigger();
    await openPalette(user);
    const overlay = container.querySelector('.cmdk-overlay') as HTMLElement;
    fireEvent.click(overlay);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '命令面板' })).not.toBeInTheDocument();
    });
  });

  it('组件卸载时复位 store 的 open，避免登出后残留打开状态', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithOutsideTrigger();
    await openPalette(user);
    expect(usePaletteStore.getState().open).toBe(true);
    act(() => unmount());
    expect(usePaletteStore.getState().open).toBe(false);
  });
});

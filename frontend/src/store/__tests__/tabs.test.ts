import { useTabsStore, MAX_TABS } from '@/store/tabs';

// 页签 store 是模块级单例，测试间需重置初始状态，避免串用例。
const resetTabs = () =>
  useTabsStore.setState({ tabs: [{ path: '/', label: '工作台' }] });

describe('tabs store — 切换页签重渲染优化', () => {
  beforeEach(resetTabs);

  it('重复访问已打开的同一页签（同路径同标题）时返回同一引用，避免无关重渲染', () => {
    const { addTab } = useTabsStore.getState();
    addTab('/employees', '员工列表');
    const first = useTabsStore.getState().tabs;
    expect(first.map((t) => t.path)).toEqual(['/', '/employees']);

    // 再次登记同一路径 + 标题：应保持引用不变，而非每次生成新数组
    addTab('/employees', '员工列表');
    const second = useTabsStore.getState().tabs;
    expect(second).toBe(first);
  });

  it('同路径但标题变化时更新标签并产生新引用', () => {
    const { addTab } = useTabsStore.getState();
    addTab('/employees', '员工列表');
    const first = useTabsStore.getState().tabs;

    addTab('/employees', '员工列表(新)');
    const second = useTabsStore.getState().tabs;
    expect(second).not.toBe(first);
    expect(second.find((t) => t.path === '/employees')?.label).toBe('员工列表(新)');
  });

  it('打开新页签追加，既有页签不会重复', () => {
    const { addTab } = useTabsStore.getState();
    addTab('/a', 'A');
    addTab('/b', 'B');
    addTab('/a', 'A');
    const tabs = useTabsStore.getState().tabs;
    expect(tabs.map((t) => t.path)).toEqual(['/', '/a', '/b']);
  });

  it('固定页签（/ 与 /profile）不可关闭', () => {
    useTabsStore.getState().addTab('/profile', '个人中心');
    useTabsStore.getState().addTab('/employees', '员工列表');
    useTabsStore.getState().removeTab('/');
    useTabsStore.getState().removeTab('/profile');
    expect(useTabsStore.getState().tabs.map((t) => t.path)).toEqual(['/', '/profile', '/employees']);
    // 非固定页签可关闭
    useTabsStore.getState().removeTab('/employees');
    expect(useTabsStore.getState().tabs.map((t) => t.path)).toEqual(['/', '/profile']);
  });

  it('closeOthers 保留当前页签与全部固定页签', () => {
    useTabsStore.getState().addTab('/profile', '个人中心');
    useTabsStore.getState().addTab('/a', 'A');
    useTabsStore.getState().addTab('/b', 'B');
    useTabsStore.getState().closeOthers('/a');
    expect(useTabsStore.getState().tabs.map((t) => t.path)).toEqual(['/', '/profile', '/a']);
  });

  it('closeAll 只保留工作台默认页签', () => {
    useTabsStore.getState().addTab('/a', 'A');
    useTabsStore.getState().addTab('/b', 'B');
    useTabsStore.getState().closeAll();
    expect(useTabsStore.getState().tabs).toEqual([{ path: '/', label: '工作台' }]);
  });

  it('超过 MAX_TABS 时淘汰最旧的非固定页签，固定页签保留', () => {
    useTabsStore.getState().addTab('/profile', '个人中心');
    for (let i = 0; i < MAX_TABS + 5; i += 1) {
      useTabsStore.getState().addTab(`/p${i}`, `P${i}`);
    }
    const paths = useTabsStore.getState().tabs.map((t) => t.path);
    expect(paths).toHaveLength(MAX_TABS);
    expect(paths).toContain('/');
    expect(paths).toContain('/profile');
    // 最早的 5 个可关闭页签被淘汰，最新的仍在
    expect(paths).not.toContain('/p0');
    expect(paths).not.toContain('/p4');
    expect(paths).toContain(`/p${MAX_TABS + 4}`);
  });

  it('同路径标题变化时更新并移到末尾（最近访问顺序）', () => {
    useTabsStore.getState().addTab('/a', 'A');
    useTabsStore.getState().addTab('/b', 'B');
    useTabsStore.getState().addTab('/a', 'A(新)');
    expect(useTabsStore.getState().tabs.map((t) => t.path)).toEqual(['/', '/b', '/a']);
  });
});
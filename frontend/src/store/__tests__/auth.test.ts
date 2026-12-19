import { useAuthStore } from '@/store/auth';
import { authApi } from '@/services/auth';
import { clearDataCache } from '@/hooks/use-cached-data';
import { clearDictCache } from '@/hooks/use-dict';

jest.mock('@/services/auth', () => ({
  authApi: {
    me: jest.fn(),
    logout: jest.fn().mockResolvedValue({ code: 0 }),
  },
}));

jest.mock('@/hooks/use-cached-data', () => ({
  clearDataCache: jest.fn(),
}));

jest.mock('@/hooks/use-dict', () => ({
  clearDictCache: jest.fn(),
}));

describe('useAuthStore · 权限与会话（T26）', () => {
  beforeEach(() => {
    document.cookie.split(';').forEach((c) => {
      const name = c.split('=')[0].trim();
      if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    });
    useAuthStore.getState().clearUser();
    jest.clearAllMocks();
  });

  it('setUser 保存 permissions 并标记已登录', () => {
    useAuthStore.getState().setUser({
      id: 1,
      username: 'admin',
      name: '管理员',
      permissions: ['attendance:view', 'payroll:view'],
    });
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.permissions).toEqual(['attendance:view', 'payroll:view']);
  });

  it('checkAuth 调用 /auth/me 验证 HttpOnly cookie（成功时标记已登录）', async () => {
    (authApi.me as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        user: { id: 1, username: 'admin', name: '管理员', permissions: ['attendance:view'] },
      },
    });

    const result = await useAuthStore.getState().checkAuth();
    expect(result).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user?.username).toBe('admin');
    expect(authApi.me).toHaveBeenCalledTimes(1);
  });

  it('checkAuth 在 /auth/me 返回失败时标记未登录', async () => {
    (authApi.me as jest.Mock).mockResolvedValue({ code: 401, message: 'token 无效' });

    const result = await useAuthStore.getState().checkAuth();
    expect(result).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('checkAuth 在已登录时直接放行，不重复调用 /auth/me', async () => {
    useAuthStore.getState().setUser({
      id: 1, username: 'admin', name: '管理员', permissions: [],
    });

    const result = await useAuthStore.getState().checkAuth();
    expect(result).toBe(true);
    expect(authApi.me).not.toHaveBeenCalled();
  });

  it('logout 清除 access_token cookie 并登出', () => {
    document.cookie = 'access_token=abc123; path=/';
    useAuthStore.getState().setUser({ id: 1, username: 'a', name: 'A', permissions: [] });
    useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(document.cookie).not.toContain('access_token=abc123');
  });

  it('logout 清理共享数据缓存与词典缓存，避免换账号复用脏数据', () => {
    useAuthStore.getState().setUser({ id: 1, username: 'a', name: 'A', permissions: [] });
    useAuthStore.getState().logout();
    expect(clearDataCache).toHaveBeenCalled();
    expect(clearDictCache).toHaveBeenCalled();
  });

  /**
   * HttpOnly 的 refresh_token（「记住我」）前端删不掉，只有后端能清。
   * 不调接口的话退出登录后 30 天内刷新页面还会自动登录回来。
   */
  it('logout 必须通知后端吊销会话与续期 token', () => {
    useAuthStore.getState().setUser({ id: 1, username: 'a', name: 'A', permissions: [] });
    useAuthStore.getState().logout();
    expect(authApi.logout).toHaveBeenCalled();
  });

  it('logout 时后端调用失败也要立刻清空本地登录态', async () => {
    (authApi.logout as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
    useAuthStore.getState().setUser({ id: 1, username: 'a', name: 'A', permissions: [] });
    useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    await Promise.resolve();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('clearUser 同样清理共享数据缓存与词典缓存', () => {
    useAuthStore.getState().setUser({ id: 1, username: 'a', name: 'A', permissions: [] });
    (clearDataCache as jest.Mock).mockClear();
    (clearDictCache as jest.Mock).mockClear();
    useAuthStore.getState().clearUser();
    expect(clearDataCache).toHaveBeenCalled();
    expect(clearDictCache).toHaveBeenCalled();
  });
});

describe('useAuthStore · mock 用户持久化与损坏存储', () => {
  const mockUser = { id: 9, username: 'mock', name: '模拟用户', permissions: ['employee:view'] };

  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, isMockUser: false });
    jest.clearAllMocks();
  });

  it('setMockUser 写入 localStorage 并标记 isMockUser', () => {
    useAuthStore.getState().setMockUser(mockUser);
    expect(useAuthStore.getState().isMockUser).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    const stored = JSON.parse(localStorage.getItem('lx_mock_user') as string);
    expect(stored).toEqual({ user: mockUser, isMockUser: true });
  });

  it('hydrate 从 localStorage 恢复合法 mock 用户', () => {
    localStorage.setItem('lx_mock_user', JSON.stringify({ user: mockUser, isMockUser: true }));
    useAuthStore.getState().hydrate();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().isMockUser).toBe(true);
    expect(useAuthStore.getState().user).toEqual(mockUser);
  });

  it('损坏的 JSON / 结构非法（user 是字符串、缺 permissions）均忽略，不进入半登录态', () => {
    const badPayloads = [
      '{ not json',
      JSON.stringify({ user: 'oops', isMockUser: true }),
      JSON.stringify({ user: { id: 1, username: 'a', name: 'A' }, isMockUser: true }),
      JSON.stringify({ user: { id: '1', username: 'a', name: 'A', permissions: [] }, isMockUser: true }),
      JSON.stringify({ user: { id: 1, username: 'a', name: 'A', permissions: [1] }, isMockUser: true }),
      JSON.stringify({ user: mockUser, isMockUser: false }),
    ];
    for (const payload of badPayloads) {
      localStorage.setItem('lx_mock_user', payload);
      useAuthStore.setState({ user: null, isAuthenticated: false, isMockUser: false });
      useAuthStore.getState().hydrate();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
    }
  });

  it('checkAuth 命中合法 mock 用户时直接登录，不调用 /auth/me', async () => {
    localStorage.setItem('lx_mock_user', JSON.stringify({ user: mockUser, isMockUser: true }));
    const ok = await useAuthStore.getState().checkAuth();
    expect(ok).toBe(true);
    expect(authApi.me).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isMockUser).toBe(true);
  });

  it('setUser / logout 清除 mock 存储，避免真实登录后残留模拟身份', () => {
    useAuthStore.getState().setMockUser(mockUser);
    useAuthStore.getState().setUser({ id: 1, username: 'real', name: '真实', permissions: [] });
    expect(localStorage.getItem('lx_mock_user')).toBeNull();
    expect(useAuthStore.getState().isMockUser).toBe(false);

    useAuthStore.getState().setMockUser(mockUser);
    useAuthStore.getState().logout();
    expect(localStorage.getItem('lx_mock_user')).toBeNull();
    expect(useAuthStore.getState().isMockUser).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('refreshUser：未登录 / mock 用户不调用接口；真实用户返回失败时清空登录态；网络错误保持原状', async () => {
    await useAuthStore.getState().refreshUser();
    expect(authApi.me).not.toHaveBeenCalled();

    useAuthStore.getState().setMockUser(mockUser);
    await useAuthStore.getState().refreshUser();
    expect(authApi.me).not.toHaveBeenCalled();

    useAuthStore.getState().setUser({ id: 2, username: 'real', name: '真实', permissions: [] });
    (authApi.me as jest.Mock).mockResolvedValueOnce({ code: 0, data: { user: { ...mockUser, id: 2, permissions: ['new:perm'] } } });
    await useAuthStore.getState().refreshUser();
    expect(useAuthStore.getState().user?.permissions).toEqual(['new:perm']);

    (authApi.me as jest.Mock).mockResolvedValueOnce({ code: 5001, message: '用户不存在' });
    await useAuthStore.getState().refreshUser();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);

    useAuthStore.getState().setUser({ id: 2, username: 'real', name: '真实', permissions: [] });
    (authApi.me as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
    await useAuthStore.getState().refreshUser();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user?.username).toBe('real');
  });
});

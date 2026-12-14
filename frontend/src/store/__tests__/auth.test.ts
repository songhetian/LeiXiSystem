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

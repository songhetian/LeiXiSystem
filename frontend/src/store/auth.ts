import { create } from 'zustand';
import { authApi } from '@/services/auth';
import { clearDataCache } from '@/hooks/use-cached-data';
import { clearDictCache } from '@/hooks/use-dict';
import { clearCsrfToken, primeCsrfToken, clearSessionKicked } from '@/lib/request';

export interface User {
  id: number;
  username: string;
  name: string;
  /** 当前用户的权限点 code 集合（后端 login/me 返回） */
  permissions: string[];
  /** 首次登录（管理员开通/重置密码后）是否必须修改密码 */
  mustChangePassword?: boolean;
}

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isMockUser: boolean;
  setUser: (user: User) => void;
  setMockUser: (user: User) => void;
  clearUser: () => void;
  logout: () => void;
  checkAuth: () => Promise<boolean>;
  refreshUser: () => Promise<void>;
  hydrate: () => void;
}

const MOCK_USER_STORAGE_KEY = 'lx_mock_user';

function loadMockUserFromStorage(): { user: User; isMockUser: boolean } | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(MOCK_USER_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      // 校验结构而非只判真值：脏数据（user 是字符串/缺 permissions）不能把页面
      // 置为「已登录但 user 不可用」的半损坏状态
      const u = parsed?.user;
      if (
        parsed?.isMockUser === true &&
        u &&
        typeof u === 'object' &&
        typeof u.id === 'number' &&
        typeof u.username === 'string' &&
        typeof u.name === 'string' &&
        Array.isArray(u.permissions) &&
        u.permissions.every((p: unknown) => typeof p === 'string')
      ) {
        return { user: u as User, isMockUser: true };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function saveMockUserToStorage(user: User) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(MOCK_USER_STORAGE_KEY, JSON.stringify({ user, isMockUser: true }));
  } catch {
    // ignore
  }
}

function clearMockUserFromStorage() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(MOCK_USER_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isMockUser: false,

  hydrate: () => {
    const stored = loadMockUserFromStorage();
    if (stored) {
      set({ user: stored.user, isAuthenticated: true, isMockUser: true });
    }
  },

  setUser: (user) => {
    clearMockUserFromStorage();
    // 新会话开始，解除「被其他设备顶下线」的静默 401 标记
    clearSessionKicked();
    set({ user, isAuthenticated: true, isMockUser: false });
  },

  setMockUser: (user) => {
    saveMockUserToStorage(user);
    set({ user, isAuthenticated: true, isMockUser: true });
  },

  clearUser: () => {
    clearMockUserFromStorage();
    // 清理共享数据/词典缓存，避免换账号后复用上一账号的脏数据
    clearDataCache();
    clearDictCache();
    // CSRF token 是与会话绑定的，换账号后必须重新补取
    clearCsrfToken();
    set({ user: null, isAuthenticated: false, isMockUser: false });
  },

  logout: () => {
    // 必须先通知后端：access_token / refresh_token 都是 HttpOnly，前端删不掉。
    // 不调接口的话「记住我」的续期 token 会留在浏览器里，退出登录后 30 天内仍会自动登录回来。
    void authApi.logout().catch(() => {
      // 网络失败也要继续清本地状态：用户点的是「退出」，本地必须立刻表现为未登录
    });
    document.cookie = 'access_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
    clearMockUserFromStorage();
    // 清理共享数据/词典缓存，避免换账号后复用上一账号的脏数据
    clearDataCache();
    clearDictCache();
    clearCsrfToken();
    set({ user: null, isAuthenticated: false, isMockUser: false });
  },

  /**
   * 异步校验登录状态：调用 /auth/me（HttpOnly cookie 自动携带）。
   * 不再通过 document.cookie 读取 access_token（HttpOnly 不可被 JS 读取）。
   */
  checkAuth: async () => {
    if (get().isAuthenticated) return true;

    const stored = loadMockUserFromStorage();
    if (stored) {
      set({ user: stored.user, isAuthenticated: true, isMockUser: true });
      return true;
    }

    try {
      const res = await authApi.me();
      if (res.code === 0 && res.data?.user) {
        set({ user: res.data.user, isAuthenticated: true, isMockUser: false });
        // 刷新页面后内存里的 CSRF token 没了（登录时那颗已随内存消失），
        // 这里补取一次，避免首个写请求先吃一个 5013 再靠重放兜底。
        // 不 await：拿不到也不影响页面渲染，写请求会自己重放一次。
        void primeCsrfToken();
        return true;
      }
    } catch {
      // 网络错误等，忽略
    }
    set({ user: null, isAuthenticated: false });
    return false;
  },

  /** 强制刷新当前用户信息（用于页面从后台切回、权限变更后等场景） */
  refreshUser: async () => {
    if (!get().isAuthenticated) return;
    if (get().isMockUser) return;
    try {
      const res = await authApi.me();
      if (res.code === 0 && res.data?.user) {
        set({ user: res.data.user, isAuthenticated: true, isMockUser: false });
      } else {
        set({ user: null, isAuthenticated: false, isMockUser: false });
      }
    } catch {
      // 网络错误等，保持原状
    }
  },
}));

import { create } from 'zustand';
import { DEFAULT_ACCENT, resolveAccentId, type AccentId } from '@/lib/theme-accent';

/**
 * 主题色（accent）在客户端的运行时状态。
 *
 * 与 `store/theme.ts`（明暗模式）分开：两者正交，且主题色是**本机偏好**
 * （不同人共用一台电脑时不该互相改观感），所以只落 localStorage，不写库。
 * 系统设置里的 `themeColor` 是「全局默认值」，由设置页写入，作为未设置偏好时的初值。
 */
export const ACCENT_STORAGE_KEY = 'lx_accent';

/** 唯一的 DOM 写入点：把色板 id 挂到 <html data-accent>，实际色值由 globals.css 决定 */
export function applyAccent(id: AccentId) {
  if (typeof window === 'undefined') return;
  document.documentElement.setAttribute('data-accent', id);
}

export function saveAccentToStorage(id: AccentId) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, id);
  } catch {
    // 隐私模式 / 存储被禁用：本次会话仍然生效，只是不记住
  }
}

/** 读本机偏好；没有则返回默认色板（不读系统设置，避免本模块依赖网络层） */
export function loadAccentFromStorage(): AccentId {
  if (typeof window === 'undefined') return DEFAULT_ACCENT;
  try {
    return resolveAccentId(localStorage.getItem(ACCENT_STORAGE_KEY));
  } catch {
    return DEFAULT_ACCENT;
  }
}

interface AccentState {
  accent: AccentId;
  hydrated: boolean;
  setAccent: (id: unknown) => void;
  init: () => void;
  /** 全局默认色（来自系统设置）：本机没有偏好时才应用 */
  applyGlobalDefault: (id: unknown) => void;
}

export const useAccentStore = create<AccentState>((set, get) => ({
  accent: DEFAULT_ACCENT,
  hydrated: false,

  setAccent: (id) => {
    const next = resolveAccentId(id);
    saveAccentToStorage(next);
    applyAccent(next);
    set({ accent: next });
  },

  init: () => {
    if (get().hydrated) return;
    const accent = loadAccentFromStorage();
    applyAccent(accent);
    set({ accent, hydrated: true });
  },

  applyGlobalDefault: (id) => {
    // 本机已有偏好时不覆盖：个人选择优先于全局默认
    let hasLocal = false;
    try {
      hasLocal = !!localStorage.getItem(ACCENT_STORAGE_KEY);
    } catch {
      hasLocal = false;
    }
    if (hasLocal) return;
    const next = resolveAccentId(id);
    applyAccent(next);
    set({ accent: next });
  },
}));

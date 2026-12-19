'use client';

import { useAuthStore } from '@/store/auth';
import { useTabsStore } from '@/store/tabs';
import { useThemeStore } from '@/store/theme';
import { usePaletteStore } from '@/store/palette';
import { useAccentStore } from '@/store/accent';

/**
 * 应用状态领域 hooks：组件只依赖这些 hooks，不直接依赖 zustand store 实现。
 * 每个字段使用独立 selector 订阅，只在本组件关心的字段变化时重渲染，
 * 避免无选择器订阅整份 store 导致的无关重渲染。
 */

/** 登录态（用户、登录状态与相关动作） */
export function useAuth() {
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const setUser = useAuthStore((s) => s.setUser);
  const logout = useAuthStore((s) => s.logout);
  const refreshUser = useAuthStore((s) => s.refreshUser);
  const checkAuth = useAuthStore((s) => s.checkAuth);
  return { user, isAuthenticated, setUser, logout, refreshUser, checkAuth };
}

/** 页签状态与操作 */
export function useTabs() {
  const tabs = useTabsStore((s) => s.tabs);
  const addTab = useTabsStore((s) => s.addTab);
  const removeTab = useTabsStore((s) => s.removeTab);
  const closeOthers = useTabsStore((s) => s.closeOthers);
  const closeAll = useTabsStore((s) => s.closeAll);
  return { tabs, addTab, removeTab, closeOthers, closeAll };
}

/** 主题模式状态 */
export function useTheme() {
  const mode = useThemeStore((s) => s.mode);
  const resolved = useThemeStore((s) => s.resolved);
  const setMode = useThemeStore((s) => s.setMode);
  const init = useThemeStore((s) => s.init);
  return { mode, resolved, setMode, init };
}

/** 命令面板开关 */
export function usePalette() {
  const open = usePaletteStore((s) => s.open);
  const toggle = usePaletteStore((s) => s.toggle);
  const setOpen = usePaletteStore((s) => s.setOpen);
  return { open, toggle, setOpen };
}

/** 主题色状态 */
export function useAccent() {
  const accent = useAccentStore((s) => s.accent);
  const setAccent = useAccentStore((s) => s.setAccent);
  const init = useAccentStore((s) => s.init);
  return { accent, setAccent, init };
}

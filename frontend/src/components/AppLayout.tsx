'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, usePathname } from 'next/navigation';
import AppSider, { AppSiderMobile } from './AppSider';
import AppHeader from './AppHeader';
import MobileTabBar from './MobileTabBar';
import ProtectedRoute from './ProtectedRoute';
import ErrorBoundary from './ErrorBoundary';
import RouteProgress from './RouteProgress';
import PageTabs from './PageTabs';
import KeepAliveHost from './KeepAliveHost';
import { useAuth, useTabs } from '@/hooks/use-app-state';
import { useSocket } from '@/hooks/use-socket';
import { useResponsive } from '@/hooks/use-responsive';
import { menuPathFor } from '@/config/navigation';

// 命令面板依赖 framer-motion，仅在打开时才需要：动态加载避免进入全局首屏包
const CommandPalette = dynamic(() => import('./CommandPalette'), { ssr: false });

export interface AppLayoutProps {
  children: React.ReactNode;
  title?: string;
  activeMenu?: string;
  onMenuClick?: (key: string) => void;
}

export default function AppLayout({
  children,
  title,
  activeMenu = 'dashboard',
  onMenuClick,
}: AppLayoutProps) {
  const router = useRouter();
  const pathname = usePathname() || '/';
  const { tabs } = useTabs();
  const alivePaths = useMemo(() => tabs.map((t) => t.path), [tabs]);
  const { user, refreshUser } = useAuth();
  const permissions = useMemo(() => user?.permissions ?? [], [user?.permissions]);
  const { isMobile } = useResponsive();
  const [siderVisible, setSiderVisible] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  // 当前激活页签在 tabs 中的下标：用于把 main[role=tabpanel] 关联到对应 tab（WCAG SC 4.1.2）。
  // 与 PageTabs 的 `id={`page-tab-${index}`}` 对齐。
  const activeTabIndex = useMemo(
    () => tabs.findIndex((t) => t.path === pathname),
    [tabs, pathname],
  );

  useSocket();

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshUser();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [refreshUser]);

  const handleMenuClick = useCallback((key: string) => {
    const route = menuPathFor(key);
    if (route) {
      router.push(route);
    }
    onMenuClick?.(key);
  }, [router, onMenuClick]);

  const handleMenuToggle = useCallback(() => {
    if (isMobile) {
      setSiderVisible((prev) => !prev);
    } else {
      setCollapsed((prev) => !prev);
    }
  }, [isMobile]);

  const closeSider = useCallback(() => {
    setSiderVisible(false);
  }, []);

  // 切到桌面端时收起移动端抽屉状态：否则再切回窄屏抽屉会莫名处于打开状态
  useEffect(() => {
    if (!isMobile) setSiderVisible(false);
  }, [isMobile]);

  // 移动端抽屉：键盘用户无法点击遮罩关闭，补 Escape（WCAG SC 2.1.1 Keyboard）
  useEffect(() => {
    if (!isMobile || !siderVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSider();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isMobile, siderVisible, closeSider]);

  return (
    <ProtectedRoute>
      <RouteProgress />
      <CommandPalette />
      <div className="app-layout">
        {/* 跳过块：键盘用户 Tab 首站即可越过侧栏/页签直达主内容（WCAG SC 2.4.1, A） */}
        <a href="#app-tabpanel" className="lx-skip-link">
          跳转到主内容
        </a>
        {!isMobile && (
          <AppSider
            activeKey={activeMenu}
            onMenuClick={handleMenuClick}
            permissions={permissions}
            collapsed={collapsed}
          />
        )}
        {isMobile && (
          <>
            <AppSiderMobile
              activeKey={activeMenu}
              onMenuClick={handleMenuClick}
              permissions={permissions}
              visible={siderVisible}
              onClose={closeSider}
            />
            {siderVisible && (
              // 纯装饰性遮罩：关闭操作已由 Escape 键与侧栏内按钮提供键盘通路，故对辅助技术隐藏
              <div
                className="drawer-mask"
                aria-hidden="true"
                onClick={closeSider}
              />
            )}
          </>
        )}
        <div className={`app-main${isMobile ? ' app-main--mobile' : ''}`}>
          <AppHeader title={title} collapsed={!isMobile && collapsed} onMenuToggle={handleMenuToggle} />
          <PageTabs />
          <main
            className="app-content"
            id="app-tabpanel"
            role="tabpanel"
            tabIndex={-1}
            aria-labelledby={activeTabIndex >= 0 ? `page-tab-${activeTabIndex}` : undefined}
            aria-label="页面内容"
          >
            <ErrorBoundary>
              <KeepAliveHost activePath={pathname} alivePaths={alivePaths}>
                {children}
              </KeepAliveHost>
            </ErrorBoundary>
          </main>
          {isMobile && <MobileTabBar permissions={permissions} />}
        </div>
      </div>
    </ProtectedRoute>
  );
}

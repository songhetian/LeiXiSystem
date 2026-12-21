'use client';

import { Avatar, Dropdown, Menu, Popover } from '@arco-design/web-react';
import { IconMore, IconMenu, IconRight, IconSearch, IconMenuFold, IconMenuUnfold, IconSunFill, IconMoonFill, IconDesktop, IconPalette } from '@arco-design/web-react/icon';
import type { ThemeMode } from '@/store/theme';
import { useAccent, useAuth, usePalette, useTheme } from '@/hooks/use-app-state';
import { ACCENT_PRESETS } from '@/lib/theme-accent';
import { breadcrumbFor, parentReturnFor } from '@/config/navigation';
import { useRouter, usePathname } from 'next/navigation';
import { NotificationDropdown } from './NotificationDropdown';
import { useResponsive } from '@/hooks/use-responsive';
import { memo } from 'react';

export interface AppHeaderProps {
  title?: string;
  onMenuToggle?: () => void;
  /** 桌面端侧边栏折叠状态 */
  collapsed?: boolean;
}

function AppHeader({ title = '首页', onMenuToggle, collapsed = false }: AppHeaderProps) {
  const { isMobile } = useResponsive();
  const { user, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname() || '/';
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const { toggle: togglePalette } = usePalette();
  const { accent, setAccent } = useAccent();

  // 面包屑由 config/navigation 派生（含动态详情页父级链），未知路由取 URL 末段
  const breadcrumbs = breadcrumbFor(pathname);

  const handleLogout = () => {
    logout();
    router.replace('/login');
  };

  const handleProfile = () => {
    router.push('/profile');
  };

  const handleDevices = () => {
    router.push('/profile/devices');
  };

  const dropList = (
    <Menu key="0">
      <Menu.Item key="profile" onClick={handleProfile}>
        个人资料
      </Menu.Item>
      <Menu.Item key="devices" onClick={handleDevices}>
        登录设备
      </Menu.Item>
      <Menu.Item key="logout" onClick={handleLogout}>
        退出登录
      </Menu.Item>
    </Menu>
  );

  const themeMenu = (
    <Menu
      selectedKeys={[themeMode]}
      onClickMenuItem={(key) => setThemeMode(key as ThemeMode)}
    >
      <Menu.Item key="system">
        <IconDesktop style={{ marginRight: 8 }} />
        跟随系统
      </Menu.Item>
      <Menu.Item key="light">
        <IconSunFill style={{ marginRight: 8 }} />
        浅色模式
      </Menu.Item>
      <Menu.Item key="dark">
        <IconMoonFill style={{ marginRight: 8 }} />
        深色模式
      </Menu.Item>
    </Menu>
  );

  const userName = user?.name || user?.username || '用户';
  const userInitial = userName.charAt(0).toUpperCase();

  /**
   * 主题色面板：色块 + 名称的 2 列小卡。
   *
   * 只切 `<html data-accent>`，色值全在 globals.css 里（`[data-accent="..."]`），
   * 所以这里不需要任何取色/算色逻辑；选中的是「本机偏好」，落 localStorage，
   * 不改系统设置里的全局默认值（避免一个人换色把全公司界面都换了）。
   */
  const accentPanel = (
    <div className="header-accent-panel">
      <div className="header-accent-panel-title">主题色</div>
      <div className="header-accent-grid">
        {ACCENT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`header-accent-item${accent === preset.id ? ' active' : ''}`}
            aria-pressed={accent === preset.id}
            onClick={() => setAccent(preset.id)}
          >
            <i className="header-accent-dot" style={{ background: preset.light }} />
            <span>{preset.name}</span>
          </button>
        ))}
      </div>
      <p className="header-accent-tip">仅对当前设备生效</p>
    </div>
  );

  return (
    <>
      <header className="app-header">
        <div className="header-left">
          {!isMobile && (
            <button
              type="button"
              className="menu-toggle-btn"
              onClick={onMenuToggle}
              aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
            >
              {collapsed
                ? <IconMenuUnfold className="header-icon" />
                : <IconMenuFold className="header-icon" />}
            </button>
          )}
          {isMobile && (
            <button
              type="button"
              className="menu-toggle-btn"
              onClick={onMenuToggle}
              aria-label="菜单"
            >
              <IconMenu className="header-icon" />
            </button>
          )}
          <nav className="breadcrumb">
            {breadcrumbs.map((item, index) => {
              const isLast = index === breadcrumbs.length - 1;
              const returnPath = parentReturnFor(item);
              const clickable = !isLast && !!returnPath;
              return (
                <span key={index} className="breadcrumb-item">
                    {index > 0 && <IconRight className="breadcrumb-sep" />}
                    {clickable ? (
                      <button
                        type="button"
                        className="breadcrumb-link"
                        onClick={() => router.push(returnPath)}
                        title="返回上一级"
                      >
                        {item}
                      </button>
                    ) : (
                      <span
                        className={isLast ? 'breadcrumb-current' : ''}
                      >
                        {item}
                      </span>
                    )}
                  </span>
              );
            })}
          </nav>
        </div>

        <div className="header-right">
          {/* 智能搜索入口（Ctrl+K 命令面板）：直接改 zustand 开关，
              不再伪造 KeyboardEvent 去触发另一个组件的全局监听 */}
          {!isMobile && (
            <button
              type="button"
              className="header-search-trigger"
              onClick={togglePalette}
              aria-label="搜索"
              title="搜索 (Ctrl K)"
            >
              <IconSearch className="header-search-icon" />
              <span className="header-search-text">搜索</span>
              <kbd className="header-search-kbd">Ctrl K</kbd>
            </button>
          )}

          <Dropdown droplist={themeMenu} position="br">
            <button type="button" className="header-search-trigger" aria-label="切换主题">
              {themeMode === 'dark'
                ? <IconMoonFill className="header-search-icon" />
                : themeMode === 'system'
                  ? <IconDesktop className="header-search-icon" />
                  : <IconSunFill className="header-search-icon" />}
            </button>
          </Dropdown>

          <Popover
            content={accentPanel}
            position="br"
            trigger="click"
            className="header-accent-popover"
          >
            <button type="button" className="header-search-trigger" aria-label="主题色">
              <IconPalette className="header-search-icon" />
            </button>
          </Popover>

          <NotificationDropdown />

          <div className="header-divider" />

          <Dropdown droplist={dropList} position="br">
            <button
              type="button"
              className="user-info"
              aria-haspopup="menu"
              aria-label={`账号菜单：${userName}`}
            >
              <Avatar size={30} className="header-user-avatar">
                {userInitial}
              </Avatar>
              {!isMobile && (
                <span className="user-name">{userName}</span>
              )}
              {!isMobile && <IconMore className="header-more-icon" />}
            </button>
          </Dropdown>
        </div>
      </header>
    </>
  );
}

const MemoizedAppHeader = memo(AppHeader);
export default MemoizedAppHeader;
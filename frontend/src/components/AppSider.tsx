'use client';

import { useState, useMemo, useCallback, useEffect, memo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Avatar, Tooltip } from '@arco-design/web-react';
import { IconDown, IconPoweroff, IconSearch, IconStar, IconStarFill } from '@arco-design/web-react/icon';
import { useAuth, usePalette } from '@/hooks/use-app-state';
import { useSystemInfo } from '@/hooks/use-system-info';
import { useApprovalTodoCount } from '@/hooks/use-menu-badges';
import {
  NAV_DOMAINS,
  SIDER_DOMAINS_STORAGE_KEY,
  SIDER_FAVORITES_STORAGE_KEY,
  domainKeyOf,
  entryVisible,
  toneOfGroup,
  type NavDomain,
  type NavLink,
} from '@/config/navigation';

/**
 * 侧栏（两层：业务域小标题 + 页面）。
 *
 * 合并页面之后每个域只剩 2-7 个入口，因此：
 * - 域内不再有「小字分组标题」这一层，页面直接平铺；
 * - **默认全部展开**，域仍可整块收起（记住本机偏好，只存「收起了哪些域」）；
 *   当前页面所在域永远强制展开，从命令面板/通知跳过来时高亮项不会被藏住；
 * - 工作台是单项域，域头即直达链接；
 * - 桌面折叠态（图标窄栏）语义不变：点域图标 = 进该域第一个页面。
 *
 * 视觉上刻意减噪：不做彩色图标块、不画树形引导线、不给每个页面加圆点——
 * 那些是三层结构时代用来补偿层级的手段，两层扁平列表不需要。
 */

/** 桌面侧栏：可折叠为图标窄栏 */
export interface AppSiderProps {
  activeKey?: string;
  onMenuClick?: (key: string) => void;
  permissions?: string[];
  /** 桌面端折叠为图标窄栏 */
  collapsed?: boolean;
}

/** 移动端抽屉侧栏：由 visible 控制显隐，点击导航项后回调 onClose 收起 */
export interface AppSiderMobileProps {
  activeKey?: string;
  onMenuClick?: (key: string) => void;
  permissions?: string[];
  visible?: boolean;
  onClose?: () => void;
}

interface SiderContentProps {
  activeKey: string;
  onMenuClick?: (key: string) => void;
  permissions?: string[];
  collapsed: boolean;
  /** 点击导航项后的回调（移动端用于关闭抽屉） */
  onNavigate?: () => void;
}

/** 权限过滤：页面按 permission / tabs 裁剪，空域整块不渲染 */
function visibleItems(domain: NavDomain, permissions?: string[]): NavLink[] {
  return domain.items.filter((item) => entryVisible(item, permissions));
}

function readClosedDomains(): string[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SIDER_DOMAINS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : null;
  } catch {
    return null;
  }
}

function readFavorites(): string[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SIDER_FAVORITES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : null;
  } catch {
    return null;
  }
}

function SiderContent({
  activeKey,
  onMenuClick,
  permissions,
  collapsed,
  onNavigate,
}: SiderContentProps) {
  const { user, logout } = useAuth();
  const { info: systemInfo } = useSystemInfo();
  const router = useRouter();
  const todoCount = useApprovalTodoCount();
  const { toggle: togglePalette } = usePalette();

  const domains = useMemo(
    () =>
      NAV_DOMAINS.map((domain) => ({ domain, items: visibleItems(domain, permissions) })).filter(
        (entry) => entry.items.length > 0,
      ),
    [permissions],
  );

  const activeDomain = domainKeyOf(activeKey);

  // 进入某个域时自动展开它；但用户手动收起当前域后保持收起（不再强制展开）
  useEffect(() => {
    if (!activeDomain) return;
    setClosedDomains((prev) => {
      if (!prev.includes(activeDomain)) return prev;
      const next = prev.filter((k) => k !== activeDomain);
      try {
        localStorage.setItem(SIDER_DOMAINS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 隐私模式：本次会话仍生效
      }
      return next;
    });
  }, [activeDomain]);

  // 默认只展开当前页面所在域，其余业务域收起（减少一屏入口数量）；
  // 用户手动展开过的域会被记住，刷新后保持。
  const [closedDomains, setClosedDomains] = useState<string[]>(() => {
    const stored = readClosedDomains();
    if (stored) return stored;
    return NAV_DOMAINS.filter((d) => d.key !== 'common' && d.key !== activeDomain).map((d) => d.key);
  });

  // 常用/收藏：把个人高频页面置顶到侧栏顶部，存本机偏好
  const [favorites, setFavorites] = useState<string[]>(() => readFavorites() ?? []);

  const toggleFavorite = useCallback((key: string) => {
    setFavorites((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        localStorage.setItem(SIDER_FAVORITES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 隐私模式：本次会话仍生效
      }
      return next;
    });
  }, []);

  const visibleLinks = useMemo(
    () => domains.flatMap(({ items }) => items),
    [domains],
  );
  const favoriteLinks = useMemo(
    () => favorites
      .map((key) => visibleLinks.find((item) => item.key === key))
      .filter((item): item is NavLink => !!item),
    [favorites, visibleLinks],
  );

  const toggleDomain = useCallback(
    (key: string) => {
      setClosedDomains((prev) => {
        const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
        try {
          localStorage.setItem(SIDER_DOMAINS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // 隐私模式：本次会话仍生效，只是不记住
        }
        return next;
      });
    },
    [],
  );

  const go = (path: string, key: string) => {
    router.push(path);
    onMenuClick?.(key);
    onNavigate?.();
  };

  const handleLogout = () => {
    logout();
    router.replace('/login');
  };

  const displayName = user?.name || user?.username || '用户';
  const initials = displayName.charAt(0).toUpperCase();

  const renderPageItem = (item: NavLink) => {
    const isActive = item.key === activeKey;
    const badge = item.key === 'approval-mine' && todoCount > 0 ? todoCount : null;
    const isFavorite = favorites.includes(item.key);
    return (
      <div key={item.key} className="side-item-row">
        <Link
          href={item.path}
          className={`side-item ${isActive ? 'active' : ''}`}
          aria-current={isActive ? 'page' : undefined}
          aria-label={badge ? `${item.label}（${badge} 条待办）` : item.label}
          onClick={() => {
            onMenuClick?.(item.key);
            onNavigate?.();
          }}
        >
          <span className="si-label">{item.label}</span>
          {badge !== null && <span className="side-badge">{badge > 99 ? '99+' : badge}</span>}
        </Link>
        {!collapsed && (
          <button
            type="button"
            className={`side-pin-btn ${isFavorite ? 'pinned' : ''}`}
            aria-label={isFavorite ? `取消置顶 ${item.label}` : `置顶 ${item.label}`}
            title={isFavorite ? '取消置顶' : '置顶到常用'}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggleFavorite(item.key);
            }}
          >
            {isFavorite ? <IconStarFill /> : <IconStar />}
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      {/* Logo 区域 */}
      <div className="side-logo">
        {systemInfo.logoUrl ? (
          <img src={systemInfo.logoUrl} alt="系统 Logo" className="side-logo-icon side-logo-img" />
        ) : (
          <div className="side-logo-icon">{(systemInfo.name || '雷').charAt(0)}</div>
        )}
        <div className="side-logo-text">
          <div className="side-logo-title">{systemInfo.name}</div>
        </div>
        {!collapsed && (
          <button
            type="button"
            className="side-logo-search-btn"
            onClick={togglePalette}
            aria-label="搜索菜单"
            title="搜索菜单 (Ctrl K)"
          >
            <IconSearch />
          </button>
        )}
      </div>

      <nav className="side-menu" aria-label="主导航">
        {favoriteLinks.length > 0 && (
          <div className="side-domain side-favorites">
            <div className="side-domain-head side-favorites-title">
              <IconStarFill className="sd-icon" />
              <span className="sd-label">常用</span>
            </div>
            <div className="side-domain-body">
              {favoriteLinks.map((item) => renderPageItem(item))}
            </div>
          </div>
        )}
        {domains.map(({ domain, items }) => {
          const single = items.length === 1 && domain.key === 'common' ? items[0] : null;
          const tone = toneOfGroup(domain.label);

          if (single) {
            const isActive = single.key === activeKey;
            const link = (
              <Link
                href={single.path}
                className={`side-domain-head is-link ${isActive ? 'active' : ''}`}
                onClick={() => {
                  onMenuClick?.(single.key);
                  onNavigate?.();
                }}
                aria-current={isActive ? 'page' : undefined}
                aria-label={domain.label}
                title={collapsed ? domain.label : undefined}
                style={{ '--domain-tone': tone.fg } as React.CSSProperties}
              >
                <span className="sd-icon">{domain.icon}</span>
                {!collapsed && <span className="sd-label">{domain.label}</span>}
              </Link>
            );
            return (
              <div key={domain.key} className="side-domain">
                {/* 单项域用 Link：侧栏是导航，必须支持 Cmd/Ctrl+点击新标签、中键打开 */}
                {collapsed ? (
                  <Tooltip content={domain.label} position="right" mini>
                    {link}
                  </Tooltip>
                ) : link}
              </div>
            );
          }

          // 折叠态只剩图标：点击 = 进这个域的第一个页面；展开态点击 = 开合。
          // 当前页面所在域永远展开：从命令面板/通知跳过来时，高亮项不能被收起藏住。
          const open = !closedDomains.includes(domain.key);

          const head = (
            <button
              type="button"
              className={`side-domain-head ${open && !collapsed ? 'open' : ''} ${domain.key === activeDomain ? 'in-active-domain' : ''}`}
              onClick={() =>
                collapsed
                  ? go(items[0].path, items[0].key)
                  : toggleDomain(domain.key)
              }
              aria-expanded={collapsed ? undefined : open}
              aria-label={domain.label}
              title={collapsed ? `${domain.label} · ${items[0].label}` : undefined}
              style={{ '--domain-tone': tone.fg } as React.CSSProperties}
            >
              <span className="sd-icon">{domain.icon}</span>
              {!collapsed && (
                <>
                  <span className="sd-label">{domain.label}</span>
                  <span className={`sd-arrow ${open ? 'open' : ''}`}>
                    <IconDown />
                  </span>
                </>
              )}
            </button>
          );

          return (
            <div key={domain.key} className="side-domain">
              {collapsed ? (
                <Tooltip content={`${domain.label} · ${items[0].label}`} position="right" mini>
                  {head}
                </Tooltip>
              ) : head}

              {!collapsed && open && (
                <div className="side-domain-body">
                  {items.map((item) => renderPageItem(item))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* 底部用户区域 */}
      <div className="side-footer">
        <Avatar size={32} className="header-user-avatar">
          {initials}
        </Avatar>
        <div className="side-user-info">
          <div className="side-user-name">{displayName}</div>
        </div>
        <button type="button" aria-label="退出登录" className="side-logout-btn" onClick={handleLogout}>
          <IconPoweroff />
        </button>
      </div>
    </>
  );
}

/** 桌面端侧栏 */
function AppSider({
  activeKey = 'dashboard',
  onMenuClick,
  permissions,
  collapsed = false,
}: AppSiderProps) {
  return (
    <aside className={`app-sider ${collapsed ? 'collapsed' : ''}`}>
      <SiderContent
        activeKey={activeKey}
        onMenuClick={onMenuClick}
        permissions={permissions}
        collapsed={collapsed}
      />
    </aside>
  );
}

/** 移动端抽屉侧栏 */
export function AppSiderMobile({
  activeKey = 'dashboard',
  onMenuClick,
  permissions,
  visible = false,
  onClose,
}: AppSiderMobileProps) {
  return (
    <aside className={`app-sider lx-sider-drawer ${visible ? 'visible' : ''}`}>
      <SiderContent
        activeKey={activeKey}
        onMenuClick={onMenuClick}
        permissions={permissions}
        collapsed={false}
        onNavigate={onClose}
      />
    </aside>
  );
}

const MemoizedAppSider = memo(AppSider);
export default MemoizedAppSider;

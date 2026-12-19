'use client';

import { useState, useMemo, useCallback, memo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Avatar } from '@arco-design/web-react';
import { IconDown, IconPoweroff, IconSearch } from '@arco-design/web-react/icon';
import { useAuth, usePalette } from '@/hooks/use-app-state';
import { useSystemInfo } from '@/hooks/use-system-info';
import { useApprovalTodoCount } from '@/hooks/use-menu-badges';
import {
  NAV_DOMAINS,
  SIDER_DOMAINS_STORAGE_KEY,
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

function readClosedDomains(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SIDER_DOMAINS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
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

  // 默认全展开：只记录用户主动收起的域
  const [closedDomains, setClosedDomains] = useState<string[]>(readClosedDomains);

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
      </div>

      {/* 菜单搜索：与顶栏 Ctrl K 打开同一个命令面板 */}
      {!collapsed && (
        <button type="button" className="side-search" onClick={togglePalette} aria-label="搜索菜单">
          <IconSearch className="side-search-icon" />
          <span className="side-search-text">搜索菜单</span>
          <kbd className="side-search-kbd">Ctrl K</kbd>
        </button>
      )}

      <nav className="side-menu" aria-label="主导航">
        {domains.map(({ domain, items }) => {
          const single = items.length === 1 && domain.key === 'common' ? items[0] : null;
          const tone = toneOfGroup(domain.label);

          if (single) {
            const isActive = single.key === activeKey;
            return (
              <div key={domain.key} className="side-domain">
                {/* 单项域用 Link：侧栏是导航，必须支持 Cmd/Ctrl+点击新标签、中键打开 */}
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
              </div>
            );
          }

          // 折叠态只剩图标：点击 = 进这个域的第一个页面；展开态点击 = 开合。
          // 当前页面所在域永远展开：从命令面板/通知跳过来时，高亮项不能被收起藏住。
          const open = domain.key === activeDomain || !closedDomains.includes(domain.key);

          return (
            <div key={domain.key} className="side-domain">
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
                title={collapsed ? domain.label : undefined}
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

              {!collapsed && open && (
                <div className="side-domain-body">
                  {items.map((item) => {
                    const isActive = item.key === activeKey;
                    // 待办审批角标：待办数 > 0 时展示（无权限时 hook 恒为 0）
                    const badge = item.key === 'approval-mine' && todoCount > 0 ? todoCount : null;
                    return (
                      <Link
                        key={item.key}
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
                    );
                  })}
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

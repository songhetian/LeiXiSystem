'use client';

import { useState, useMemo, useEffect, useCallback, memo } from 'react';
import { useRouter } from 'next/navigation';
import { Avatar } from '@arco-design/web-react';
import { IconDown, IconPoweroff, IconSearch } from '@arco-design/web-react/icon';
import { useAuthStore } from '@/store/auth';
import { usePaletteStore } from '@/store/palette';
import { useSystemInfo } from '@/hooks/use-system-info';
import { useApprovalTodoCount } from '@/hooks/use-menu-badges';
import {
  NAV_DOMAINS,
  SIDER_DOMAINS_STORAGE_KEY,
  domainKeyOf,
  toneOfGroup,
  type NavDomain,
  type NavSection,
} from '@/config/navigation';

/**
 * 侧栏（一级业务域可折叠 + 二级分组 + 页面平铺）。
 *
 * 与旧实现的区别：
 * - 一级（工作台/审批/人事/考勤/报销/系统）是**可折叠的域**，不再是不可点击的标题；
 *   工作台是单项域，域头直达不折叠；折叠态只显示域图标，点一下跳到该域第一个页面。
 * - 域内不再有「既是分组又是入口」的枝干：分组只是小字标题，只有页面能点击。
 * - 默认全部收起，当前页面所在域自动展开；用户手动开合后记住（localStorage，
 *   本机偏好）。
 * - 当前页面所在域**永远强制展开**：从命令面板/通知跳转过来时，高亮项不能被折叠藏住。
 */

export interface AppSiderProps {
  activeKey?: string;
  onMenuClick?: (key: string) => void;
  permissions?: string[];
  isMobile?: boolean;
  visible?: boolean;
  onClose?: () => void;
  /** 桌面端折叠为图标窄栏 */
  collapsed?: boolean;
}

/** 权限过滤：叶子按 permission 裁剪，空分组/空域整块不渲染 */
function visibleSections(domain: NavDomain, permissions?: string[]): NavSection[] {
  const result: NavSection[] = [];
  for (const section of domain.sections) {
    const items = section.items.filter((item) => !item.permission || !permissions || permissions.includes(item.permission));
    if (items.length > 0) result.push({ title: section.title, items });
  }
  return result;
}

function readStoredDomains(): string[] | null {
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

function AppSider({
  activeKey = 'dashboard',
  onMenuClick,
  permissions,
  isMobile = false,
  visible = false,
  onClose,
  collapsed = false,
}: AppSiderProps) {
  const { user, logout } = useAuthStore();
  const { info: systemInfo } = useSystemInfo();
  const router = useRouter();
  const todoCount = useApprovalTodoCount();
  const togglePalette = usePaletteStore((s) => s.toggle);

  const domains = useMemo(
    () =>
      NAV_DOMAINS.map((domain) => ({ domain, sections: visibleSections(domain, permissions) })).filter(
        (entry) => entry.sections.length > 0,
      ),
    [permissions],
  );

  const activeDomain = domainKeyOf(activeKey);

  // 默认全收起；用户开合过就以本机记录为准（active 所在域仍强制补上）。
  // 工作台是单项域（域头直达），不受开合状态影响。
  const [openDomains, setOpenDomains] = useState<string[]>(() => {
    const stored = readStoredDomains();
    const base = stored ?? [];
    const withActive = activeDomain && !base.includes(activeDomain) ? [...base, activeDomain] : base;
    return withActive;
  });

  useEffect(() => {
    if (!activeDomain) return;
    setOpenDomains((prev) => (prev.includes(activeDomain) ? prev : [...prev, activeDomain]));
  }, [activeDomain]);

  const persist = useCallback((next: string[]) => {
    setOpenDomains(next);
    try {
      localStorage.setItem(SIDER_DOMAINS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式：本次会话仍生效，只是不记住
    }
  }, []);

  const toggleDomain = (key: string) => {
    persist(openDomains.includes(key) ? openDomains.filter((k) => k !== key) : [...openDomains, key]);
  };

  const go = (path: string, key: string) => {
    router.push(path);
    onMenuClick?.(key);
    if (isMobile) onClose?.();
  };

  const handleLogout = () => {
    logout();
    router.replace('/login');
  };

  const displayName = user?.name || user?.username || '用户';
  const initials = displayName.charAt(0).toUpperCase();
  const isAdmin = user?.permissions?.some((p: string) => p.startsWith('system:')) ?? false;

  return (
    <aside
      className={`app-sider ${isMobile ? 'lx-sider-drawer' : ''} ${isMobile && visible ? 'visible' : ''} ${collapsed && !isMobile ? 'collapsed' : ''}`}
    >
      {/* Logo 区域 */}
      <div className="side-logo">
        {systemInfo.logoUrl ? (
          <img src={systemInfo.logoUrl} alt="系统 Logo" className="side-logo-icon side-logo-img" />
        ) : (
          <div className="side-logo-icon">{(systemInfo.name || '雷').charAt(0)}</div>
        )}
        <div className="side-logo-text">
          <div className="side-logo-title">{systemInfo.name}</div>
          <div className="side-logo-sub">人事工作台</div>
        </div>
      </div>

      {/* 菜单搜索：入口有 40+ 个，靠肉眼逐组找比直接搜慢得多；
          与顶栏 Ctrl K 打开同一个命令面板（不伪造键盘事件，直接改 store 开关） */}
      {!collapsed && (
        <button type="button" className="side-search" onClick={togglePalette} aria-label="搜索菜单">
          <IconSearch className="side-search-icon" />
          <span className="side-search-text">搜索菜单</span>
          <kbd className="side-search-kbd">Ctrl K</kbd>
        </button>
      )}

      <div className="side-menu">
        {domains.map(({ domain, sections }) => {
          const open = openDomains.includes(domain.key);
          const firstPath = sections[0]?.items[0]?.path;
          // 单项域（无分组标题且只有一个页面）：域头即直达链接，不折叠。
          // 「工作台」这类唯一首页不需要展开/收起两层交互。
          const singleItem =
            sections.length === 1 && sections[0].items.length === 1 && !sections[0].title
              ? sections[0].items[0]
              : null;
          const tone = toneOfGroup(domain.label);

          if (singleItem) {
            const isActive = singleItem.key === activeKey;
            return (
              <div key={domain.key} className="side-domain">
                <button
                  type="button"
                  className={`side-domain-head is-link ${isActive ? 'active' : ''}`}
                  onClick={() => go(singleItem.path, singleItem.key)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={domain.label}
                  style={{ '--domain-tone': tone.fg, '--domain-tone-bg': tone.bg } as React.CSSProperties}
                >
                  <span className="sd-icon">{domain.icon}</span>
                  {!collapsed && <span className="sd-label">{domain.label}</span>}
                </button>
              </div>
            );
          }

          return (
            <div key={domain.key} className="side-domain">
              <button
                type="button"
                className={`side-domain-head ${open ? 'open' : ''} ${domain.key === activeDomain ? 'in-active-domain' : ''}`}
                // 折叠态只剩图标：点击等于"进这个域"，直接去第一个页面
                onClick={() => (collapsed ? firstPath && go(firstPath, sections[0].items[0].key) : toggleDomain(domain.key))}
                aria-expanded={collapsed ? undefined : open}
                aria-label={domain.label}
                title={collapsed ? domain.label : undefined}
                style={{ '--domain-tone': tone.fg, '--domain-tone-bg': tone.bg } as React.CSSProperties}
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
                  {sections.map((section, index) => (
                    <div className="side-section" key={section.title ?? `${domain.key}-${index}`}>
                      {section.title && <div className="side-section-title">{section.title}</div>}
                      {section.items.map((item) => {
                        const isActive = item.key === activeKey;
                        // 待办审批角标：待办数 > 0 时展示（无权限时 hook 恒为 0）
                        const badge = item.key === 'approval-todo' && todoCount > 0 ? todoCount : null;
                        return (
                          <button
                            type="button"
                            key={item.key}
                            className={`side-item ${isActive ? 'active' : ''}`}
                            aria-current={isActive ? 'page' : undefined}
                            aria-label={badge ? `${item.label}（${badge} 条待办）` : item.label}
                            onClick={() => go(item.path, item.key)}
                          >
                            <span className="si-label">{item.label}</span>
                            {badge !== null && <span className="side-badge">{badge > 99 ? '99+' : badge}</span>}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 底部用户区域 */}
      <div className="side-footer">
        <Avatar size={32} className="header-user-avatar">
          {initials}
        </Avatar>
        <div className="side-user-info">
          <div className="side-user-name">{displayName}</div>
          <span className="side-user-role">{isAdmin ? '管理员' : '员工'}</span>
        </div>
        <button type="button" aria-label="退出登录" className="side-logout-btn" onClick={handleLogout}>
          <IconPoweroff />
        </button>
      </div>
    </aside>
  );
}

const MemoizedAppSider = memo(AppSider);
export default MemoizedAppSider;

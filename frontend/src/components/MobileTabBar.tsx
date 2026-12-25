'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  IconCalendar,
  IconCheckCircle,
  IconClockCircle,
  IconHome,
  IconUser,
} from '@arco-design/web-react/icon';

export interface MobileTabBarProps {
  permissions?: string[];
}

interface TabItem {
  key: string;
  label: string;
  href: string;
  icon: React.ReactNode;
  /** 需要全部满足的权限 */
  permission?: string;
  /** 需要任一满足的权限 */
  permissionAny?: string[];
  active: (pathname: string, tab: string | null) => boolean;
}

const TABS: TabItem[] = [
  {
    key: 'dashboard',
    label: '工作台',
    href: '/',
    icon: <IconHome />,
    active: (pathname) => pathname === '/',
  },
  {
    key: 'punch',
    label: '打卡',
    href: '/attendance/mine?tab=punch',
    icon: <IconClockCircle />,
    permission: 'attendance:view',
    active: (pathname, tab) =>
      pathname === '/attendance/punch' ||
      (pathname === '/attendance/mine' && tab === 'punch'),
  },
  {
    key: 'attendance',
    label: '考勤',
    href: '/attendance/mine',
    icon: <IconCalendar />,
    permission: 'attendance:view',
    active: (pathname, tab) =>
      pathname.startsWith('/attendance') &&
      pathname !== '/attendance/punch' &&
      !(pathname === '/attendance/mine' && tab === 'punch'),
  },
  {
    key: 'approval',
    label: '审批',
    href: '/approval/mine',
    icon: <IconCheckCircle />,
    permissionAny: ['approval:todo:view', 'approval:submitted:view'],
    active: (pathname) => pathname.startsWith('/approval'),
  },
  {
    key: 'profile',
    label: '我的',
    href: '/profile',
    icon: <IconUser />,
    active: (pathname) => pathname.startsWith('/profile'),
  },
];

/**
 * 移动端底部快捷导航：只保留员工最高频的 5 个入口，
 * 解决手机上每次都要打开抽屉找菜单的问题；桌面端由 AppLayout 条件渲染隐藏。
 */
export default function MobileTabBar({ permissions = [] }: MobileTabBarProps) {
  const pathname = usePathname() || '/';
  const searchParams = useSearchParams();
  const tab = searchParams?.get('tab') ?? null;

  const visible = TABS.filter((item) => {
    if (item.permission && !permissions.includes(item.permission)) return false;
    if (
      item.permissionAny &&
      !item.permissionAny.some((code) => permissions.includes(code))
    ) {
      return false;
    }
    return true;
  });

  return (
    <nav className="mobile-tabbar" aria-label="移动端快捷导航">
      {visible.map((item) => {
        const isActive = item.active(pathname, tab);
        return (
          <Link
            key={item.key}
            href={item.href}
            className={`mobile-tabbar-item${isActive ? ' is-active' : ''}`}
            aria-current={isActive ? 'page' : undefined}
          >
            <span className="mobile-tabbar-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="mobile-tabbar-label">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

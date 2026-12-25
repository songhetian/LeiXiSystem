'use client';

import { useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { Button } from '@arco-design/web-react';
import { useAuth } from '@/hooks/use-app-state';
import { useSystemInfo } from '@/hooks/use-system-info';
import LoaderDots from '@/components/LoaderDots';

/**
 * 路由前缀到所需权限码的映射。
 * 数组表示「任一满足即可」——合并入口（如「考勤规则」）内有多个 Tab，
 * 各自权限点不同，只要用户拥有其中一个就算有权进这个入口；
 * 具体哪个 Tab 可见由 MergedTabs 按权限再裁一次。
 */
const ROUTE_PERMISSIONS: Record<string, string | string[]> = {
  // 一级模块：只需「查看」权限
  '/employees': 'employee:view',
  '/attendance': 'attendance:view',
  '/approval': 'approval:todo:view',
  '/payroll': 'payroll:view',
  '/expense': 'reimbursement:view',
  '/knowledge': 'knowledge:view',
  '/reports': 'reports:view',
  '/system': 'system:user:view',
  '/settings': 'system:setting:view',
  // 合并入口：任一 Tab 权限即可进入
  '/employees/movements': ['employee:view', 'transfer:view'],
  '/attendance/rules': [
    'attendance:deduction:view',
    'attendance:exception:view',
    'vacation:manage',
    'attendance:manage',
  ],
  '/attendance/punch-settings': ['employee:view', 'attendance:view', 'attendance:manage'],
  '/attendance/scheduling': ['attendance:view', 'attendance:manage'],
  '/approval/mine': ['approval:todo:view', 'approval:submitted:view'],
  '/approval/config': ['approval:workflow:manage', 'approval:manage'],
  '/system/organization': ['department:manage', 'position:manage'],
  '/system/access': ['system:user:manage', 'system:role:manage', 'system:role:view'],
  '/expense/settings': 'reimbursement:manage',
  '/knowledge/admin': 'knowledge:manage',
  '/system/broadcasts': 'system:broadcast:manage',
  '/system/logs': 'system:log:view',
  '/notifications/settings': 'system:notification:settings',
  '/okr': 'okr:view',
  '/helpdesk': 'helpdesk:view',
  '/performance/cycles': 'performance:view',
  '/finance/budgets': 'finance:budget:view',
  '/finance/expense-standards': 'finance:expense-standard:view',
};

/** 根据当前路径匹配所需权限码（最长前缀匹配） */
function getRequiredPermissions(pathname: string): string[] {
  const matchedRoutes = Object.keys(ROUTE_PERMISSIONS)
    .filter((route) => pathname.startsWith(route))
    .sort((a, b) => b.length - a.length);
  if (matchedRoutes.length === 0) return [];
  const required = ROUTE_PERMISSIONS[matchedRoutes[0]];
  return Array.isArray(required) ? required : [required];
}

export default function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { isAuthenticated, checkAuth, user } = useAuth();
  // 启动态先取系统品牌信息：既让过渡画面不是一块空白，也顺便把公开信息预热进共享缓存
  const { info: systemInfo } = useSystemInfo();

  useEffect(() => {
    let cancelled = false;
    checkAuth().then((authed) => {
      if (cancelled) return;
      if (!authed) {
        router.replace('/login');
      }
    });
    return () => { cancelled = true; };
  }, [checkAuth, router]);

  // 首次登录强制改密：未改密前只能停留在个人中心，其余页面统一引导回修改密码
  const mustChangePassword = user?.mustChangePassword === true;
  const isProfilePage = (pathname || '').startsWith('/profile');
  useEffect(() => {
    if (isAuthenticated && mustChangePassword && !isProfilePage) {
      router.replace('/profile?tab=password');
    }
  }, [isAuthenticated, mustChangePassword, isProfilePage, router]);

  const requiredPermissions = getRequiredPermissions(pathname || '');
  const permissions = user?.permissions ?? [];
  // 多权限点是「任一满足」：合并入口里只要有一个 Tab 能看就放行
  const hasPermission =
    requiredPermissions.length === 0 || requiredPermissions.some((code) => permissions.includes(code));

  const loadingScreen = (
    // min-h-dvh（动态视口高度）而非 h-screen(=100vh)：移动端地址栏会占用 100vh 高度，
    // 导致内容被推出视口（WCAG SC 1.4.10 Reflow）
    // 品牌化启动态：认证校验期间保留系统名称/标识，避免「白屏 → 布局突现」的跳变
    <div className="lx-boot-screen min-h-dvh">
      <div className="lx-boot-brand">
        {systemInfo.logoUrl ? (
          <img src={systemInfo.logoUrl} alt="" className="lx-boot-logo" />
        ) : (
          <div className="lx-boot-mark" aria-hidden="true">
            {(systemInfo.name || '雷').charAt(0)}
          </div>
        )}
        <div className="lx-boot-name">{systemInfo.name}</div>
      </div>
      <LoaderDots text="正在进入工作台" />
      <p className="lx-boot-hint">正在校验登录状态与权限…</p>
    </div>
  );

  const forbiddenScreen = (
    <div className="flex flex-col justify-center items-center min-h-dvh gap-4">
      <div className="text-[72px] font-medium text-text-3 leading-none">403</div>
      <div className="text-base text-text-2">抱歉，您没有权限访问此页面</div>
      <div className="text-sm text-text-3 -mt-2">
        如需访问，请联系管理员开通权限
      </div>
      <Button type="primary" onClick={() => router.push('/')} className="mt-4">
        返回首页
      </Button>
    </div>
  );

  if (!isAuthenticated) {
    return loadingScreen;
  }

  if (mustChangePassword && !isProfilePage) {
    return loadingScreen;
  }

  if (!hasPermission) {
    return forbiddenScreen;
  }

  return <>{children}</>;
}

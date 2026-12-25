'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Grid, Button, Select, Modal, Input, Message } from '@arco-design/web-react';
import {
  IconUserGroup,
  IconCheckCircle,
  IconClockCircle,
  IconRight,
  IconRefresh,
  IconCalendar,
  IconEdit,
  IconArchive,
  IconLink,
} from '@arco-design/web-react/icon';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import PwaInstallHint from '@/components/PwaInstallHint';
import { getCurrentPosition, type GeoResult } from '@/lib/geolocation';
import { getApiErrorMessage } from '@/lib/api-error';
import { notifyError } from '@/lib/request';
import {
  needsGeoForPunch,
  isLocationNoteRequired,
  buildPunchPayload,
  punchSuccessMessage,
  isFieldWorkError,
} from '@/features/attendance/lib/punch-action';
import QuickActionsManager from '@/components/QuickActionsManager';
import StatCard from '@/components/StatCard';
import TrendChart from '@/components/TrendChart';
import Segmented from '@/components/Segmented';
import { useQuickActions, QuickActionDef } from '@/hooks/use-quick-actions';
import { dashboardApi, DashboardStats, DashboardNotificationItem, DashboardExceptionItem, AttendanceTrendPoint, DepartmentStat } from '@/services/dashboard';
import { attendanceApi, PunchTodayResult, VacationBalance } from '@/services/attendance';
import { approvalApi, ApprovedItem, SubmissionItem } from '@/services/approval';
import { broadcastApi, Broadcast } from '@/services/broadcast';
import { usePermission } from '@/hooks/use-permission';
import { paletteCommandsFor, toneOfPath } from '@/config/navigation';
import { useAuth } from '@/hooks/use-app-state';
import { useCachedData } from '@/hooks/use-cached-data';
import { useDepartments } from '@/hooks/use-departments';
import { shortDate, summarizeTrend } from '@/lib/dashboard-trend';
import { getTzParts } from '@/lib/format';
import {
  APPROVAL_INSTANCE_STATUS,
  APPROVAL_STATUS_COLOR_VAR,
} from '@/features/approval/lib/status-maps';

const { Row, Col } = Grid;

interface QuickAction {
  label: string;
  path: string;
  icon: React.ComponentType<{ style?: React.CSSProperties }>;
}

const QUICK_ACTIONS: QuickAction[] = [
  { label: '员工管理', path: '/employees', icon: IconUserGroup },
  { label: '打卡', path: '/attendance/mine?tab=punch', icon: IconClockCircle },
  { label: '考勤日报', path: '/attendance/reports?tab=daily', icon: IconCheckCircle },
  { label: '请假申请', path: '/attendance/vacation?tab=leave', icon: IconCalendar },
  { label: '加班申请', path: '/attendance/vacation?tab=overtime', icon: IconEdit },
  { label: '报销申请', path: '/expense?tab=my', icon: IconArchive },
  { label: '绩效管理', path: '/performance/cycles', icon: IconCalendar },
];

/** 入口池（key 取 path，天然唯一）与图标映射：自定义入口无图标，统一用 IconLink 兜底 */
const QUICK_POOL: QuickActionDef[] = QUICK_ACTIONS.map((a) => ({ key: a.path, label: a.label, path: a.path }));
const QUICK_ICON = new Map<string, QuickAction['icon']>(QUICK_ACTIONS.map((a) => [a.path, a.icon]));
const quickIconOf = (a: QuickActionDef) => QUICK_ICON.get(a.key) ?? IconLink;

/** 面板标题竖条的颜色：按该面板对应的业务域取（与侧栏分组点、快捷入口同源） */
function panelTone(path: string): React.CSSProperties {
  return { '--panel-tone': toneOfPath(path).fg } as React.CSSProperties;
}

function todayText() {
  const { Y, M, D } = getTzParts(new Date());
  const week = ['日', '一', '二', '三', '四', '五', '六'][
    new Date(Date.UTC(Number(Y), Number(M) - 1, Number(D))).getUTCDay()
  ];
  return `${Number(M)}月${Number(D)}日 · 星期${week}`;
}

/** 打卡状态 → 文案（与考勤日报 status 枚举同源） */
const PUNCH_STATUS: Record<string, string> = {
  normal: '正常',
  late: '迟到',
  early: '早退',
  late_early: '迟到早退',
  absent: '缺勤',
  half_absent: '半天缺勤',
  leave: '请假',
  makeup: '补卡',
};

/** 打卡状态 → 文字色：正常绿、迟到早退黄、缺勤红。
    取「文字态」深档（--lx-*-text），亮档 #22c55e 作 12px 文字对比度只有 2.3:1。 */
const PUNCH_STATUS_TONE: Record<string, string> = {
  normal: 'var(--lx-success-text)',
  late: 'var(--lx-warning-text)',
  early: 'var(--lx-warning-text)',
  late_early: 'var(--lx-warning-text)',
  absent: 'var(--lx-danger-text)',
  half_absent: 'var(--lx-danger-text)',
  leave: 'var(--lx-primary)',
  makeup: 'var(--lx-text-2)',
};

/** ISO 时间串 → 北京时间 HH:mm（不用本地时区 getter，避免宿主机时区偏移） */
function formatClock(value?: string | null): string {
  if (!value) return '—';
  const t = new Date(value);
  if (Number.isNaN(t.getTime())) return '—';
  const { HH, mm } = getTzParts(t);
  return `${HH}:${mm}`;
}

/**
 * 审批单状态 → 文案 + 颜色。
 * 枚举与「我的申请」页 approvalStatusMap 同源（prisma ApprovalInstanceStatus：
 * pending / approved / rejected / cancelled），色值映射到页面语义 token。
 */

/** 通知圆点：未读用类型色点亮，已读灰化 */
const notificationDotColor = (item: DashboardNotificationItem): string => {
  if (item.read) return 'var(--lx-text-4)';
  return item.type === 'system' ? 'var(--lx-primary)' : 'var(--lx-success)';
};

/** 相对时间（中文）：刚刚 / X分钟前 / X小时前 / 昨天 / M月D日 */
function relativeTime(value?: string | Date | null): string {
  if (!value) return '';
  const t = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(t.getTime())) return '';
  const diffMin = Math.floor((Date.now() - t.getTime()) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  if (diffHour < 48) return '昨天';
  return `${t.getMonth() + 1}月${t.getDate()}日`;
}

interface Metric {
  label: string;
  value: string;
  suffix?: string;
  hint?: string;
  /** 数值强调：只给「等你处理」或「数据异常」，不要为了好看给每张卡都上色 */
  tone?: 'attention' | 'warning' | 'danger';
  /** 标签前的分类色点（业务域色），四张卡各归其位，不会四张全同 */
  accent?: string;
  onClick?: () => void;
}

export default function HomePage() {
  const router = useRouter();
  const { can } = usePermission();
  // 快捷操作：入口池 + 用户自定义（localStorage 持久化），管理面板可增删改查
  const quick = useQuickActions(QUICK_POOL);
  const [quickManagerOpen, setQuickManagerOpen] = useState(false);
  // 自定义入口的可选页面：由导航真值源派生并按权限过滤，用户只选不手输
  const { user } = useAuth();
  const permissions = user?.permissions;
  const quickRoutes = useMemo(
    () => (permissions ? paletteCommandsFor(permissions).map((c) => ({ path: c.path, label: c.label })) : []),
    [permissions],
  );
  // 数据新鲜度：stats 成功返回时打时间戳，hero 展示「更新于 X 分钟前」
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [, setTick] = useState(0);
  // 每 60s 触发一次重渲染，让相对时间自然走字（不发请求、不动缓存）
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  // 部门筛选：整页跟随（KPI / 趋势图 / 部门分布同口径），null = 全部部门
  const [departmentId, setDepartmentId] = useState<number | null>(null);
  const deptKey = departmentId ?? 'all';

  // 统计指标走 SWR 共享缓存；失败提示由请求拦截器统一弹出，避免重复 Toast
  const fetchStats = useCallback(async () => {
    const res = await dashboardApi.getStats(departmentId ?? undefined);
    // code 非 0 才算失败；data 为 null 是「暂无统计数据」的合法空态（新部署/空库）
    if (res.code !== 0) throw new Error(res.message || '获取统计数据失败');
    setUpdatedAt(Date.now());
    return res.data ?? null;
  }, [departmentId]);
  const { data: stats, loading, error, revalidate: refreshStats } = useCachedData<DashboardStats | null>(
    `dashboard:stats:${deptKey}`,
    fetchStats,
  );

  // 部门下拉：只列「可见范围内」的部门。受限用户（部门经理）不该看到公司全部部门，
  // 后端也会把不可见部门的数字算成 0 —— 与其让人选了才发现是空的，不如不给选。
  const { departments } = useDepartments();
  const deptScope = stats?.departmentScope;
  const deptOptions = useMemo(() => {
    const visible = deptScope && !deptScope.all ? new Set(deptScope.visibleIds) : null;
    const list = departments.filter((d) => !visible || visible.has(d.id));
    return [
      { label: '全部部门', value: ALL_DEPARTMENTS },
      ...list.map((d) => ({ label: d.name, value: d.id })),
    ];
  }, [departments, deptScope]);

  // 权限/组织变化后，已选部门可能已不在可选范围内：渲染期回落「全部部门」，不留悬空筛选
  // （替代 useEffect 二次渲染，避免先渲染一帧无效部门再重取）
  if (departmentId && deptOptions.length > 1 && !deptOptions.some((o) => o.value === departmentId)) {
    setDepartmentId(null);
  }

  const departmentName = departmentId
    ? deptOptions.find((o) => o.value === departmentId)?.label ?? '所选部门'
    : null;

  const isAdmin = can('system:user:view');
  // hero 只放业务摘要：今天应到/已到/异常/待办，不再写寒暄句
  const pendingApprovals = stats?.pendingApprovals ?? null;
  const heroDesc = stats
    ? isAdmin
      ? `应到 ${stats.employeeCount ?? 0} 人 · 已打卡 ${stats.attendanceCount ?? 0} 人${
          stats.todayLateCount > 0 ? ` · 迟到 ${stats.todayLateCount} 人` : ''
        } · 待办 ${stats.pendingApprovals ?? 0} 项`
      : stats.myWeek
        ? `本周出勤 ${stats.myWeek.workDays} 天${
            stats.myWeek.lateDays > 0 ? ` · 迟到 ${stats.myWeek.lateDays} 天` : ''
          } · 待办 ${stats.pendingApprovals ?? 0} 项`
        : '本周暂无考勤记录'
    : pendingApprovals != null && pendingApprovals > 0
      ? `今日有 ${pendingApprovals} 项审批待处理`
      : '今日暂无待审批';

  // 出勤率 = 今日出勤 / 在职员工，只在有分母时才算（空库/全员未建档不显示）
  const attendanceRate =
    stats && stats.employeeCount > 0
      ? Math.round((stats.attendanceCount / stats.employeeCount) * 100)
      : null;

  /** 管理者视角：全局人力与审批负载 */
  const adminMetrics: Metric[] = [
    {
      label: '在职员工',
      value: stats?.employeeCount?.toString() ?? '0',
      suffix: '人',
      accent: 'var(--lx-primary)',
      // 数字本身就是入口：点进去看具体是哪些人，省得再从侧栏找
      onClick: () => router.push('/employees'),
    },
    {
      label: '今日出勤',
      value: stats?.attendanceCount?.toString() ?? '0',
      suffix: '人',
      accent: 'var(--lx-teal-text)',
      // 迟到是今天要先处理的异常，数字亮起来；正常则保持中性
      tone: stats && stats.todayLateCount > 0 ? 'warning' : undefined,
      // 0 人时先说明「暂无记录」而不是让用户猜是没同步还是真没人打卡；
      // 有迟到优先报异常，其次报出勤率（比「今日打卡」这种填充词有信息量）
      hint: stats
        ? stats.attendanceCount === 0
          ? '今日暂无打卡记录'
          : stats.todayLateCount > 0
            ? `其中迟到 ${stats.todayLateCount} 人`
            : attendanceRate != null
              ? `出勤率 ${attendanceRate}%`
              : undefined
        : undefined,
      onClick: () => router.push('/attendance/reports?tab=daily'),
    },
    {
      label: '待审批',
      value: stats?.pendingApprovals?.toString() ?? '0',
      suffix: '项',
      hint: '待处理',
      accent: 'var(--lx-purple-text)',
      // 有待办才亮：0 项时这一格必须安静，否则"亮"就不代表任何事了
      tone: stats && stats.pendingApprovals > 0 ? 'attention' : undefined,
      onClick: () => router.push('/approval/mine?tab=todo'),
    },
    {
      label: '本月加班',
      value: stats ? String(stats.monthOvertimeHours ?? 0) : '0',
      suffix: '小时',
      accent: 'var(--lx-coral-text)',
      hint: departmentName ? `${departmentName}累计` : '全员累计',
      onClick: () => router.push('/attendance/vacation?tab=overtime'),
    },
  ];

  /** 员工视角：只放「跟我有关」的数据，全局人力数字对普通员工没有决策价值 */
  const staffMetrics: Metric[] = [
    {
      label: '本周出勤',
      value: stats?.myWeek ? String(stats.myWeek.workDays) : '—',
      suffix: '天',
      accent: 'var(--lx-teal-text)',
      tone: stats?.myWeek && stats.myWeek.lateDays > 0 ? 'warning' : undefined,
      hint: stats?.myWeek
        ? stats.myWeek.lateDays > 0
          ? `迟到 ${stats.myWeek.lateDays} 天`
          : '全勤'
        : undefined,
      onClick: () => router.push('/attendance/mine?tab=punch'),
    },
    {
      label: '本周缺勤',
      value: stats?.myWeek ? String(stats.myWeek.absentDays) : '—',
      suffix: '天',
      accent: 'var(--lx-danger)',
      tone: stats?.myWeek && stats.myWeek.absentDays > 0 ? 'danger' : undefined,
      hint: stats?.myWeek && stats.myWeek.absentDays > 0 ? '需补交说明' : undefined,
      onClick: () => router.push('/attendance/mine?tab=punch'),
    },
    {
      label: '日均工时',
      value: stats?.myWeek ? String(stats.myWeek.avgWorkHours) : '—',
      suffix: 'h',
      accent: 'var(--lx-coral-text)',
      hint: '已扣班次休息',
      onClick: () => router.push('/attendance/mine?tab=punch'),
    },
    {
      label: '待我审批',
      value: stats?.pendingApprovals?.toString() ?? '0',
      suffix: '项',
      hint: '待处理',
      accent: 'var(--lx-purple-text)',
      tone: stats && stats.pendingApprovals > 0 ? 'attention' : undefined,
      onClick: () => router.push('/approval/mine?tab=todo'),
    },
  ];

  const metrics: Metric[] = isAdmin ? adminMetrics : staffMetrics;

  return (
    <PageContainer
      subTitle={departmentName ? `统计口径：${departmentName}（含子部门）` : '统计口径：全部部门'}
      action={
        <div className="dsh-toolbar">
          {/* 部门筛选是整页口径开关：KPI、趋势图、部门分布同源，避免同屏两种数字 */}
          <Select
            value={departmentId ?? ALL_DEPARTMENTS}
            onChange={(value) => setDepartmentId(Number(value) || null)}
            options={deptOptions}
            showSearch
            filterOption={(input, option) =>
              String((option as { props?: { children?: unknown } })?.props?.children ?? '')
                .toLowerCase()
                .includes(input.toLowerCase())
            }
            style={{ width: 168 }}
            aria-label="选择统计部门"
            disabled={deptOptions.length <= 1}
          />
          <Button
            type="text"
            size="small"
            icon={<IconRefresh />}
            loading={loading}
            onClick={refreshStats}
            aria-label="刷新数据"
          />
        </div>
      }
    >
      {/* 参考 Arco Design Pro Workplace：主区承载概览与待办，右列 280px 放快捷入口 / 公告 / 通知 / 部门分布 */}
      <div className="dsh-layout">
        <div className="dsh-main">
          {/* 欢迎横幅：只承载标题、说明与日期元信息，保持轻量克制 */}
          <section className="dsh-overview">
            <div className="dsh-hero">
              <div>
                <h2 className="dsh-hero-title">今日概览</h2>
                <p className="dsh-hero-desc">{heroDesc}</p>
              </div>
              <div className="dsh-hero-side">
                {/* 日期与更新时间就是两段元信息，不做胶囊装饰 */}
                <span className="dsh-hero-chip">{todayText()}</span>
                {updatedAt != null && (
                  <span className="dsh-hero-chip dsh-hero-chip-muted">
                    更新于 {relativeTime(new Date(updatedAt))}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* KPI 指标卡：独立成排，加载中不摆出 0，失败展示错误态 + 重试 */}
          <DataState loading={loading} loadingVariant="skeleton" skeletonRows={1} error={error} onRetry={refreshStats}>
            <div className="dsh-kpi-grid dsh-kpi-row">
              {metrics.map((m) => (
                <StatCard
                  key={m.label}
                  label={m.label}
                  value={m.value}
                  suffix={m.suffix}
                  hint={m.hint}
                  tone={m.tone}
                  accent={m.accent}
                  onClick={m.onClick}
                />
              ))}
            </div>
          </DataState>

          {/* 桌面快捷入口提示：支持 PWA 安装的浏览器才展示，不支持时自动隐藏 */}
          <PwaInstallHint />

          {/* 今日状态：打卡 + 假期余额 —— 员工每天打开系统最常看的两块，从打卡页提到首屏 */}
          <TodayStatus />

          {/* 管理员：今日考勤异常直达列表，替代单纯堆图表 */}
          {isAdmin && (stats?.todayExceptions?.length ?? 0) > 0 && (
            <TodayExceptionsPanel items={stats?.todayExceptions ?? []} />
          )}

          {/* 审批域：同一面板内用分段切换 待办 / 我的申请 / 已办（各带数量） */}
          <ApprovalFeed stats={stats} loading={loading} error={error} onRetry={refreshStats} />

          {/* 数据概览下沉：趋势图不再抢占今日考勤与待办的首屏位置 */}
          {can('attendance:view') && (
            <section className="dsh-data-section" aria-label="数据概览">
              <h3 className="dsh-section-title">数据概览</h3>
              <AttendanceTrendPanel departmentId={departmentId} departmentName={departmentName} />
            </section>
          )}
        </div>

        <aside className="dsh-side">
          {/* 常用功能：紧凑文字列表，不再用彩色图标宫格占满右列 */}
          <div className="dsh-panel dsh-side-block">
            <div className="dsh-panel-head">
              <h3 className="dsh-panel-title" style={panelTone('/')}>常用功能</h3>
              <button
                type="button"
                className="dsh-panel-more"
                onClick={() => setQuickManagerOpen(true)}
              >
                管理 <IconRight style={{ fontSize: 12 }} />
              </button>
            </div>
            <div className="dsh-quick-list">
              {quick.visible.map((a) => {
                const Icon = quickIconOf(a);
                return (
                  <button
                    key={a.key}
                    type="button"
                    className="dsh-quick-list-item"
                    onClick={() => router.push(a.path)}
                    title={a.label}
                  >
                    <span className="dsh-quick-list-ic" aria-hidden="true">
                      <Icon />
                    </span>
                    <span className="dsh-quick-label">{a.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 公告：Arco Pro Workplace 的 Announcement 区块 */}
          <BroadcastPanel />

          {/* 最新通知 */}
          <div className="dsh-panel dsh-side-block">
            <div className="dsh-panel-head">
              <h3 className="dsh-panel-title" style={panelTone('/notifications')}>最新通知</h3>
              <button type="button" className="dsh-panel-more" onClick={() => router.push('/notifications')}>
                查看全部 <IconRight style={{ fontSize: 12 }} />
              </button>
            </div>
            <DataState
              loading={loading}
              loadingVariant="skeleton"
              skeletonType="list"
              skeletonRows={3}
              error={error}
              onRetry={refreshStats}
              isEmpty={(stats?.notificationTop ?? []).length === 0}
              emptyText="暂无通知"
              emptyActionLabel="查看通知中心"
              onEmptyAction={() => router.push('/notifications')}
            >
              {(stats?.notificationTop ?? []).map((item) => (
                <button type="button" className="dsh-feed-item" key={item.id} onClick={() => router.push('/notifications')}>
                  <span className="dsh-feed-dot" style={{ background: notificationDotColor(item) }} />
                  <div className="dsh-feed-main">
                    <div className="dsh-feed-title">{item.title}</div>
                    <div className="dsh-feed-meta">{relativeTime(item.createdAt)}</div>
                  </div>
                </button>
              ))}
            </DataState>
          </div>

          {/* 本周考勤概览仅管理者展示 —— 员工的 myWeek 已在 KPI 卡呈现 */}
          {isAdmin && (
            <div className="dsh-panel dsh-side-block">
              <div className="dsh-panel-head">
                <h3 className="dsh-panel-title" style={panelTone('/attendance/reports')}>本周考勤概览</h3>
                <button type="button" className="dsh-panel-more" onClick={() => router.push('/attendance/daily')}>
                  查看详情 <IconRight style={{ fontSize: 12 }} />
                </button>
              </div>
              <DataState loading={loading} loadingVariant="skeleton" skeletonRows={1} error={error} onRetry={refreshStats}>
                <div className="dsh-kpi">
                  <div className="dsh-kpi-item">
                    <div className="dsh-kpi-value" style={{ color: 'var(--lx-success)' }}>
                      {stats?.myWeek ? stats.myWeek.workDays : '—'}
                    </div>
                    <div className="dsh-kpi-label">正常出勤</div>
                  </div>
                  <div className="dsh-kpi-divider" />
                  <div className="dsh-kpi-item">
                    <div className="dsh-kpi-value" style={{ color: 'var(--lx-warning)' }}>
                      {stats?.myWeek ? stats.myWeek.lateDays : '—'}
                    </div>
                    <div className="dsh-kpi-label">迟到</div>
                  </div>
                  <div className="dsh-kpi-divider" />
                  <div className="dsh-kpi-item">
                    <div className="dsh-kpi-value" style={{ color: 'var(--lx-danger)' }}>
                      {stats?.myWeek ? stats.myWeek.absentDays : '—'}
                    </div>
                    <div className="dsh-kpi-label">缺勤</div>
                  </div>
                  <div className="dsh-kpi-divider" />
                  <div className="dsh-kpi-item">
                    <div className="dsh-kpi-value" style={{ color: 'var(--lx-primary)' }}>
                      {stats?.myWeek ? `${stats.myWeek.avgWorkHours}h` : '—'}
                    </div>
                    <div className="dsh-kpi-label">平均工时</div>
                  </div>
                </div>
              </DataState>
            </div>
          )}

          {/* 部门人数分布（环形图）：组织管理看板，下沉到右列末尾 */}
          {isAdmin && <DeptPanel departmentId={departmentId} />}
        </aside>
      </div>

      <QuickActionsManager
        visible={quickManagerOpen}
        onClose={() => setQuickManagerOpen(false)}
        api={quick}
        routes={quickRoutes}
        renderIcon={(a) => {
          const Icon = quickIconOf(a);
          return <Icon />;
        }}
      />
    </PageContainer>
  );
}

// ====== 今日考勤异常（管理员）：首屏直接看到需要处理的人 ======

function exceptionLabels(item: DashboardExceptionItem): string[] {
  const labels: string[] = [];
  if (item.missingIn) labels.push('上班缺卡');
  if (item.missingOut) labels.push('下班缺卡');
  if (item.lateMinutes > 0) labels.push(`迟到 ${item.lateMinutes} 分钟`);
  if (item.earlyMinutes > 0) labels.push(`早退 ${item.earlyMinutes} 分钟`);
  if (labels.length === 0) {
    const status = PUNCH_STATUS[item.status] ?? item.status;
    if (status && status !== '正常') labels.push(status);
  }
  return labels;
}

function TodayExceptionsPanel({ items }: { items: DashboardExceptionItem[] }) {
  const router = useRouter();
  return (
    <div className="dsh-panel dsh-exception-panel">
      <div className="dsh-panel-head">
        <h3 className="dsh-panel-title" style={panelTone('/attendance/reports')}>今日考勤异常</h3>
        <button
          type="button"
          className="dsh-panel-more"
          onClick={() => router.push('/attendance/reports?tab=daily')}
        >
          去处理 <IconRight style={{ fontSize: 12 }} />
        </button>
      </div>
      <div className="dsh-exception-list">
        {items.map((item) => (
          <button
            type="button"
            className="dsh-exception-item"
            key={item.id}
            onClick={() => router.push('/attendance/reports?tab=daily')}
          >
            <span className="dsh-exception-person">
              <span className="dsh-exception-name">{item.employeeName}</span>
              {item.departmentName && (
                <span className="dsh-exception-dept">{item.departmentName}</span>
              )}
            </span>
            <span className="dsh-exception-tags">
              {exceptionLabels(item).map((label) => (
                <span className="dsh-exception-tag" key={label}>{label}</span>
              ))}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ====== 审批域：待办 / 我的申请 / 已办 分段切换面板 ======

interface PageData<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

type FeedTab = 'todo' | 'submissions' | 'approved';

interface FeedItem {
  key: string;
  id: number;
  instanceId?: number;
  title: string;
  status?: string;
  meta: string;
}

/** 各分段「查看全部」的去向（对应审批合并页的三个 Tab） */
const FEED_MORE_PATH: Record<FeedTab, string> = {
  todo: '/approval/mine?tab=todo',
  submissions: '/approval/mine?tab=submissions',
  approved: '/approval/mine?tab=approved',
};

/**
 * 审批域合并面板：别人等我办的 / 我提交的 / 我已审批的，同一条个人审批流水线，
 * 用分段切换承载，分段上带数量；默认展示待办。
 * - 待办 / 我的申请前几条复用 stats 的 todoTop / mySubmissionsTop（首屏一次请求就够）；
 * - 我的申请与已办的总数（及列表）各走一次轻量列表请求（pageSize=3），按权限门控避免 403 噪音。
 */
function ApprovalFeed({
  stats,
  loading,
  error,
  onRetry,
}: {
  stats: DashboardStats | null | undefined;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const router = useRouter();
  const { can } = usePermission();
  const [tab, setTab] = useState<FeedTab>('todo');
  const canSubmissions = can('approval:submitted:view');
  const canApproved = can('approval:todo:view');

  const fetchSubmissions = useCallback(async () => {
    if (!canSubmissions) return null;
    const res = await approvalApi.listMySubmissions({ page: 1, pageSize: 3 });
    if (res.code !== 0 || !res.data) throw new Error(res.message || '获取我的申请失败');
    return res.data;
  }, [canSubmissions]);
  const {
    data: subsPage,
    loading: subsLoading,
    error: subsError,
    revalidate: revalidateSubs,
  } = useCachedData<PageData<SubmissionItem> | null>(
    canSubmissions ? 'dashboard:my-submissions' : 'dashboard:my-submissions:off',
    fetchSubmissions,
  );

  const fetchApproved = useCallback(async () => {
    if (!canApproved) return null;
    const res = await approvalApi.listMyApproved({ page: 1, pageSize: 3 });
    if (res.code !== 0 || !res.data) throw new Error(res.message || '获取已办失败');
    return res.data;
  }, [canApproved]);
  const {
    data: approvedPage,
    loading: approvedLoading,
    error: approvedError,
    revalidate: revalidateApproved,
  } = useCachedData<PageData<ApprovedItem> | null>(
    canApproved ? 'dashboard:my-approved' : 'dashboard:my-approved:off',
    fetchApproved,
  );

  const todoItems: FeedItem[] = (stats?.todoTop ?? []).map((item) => ({
    key: `todo-${item.id}`,
    id: item.id,
    instanceId: item.instanceId,
    title: item.title,
    meta: `待审批 · ${relativeTime(item.createdAt)}`,
  }));

  // 列表请求有结果就用它（带总数），否则回退 stats 里的最近三条
  const subFallback: FeedItem[] = (stats?.mySubmissionsTop ?? []).map((item) => ({
    key: `sub-${item.id}`,
    id: item.id,
    title: item.title,
    status: item.status,
    meta: relativeTime(item.createdAt),
  }));
  const subItems: FeedItem[] =
    subsPage && subsPage.list.length > 0
      ? subsPage.list.map((item) => ({
          key: `sub-${item.id}`,
          id: item.id,
          instanceId: item.instanceId,
          title: item.title,
          status: item.status,
          meta: relativeTime(item.submitTime),
        }))
      : subFallback;

  const approvedItems: FeedItem[] = (approvedPage?.list ?? []).map((item) => ({
    key: `approved-${item.id}`,
    id: item.id,
    instanceId: item.instanceId,
    title: item.title,
    status: item.instanceStatus,
    meta: `${item.nodeName || '审批'} · ${relativeTime(item.handledAt)}`,
  }));

  const tabs = [
    { value: 'todo', label: '待办', count: stats?.pendingApprovals },
    { value: 'submissions', label: '我的申请', count: subsPage?.total },
    { value: 'approved', label: '已办', count: approvedPage?.total },
  ];

  const renderItems = (
    items: FeedItem[],
    onClick: (item: FeedItem) => void,
    dotColor: (item: FeedItem) => string,
  ) =>
    items.map((item) => (
      <button
        type="button"
        className="dsh-feed-item"
        key={item.key}
        onClick={() => onClick(item)}
      >
        <span className="dsh-feed-dot" style={{ background: dotColor(item) }} />
        <div className="dsh-feed-main">
          <div className="dsh-feed-title">{item.title}</div>
          <div className="dsh-feed-meta">{item.meta}</div>
        </div>
        {item.status && (
          <div className="dsh-feed-side">
            <span
              style={{
                fontSize: 12,
                color: APPROVAL_STATUS_COLOR_VAR[item.status] ?? 'var(--lx-text-3)',
                fontWeight: 400,
              }}
            >
              {(APPROVAL_INSTANCE_STATUS[item.status] ?? { label: item.status }).label}
            </span>
          </div>
        )}
      </button>
    ));

  const statusDot = (item: FeedItem) =>
    APPROVAL_STATUS_COLOR_VAR[item.status ?? ''] ?? 'var(--lx-text-4)';

  return (
    <div className="dsh-panel" style={{ marginBottom: 16 }}>
      <div className="dsh-panel-head">
        <h3 className="dsh-panel-title" style={panelTone('/approval/mine')}>待办事项</h3>
        <button
          type="button"
          className="dsh-panel-more"
          onClick={() => router.push(FEED_MORE_PATH[tab])}
        >
          查看全部 <IconRight style={{ fontSize: 12 }} />
        </button>
      </div>
      <div className="dsh-feed-tabs">
        <Segmented
          options={tabs}
          value={tab}
          onChange={(value) => setTab(value as FeedTab)}
          ariaLabel="审批事项分类"
        />
      </div>

      {tab === 'todo' && (
        <DataState
          loading={loading}
          loadingVariant="skeleton"
          skeletonType="list"
          skeletonRows={3}
          error={error}
          onRetry={onRetry}
          isEmpty={todoItems.length === 0}
          emptyText="暂无待办"
          emptyActionLabel={canApproved ? '去审批中心' : undefined}
          onEmptyAction={() => router.push('/approval/mine?tab=todo')}
        >
          {renderItems(
            todoItems,
            // 直达单据详情：原来跳列表页，用户还得在列表里再找一遍这条单
            (item) =>
              router.push(
                item.instanceId != null
                  ? `/approval/instances/${item.instanceId}`
                  : FEED_MORE_PATH.todo,
              ),
            () => 'var(--lx-primary)',
          )}
        </DataState>
      )}

      {tab === 'submissions' && (
        <DataState
          loading={loading || subsLoading}
          loadingVariant="skeleton"
          skeletonType="list"
          skeletonRows={3}
          error={error ?? subsError}
          onRetry={() => {
            onRetry();
            void revalidateSubs();
          }}
          isEmpty={subItems.length === 0}
          emptyText="暂无申请"
        >
          {renderItems(
            subItems,
            () => router.push(FEED_MORE_PATH.submissions),
            statusDot,
          )}
        </DataState>
      )}

      {tab === 'approved' && (
        <DataState
          loading={approvedLoading}
          loadingVariant="skeleton"
          skeletonType="list"
          skeletonRows={3}
          error={approvedError}
          onRetry={revalidateApproved}
          isEmpty={approvedItems.length === 0}
          emptyText="暂无已办"
        >
          {renderItems(
            approvedItems,
            (item) =>
              router.push(
                item.instanceId != null
                  ? `/approval/instances/${item.instanceId}`
                  : FEED_MORE_PATH.approved,
              ),
            statusDot,
          )}
        </DataState>
      )}
    </div>
  );
}

// ====== 公告：Arco Pro Workplace 的 Announcement 区块（右列） ======

function BroadcastPanel() {
  const router = useRouter();
  const fetchList = useCallback(async () => {
    const res = await broadcastApi.getPublicList({ page: 1, pageSize: 4 });
    if (res.code !== 0 || !res.data) throw new Error(res.message || '获取公告失败');
    return res.data.list ?? [];
  }, []);
  const { data, loading, error, revalidate } = useCachedData<Broadcast[]>(
    'dashboard:broadcasts',
    fetchList,
  );
  const list = data ?? [];

  return (
    <div className="dsh-panel dsh-side-block">
      <div className="dsh-panel-head">
        <h3 className="dsh-panel-title" style={panelTone('/broadcasts')}>公告</h3>
        <button type="button" className="dsh-panel-more" onClick={() => router.push('/broadcasts')}>
          查看全部 <IconRight style={{ fontSize: 12 }} />
        </button>
      </div>
      <DataState
        loading={loading}
        loadingVariant="skeleton"
        skeletonType="list"
        skeletonRows={3}
        error={error}
        onRetry={revalidate}
        isEmpty={list.length === 0}
        emptyText="暂无公告"
        emptyActionLabel="查看公告中心"
        onEmptyAction={() => router.push('/broadcasts')}
      >
        {list.map((item) => (
          <button
            type="button"
            className="dsh-feed-item"
            key={item.id}
            onClick={() => router.push('/broadcasts')}
          >
            <span
              className="dsh-feed-dot"
              style={{
                background:
                  String(item.priority) === 'urgent' || item.priority === 2
                    ? 'var(--lx-danger)'
                    : String(item.priority) === 'important' || item.priority === 1
                      ? 'var(--lx-warning)'
                      : 'var(--lx-primary)',
              }}
            />
            <div className="dsh-feed-main">
              <div className="dsh-feed-title">{item.title}</div>
              <div className="dsh-feed-meta">
                {item.read === false ? '未读 · ' : ''}
                {relativeTime(item.publishedAt ?? item.createdAt)}
              </div>
            </div>
          </button>
        ))}
      </DataState>
    </div>
  );
}

// ====== 今日状态（打卡 + 假期余额）：员工每天最关心的两块，从打卡页提到首页 ======

type PunchToday = NonNullable<PunchTodayResult['data']>;

/**
 * 今日打卡状态 + 假期余额。
 * 两个数据源各自独立订阅、独立降级：打卡接口不可用不影响假期余额展示，反之亦然。
 */
function TodayStatus() {
  const router = useRouter();
  const { can } = usePermission();

  const fetchPunch = useCallback(async () => {
    const res = await attendanceApi.getTodayPunch();
    if (res.code !== 0) throw new Error(res.message || '获取打卡状态失败');
    return res.data ?? null;
  }, []);
  const {
    data: punch,
    loading: punchLoading,
    error: punchError,
    revalidate: revalidatePunch,
  } = useCachedData<PunchToday | null>('dashboard:today-punch', fetchPunch);

  const fetchBalances = useCallback(async () => {
    const res = await attendanceApi.getMyBalances();
    if (res.code !== 0) throw new Error(res.message || '获取假期余额失败');
    return res.data ?? [];
  }, []);
  const {
    data: balances,
    loading: balanceLoading,
    error: balanceError,
    revalidate: revalidateBalances,
  } = useCachedData<VacationBalance[]>('dashboard:my-balances', fetchBalances);

  const rows = balances ?? [];
  // 优先年假；没有年假退到第一个有薪假（无薪假剩余天数不能当假期用，会误导）
  const primary =
    rows.find((b) => b.vacationType?.code === 'annual') ??
    rows.find((b) => b.vacationType?.isPaid) ??
    rows[0];
  const remainDays = primary ? Math.round((primary.totalDays - primary.usedDays) * 10) / 10 : null;

  // ── 首页一键打卡：复用与打卡页相同的定位/围栏/居家异地/外勤规则 ──
  const [punching, setPunching] = useState(false);
  const [geo, setGeo] = useState<GeoResult | null>(null);
  const [geoAddress, setGeoAddress] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [noteModal, setNoteModal] = useState<{ kind: 'in' | 'out'; required: boolean } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [fieldWorkHint, setFieldWorkHint] = useState<string | null>(null);

  const needsLocation = needsGeoForPunch(punch);

  const refreshGeo = useCallback(async () => {
    setGeoLoading(true);
    try {
      const result = await getCurrentPosition();
      setGeo(result);
      if (result.ok) {
        try {
          const addrRes = await attendanceApi.reverseGeocode(
            result.position.latitude,
            result.position.longitude,
          );
          setGeoAddress(addrRes.code === 0 ? addrRes.data?.address ?? null : null);
        } catch {
          setGeoAddress(null);
        }
      } else {
        setGeoAddress(null);
      }
    } finally {
      setGeoLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!needsLocation || geo || geoLoading) return;
    void refreshGeo();
  }, [needsLocation, geo, geoLoading, refreshGeo]);

  const runPunch = useCallback(
    async (kind: 'in' | 'out', note?: string) => {
      setPunching(true);
      try {
        const payload = buildPunchPayload({
          needsLocation,
          geo,
          geoAddress,
          note,
        });
        const res =
          kind === 'in'
            ? await attendanceApi.clockIn(payload)
            : await attendanceApi.clockOut(payload);
        if (res.code === 0 && res.data) {
          Message.success(punchSuccessMessage(kind, res.data));
          setFieldWorkHint(null);
          await revalidatePunch();
        } else {
          notifyError(res, '打卡失败');
        }
      } catch (e) {
        if (isLocationNoteRequired(e)) {
          setNoteDraft('');
          setNoteModal({ kind, required: true });
          return;
        }
        const message = getApiErrorMessage(e, '打卡失败');
        if (isFieldWorkError(message)) setFieldWorkHint(message);
        Message.error(message);
      } finally {
        setPunching(false);
      }
    },
    [needsLocation, geo, geoAddress, revalidatePunch],
  );

  const startPunch = (kind: 'in' | 'out') => {
    if (punch?.remoteWork && !(needsLocation && geo?.ok)) {
      setNoteDraft('');
      setNoteModal({ kind, required: false });
      return;
    }
    void runPunch(kind);
  };

  const submitNote = async () => {
    const note = noteDraft.trim();
    if (!noteModal) return;
    if (noteModal.required && !note) return;
    const { kind } = noteModal;
    setNoteModal(null);
    await runPunch(kind, note || undefined);
  };

  const hasClockedIn = !!punch?.firstPunch;
  const hasClockedOut = !!punch?.lastPunch;
  const locating = needsLocation && geoLoading;
  const showPunchActions =
    !!punch &&
    !punch.isRestDay &&
    !!punch.hasSchedule &&
    !punch.noEmployeeProfile &&
    can('attendance:view');
  const clockInDisabled =
    punching || locating || hasClockedIn || punch?.clockIn?.allowed === false;
  const clockOutDisabled =
    punching || locating || !hasClockedIn || hasClockedOut || punch?.clockOut?.allowed === false;

  // 提示语优先级：休息日 > 未排班 > 可下班 > 可上班 > 其余准入文案
  // （直接取后端返回的准入文案，与打卡页口径保持一致，避免两处说不同的话）
  const punchTip = punch
    ? punch.isRestDay
      ? '休息日，无需打卡'
      : !punch.hasSchedule
        ? '今日未排班，请先联系排班人'
        : punch.clockOut?.allowed
          ? punch.clockOut.message
          : punch.clockIn?.allowed
            ? punch.clockIn.message
            : punch.clockOut?.message || punch.clockIn?.message || ''
    : '';

  return (
    <>
      <Row gutter={[16, 16]} className="dsh-today-row" style={{ marginBottom: 16 }}>
      <Col xs={24} lg={14}>
        <div className="dsh-panel">
          <div className="dsh-panel-head">
            <h3 className="dsh-panel-title" style={panelTone('/attendance/mine')}>今日打卡</h3>
            <button type="button" className="dsh-panel-more" onClick={() => router.push('/attendance/punch')}>
              去打卡 <IconRight style={{ fontSize: 12 }} />
            </button>
          </div>
          <DataState
            loading={punchLoading}
            loadingVariant="skeleton"
            skeletonRows={1}
            error={punchError}
            onRetry={revalidatePunch}
            isEmpty={punch === null}
            emptyText="暂无员工档案，无法查看打卡状态"
          >
            <div className="dsh-today">
              <div className="dsh-today-cell">
                <div className="dsh-today-label">上班</div>
                <div className="dsh-today-value">{formatClock(punch?.firstPunch)}</div>
              </div>
              <div className="dsh-today-cell">
                <div className="dsh-today-label">下班</div>
                <div className="dsh-today-value">{formatClock(punch?.lastPunch)}</div>
              </div>
              <div className="dsh-today-cell">
                <div className="dsh-today-label">班次</div>
                <div className="dsh-today-value is-text">
                  {punch?.shift ? `${punch.shift.startTime}–${punch.shift.endTime}` : '未排班'}
                </div>
              </div>
              <div className="dsh-today-cell">
                <div className="dsh-today-label">状态</div>
                <div
                  className="dsh-today-value is-text"
                  style={{ color: punch ? PUNCH_STATUS_TONE[punch.status] : undefined }}
                >
                  {punch ? (PUNCH_STATUS[punch.status] ?? punch.status) : '—'}
                </div>
              </div>
            </div>
            {punchTip && <p className="dsh-today-tip">{punchTip}</p>}
            {showPunchActions && (
              <div className="mt-3 flex flex-col gap-2">
                {locating && (
                  <div className="text-xs text-text-2">正在获取定位…</div>
                )}
                {needsLocation && !geoLoading && geo && !geo.ok && (
                  <div className="flex items-center gap-2 text-xs text-warning">
                    <span className="flex-1">{geo.message}</span>
                    <Button
                      size="mini"
                      onClick={() => {
                        setGeo(null);
                        void refreshGeo();
                      }}
                    >
                      重新定位
                    </Button>
                  </div>
                )}
                {fieldWorkHint && (
                  <div className="flex items-center gap-2 text-xs text-warning">
                    <span className="flex-1">{fieldWorkHint}</span>
                    <Button
                      size="mini"
                      type="primary"
                      onClick={() => router.push('/attendance/field-work')}
                    >
                      前往外勤申请
                    </Button>
                  </div>
                )}
                <div className="flex gap-2">
                  <Button
                    type="primary"
                    long
                    loading={punching && !hasClockedIn}
                    disabled={clockInDisabled}
                    onClick={() => startPunch('in')}
                  >
                    {hasClockedIn ? '已完成上班打卡' : locating ? '定位中…' : '上班打卡'}
                  </Button>
                  <Button
                    long
                    loading={punching && hasClockedIn && !hasClockedOut}
                    disabled={clockOutDisabled}
                    onClick={() => startPunch('out')}
                  >
                    {hasClockedOut ? '已完成下班打卡' : locating ? '定位中…' : '下班打卡'}
                  </Button>
                </div>
              </div>
            )}
          </DataState>
        </div>
      </Col>
      <Col xs={24} lg={10}>
        <div className="dsh-panel">
          <div className="dsh-panel-head">
            <h3 className="dsh-panel-title" style={panelTone('/attendance/vacation')}>假期余额</h3>
            <button type="button" className="dsh-panel-more" onClick={() => router.push('/attendance/vacation?tab=balance')}>
              查看全部 <IconRight style={{ fontSize: 12 }} />
            </button>
          </div>
          <DataState
            loading={balanceLoading}
            loadingVariant="skeleton"
            skeletonRows={1}
            error={balanceError}
            onRetry={revalidateBalances}
            isEmpty={!primary}
            emptyText="暂无假期额度"
          >
            {primary && (
              <>
                <div className="dsh-today">
                  <div className="dsh-today-cell">
                    <div className="dsh-today-label">{primary.vacationType?.name ?? '假期'}剩余</div>
                    <div className="dsh-today-value" style={{ color: 'var(--lx-primary)' }}>
                      {remainDays}
                      <span className="u">天</span>
                    </div>
                  </div>
                  <div className="dsh-today-cell">
                    <div className="dsh-today-label">已用</div>
                    <div className="dsh-today-value is-text">{primary.usedDays} 天</div>
                  </div>
                  <div className="dsh-today-cell">
                    <div className="dsh-today-label">总额度</div>
                    <div className="dsh-today-value is-text">{primary.totalDays} 天</div>
                  </div>
                </div>
                {/* 用量条：把「剩余/已用/总额度」三个数字压成一次可扫读的对比，
                    否则这格只是三个并排的数字，看不出还剩多少 */}
                {primary.totalDays > 0 && (
                  <div
                    className="dsh-leave-bar"
                    role="img"
                    aria-label={`已用 ${primary.usedDays} 天，共 ${primary.totalDays} 天`}
                  >
                    <i
                      style={{
                        width: `${Math.min(100, Math.round((primary.usedDays / primary.totalDays) * 100))}%`,
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </DataState>
        </div>
      </Col>
      </Row>
      <Modal
        title={noteModal?.required ? '本次打卡位置异常' : '未获取定位，补充说明（选填）'}
        visible={!!noteModal}
        onCancel={() => setNoteModal(null)}
        autoFocus={false}
        footer={null}
      >
        <div className="py-1">
          <div className="mb-3 text-xs leading-5 text-text-4">
            {noteModal?.required
              ? '未能确认你在公司打卡范围内（定位不可用或距离过远）。本次打卡会先记录并交人事确认，请说明原因，例如「外出拜访客户已报备」「台式机没有定位」。'
              : '当前处于居家/异地办公授权期间，未获取有效定位也可打卡，系统会标记异常待人事确认。可补充说明原因（选填），例如「台式机没有定位」。'}
          </div>
          <Input.TextArea
            value={noteDraft}
            onChange={setNoteDraft}
            placeholder={noteModal?.required ? '请填写原因（必填，最多 200 字）' : '补充说明（选填，最多 200 字）'}
            maxLength={200}
            showWordLimit
            autoSize={{ minRows: 3, maxRows: 5 }}
          />
          <div className="mt-4 flex justify-end gap-3">
            <Button onClick={() => setNoteModal(null)}>取消</Button>
            <Button
              type="primary"
              loading={punching}
              disabled={!!noteModal?.required && !noteDraft.trim()}
              onClick={() => void submitNote()}
            >
              {noteModal?.required ? '提交并打卡' : '确认打卡'}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

// ====== 出勤趋势（主图表）：近 N 日出勤/迟到/请假/缺勤堆叠柱 ======

/** 「全部部门」在下拉里的取值（Arco Select 受控值不能是 undefined，否则回显空白） */
const ALL_DEPARTMENTS = 0;

/**
 * 近 30 日出勤趋势 —— 工作台的主图表。
 *
 * 口径（全部来自纯函数 `lib/dashboard-trend.ts`）：
 * - 日期轴是**完整的每一天**（后端补齐 0 值日），柱子的横向位置就等于日期，
 *   不会再出现「相邻两根柱差了好几天、看起来日期是错的」；
 * - 悬停走 ECharts 的 axis tooltip：整列可命中、即时出数，不再依赖原生 title；
 * - 部门维度由页面级筛选决定（`departmentId`），面板头只负责说明当前口径。
 */
function AttendanceTrendPanel({
  departmentId,
  departmentName,
  days = 30,
}: {
  departmentId: number | null;
  departmentName: string | null;
  days?: number;
}) {
  const deptKey = departmentId ?? 'all';
  const fetchTrend = useCallback(async () => {
    const res = await dashboardApi.getAttendanceTrend(days, departmentId ?? undefined);
    if (res.code === 0 && res.data) return res.data;
    throw new Error(res.message || '获取考勤趋势失败');
  }, [days, departmentId]);
  const { data: trend, loading: trendLoading, error: trendError, revalidate: revalidateTrend } = useCachedData<AttendanceTrendPoint[]>(
    `dashboard:attendance-trend:${days}:${deptKey}`,
    fetchTrend,
  );

  const trendList = trend ?? [];
  const summary = summarizeTrend(trendList);
  const range =
    trendList.length > 0
      ? `${shortDate(trendList[0].date)} – ${shortDate(trendList[trendList.length - 1].date)}`
      : '';

  return (
    <div className="dsh-panel dsh-trend-panel">
      <div className="dsh-panel-head">
        <h3 className="dsh-panel-title" style={panelTone('/attendance/reports')}>近 30 日出勤趋势</h3>
        <div className="dsh-panel-meta">
          <span className="dsh-panel-note">{departmentName ?? '全部部门'}</span>
          {range && <span className="dsh-panel-note">{range}</span>}
          {summary.rate != null && (
            <span className="dsh-panel-note">出勤占比 {summary.rate}%</span>
          )}
        </div>
      </div>
      <DataState
        loading={trendLoading}
        loadingVariant="skeleton"
        skeletonType="list"
        skeletonRows={3}
        error={trendError}
        isEmpty={trendList.length === 0}
        emptyText="暂无考勤数据"
        onRetry={revalidateTrend}
      >
        <TrendChart
          points={trendList}
          height={232}
          label={`近 ${days} 日出勤趋势（${departmentName ?? '全部部门'}）`}
        />
      </DataState>
    </div>
  );
}

// ====== 组织管理看板（仅有系统管理权限展示）：部门人力分布 ======

function DeptPanel({ departmentId }: { departmentId: number | null }) {
  const deptKey = departmentId ?? 'all';
  const fetchDepts = useCallback(async () => {
    const res = await dashboardApi.getDepartmentStats(departmentId ?? undefined);
    if (res.code === 0 && res.data) return res.data;
    throw new Error(res.message || '获取组织数据失败');
  }, [departmentId]);
  const { data: depts, loading: deptsLoading, error: deptsError, revalidate: revalidateDepts } = useCachedData<DepartmentStat[]>(
    `dashboard:dept-stats:${deptKey}`,
    fetchDepts,
  );

  const deptList = depts ?? [];
  const total = deptList.reduce((sum, d) => sum + d.count, 0);
  const useDonut = deptList.length <= 6;
  const sortedDepts = [...deptList].sort((a, b) => b.count - a.count);
  const barMax = Math.max(1, ...deptList.map((d) => d.count));
  // 环形分段配色：复用工作台六组色相，超过 6 个部门时循环；颜色只在图例小圆点上出现
  const DONUT_COLORS = [
    'var(--lx-quick-1)',
    'var(--lx-quick-2)',
    'var(--lx-quick-3)',
    'var(--lx-quick-4)',
    'var(--lx-quick-5)',
    'var(--lx-quick-6)',
  ];
  const colorAt = (i: number) => DONUT_COLORS[i % DONUT_COLORS.length];
  const R = 42;
  const C = 2 * Math.PI * R;
  let acc = 0;

  return (
    <div className="dsh-panel dsh-side-block">
      <div className="dsh-panel-head">
        <h3 className="dsh-panel-title" style={panelTone('/employees')}>部门人力分布</h3>
        {total > 0 && <span className="dsh-panel-note">共 {total} 人</span>}
      </div>
      <DataState
        loading={deptsLoading}
        loadingVariant="skeleton"
        skeletonType="list"
        skeletonRows={4}
        error={deptsError}
        isEmpty={deptList.length === 0}
        emptyText="暂无部门数据"
        onRetry={revalidateDepts}
      >
        {useDonut ? (
          <>
            <div className="dsh-donut-wrap">
              <svg
                className="dsh-donut"
                viewBox="0 0 120 120"
                role="img"
                aria-label={`部门人数分布，共 ${total} 人`}
              >
                <circle cx="60" cy="60" r={R} fill="none" stroke="var(--lx-border-2)" strokeWidth="14" />
                {deptList.map((d, i) => {
                  const pct = total > 0 ? d.count / total : 0;
                  const dash = pct * C;
                  const offset = -acc * C;
                  acc += pct;
                  return (
                    <circle
                      key={d.id}
                      cx="60"
                      cy="60"
                      r={R}
                      fill="none"
                      stroke={colorAt(i)}
                      strokeWidth="14"
                      strokeDasharray={`${dash} ${C - dash}`}
                      strokeDashoffset={offset}
                      transform="rotate(-90 60 60)"
                    />
                  );
                })}
              </svg>
              <div className="dsh-donut-center">
                <div className="dsh-donut-total">{total}</div>
                <div className="dsh-donut-cap">在职人数</div>
              </div>
            </div>
            <div className="dsh-donut-legend">
              {deptList.map((d, i) => (
                <div className="dsh-donut-legend-row" key={d.id}>
                  <span className="dsh-donut-dot" style={{ background: colorAt(i) }} />
                  <span className="dsh-donut-name">{d.name}</span>
                  <span className="dsh-donut-count">{d.count} 人</span>
                  <span className="dsh-donut-pct">
                    {total > 0 ? Math.round((d.count / total) * 100) : 0}%
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="dsh-dept-bars" role="list" aria-label={`部门人数分布，共 ${total} 人`}>
            {sortedDepts.slice(0, 8).map((d) => (
              <div className="dsh-dept-bar-row" role="listitem" key={d.id}>
                <span className="dsh-dept-bar-name" title={d.name}>{d.name}</span>
                <span className="dsh-dept-bar-track">
                  <i style={{ width: `${Math.max(4, Math.round((d.count / barMax) * 100))}%` }} />
                </span>
                <span className="dsh-dept-bar-count">{d.count} 人</span>
              </div>
            ))}
            {sortedDepts.length > 8 && (
              <div className="dsh-dept-bar-more">
                其余 {sortedDepts.length - 8} 个部门共 {total - sortedDepts.slice(0, 8).reduce((sum, d) => sum + d.count, 0)} 人
              </div>
            )}
          </div>
        )}
      </DataState>
    </div>
  );
}

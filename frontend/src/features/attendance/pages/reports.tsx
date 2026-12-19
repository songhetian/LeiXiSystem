'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import AttendanceDailyPage from './daily';
import AttendanceMonthlyPage from './monthly';
import AttendanceStatisticsPage from './attendance-statistics';
import VacationAuditPage from './vacation-audit';

/**
 * 考勤报表 = 日报 / 月报 / 统计 / 申请审计。
 * 四个页面都是「按时间查考勤数据」，只是粒度与口径不同，属于同一个任务的不同视图。
 */
const TABS: MergedTab[] = [
  { key: 'daily', label: '考勤日报', permission: 'attendance:view', render: () => <AttendanceDailyPage /> },
  { key: 'monthly', label: '考勤月报', permission: 'attendance:view', render: () => <AttendanceMonthlyPage /> },
  { key: 'statistics', label: '考勤统计', permission: 'attendance:view', render: () => <AttendanceStatisticsPage /> },
  { key: 'audit', label: '申请审计', permission: 'attendance:view', render: () => <VacationAuditPage /> },
];

export default function AttendanceReportsPage() {
  return <MergedTabs tabs={TABS} />;
}

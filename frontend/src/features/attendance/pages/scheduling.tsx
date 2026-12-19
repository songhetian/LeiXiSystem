'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import ScheduleCalendarPage from './schedule-calendar';
import ShiftsPage from './shifts';
import AttendanceGroupsPage from './groups';

/** 排班管理 = 排班日历 / 班次 / 考勤组（班次与考勤组是排班的前置配置） */
const TABS: MergedTab[] = [
  { key: 'calendar', label: '排班日历', permission: 'attendance:view', render: () => <ScheduleCalendarPage /> },
  { key: 'shifts', label: '班次管理', permission: 'attendance:view', render: () => <ShiftsPage /> },
  { key: 'groups', label: '考勤组', permission: 'attendance:manage', render: () => <AttendanceGroupsPage /> },
];

export default function AttendanceSchedulingPage() {
  return <MergedTabs tabs={TABS} />;
}

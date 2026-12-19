'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import PunchPage from './punch';
import MySchedulePage from './my-schedule';
import PunchMakeupPage from './punch-makeup';

/**
 * 我的考勤 = 打卡 / 我的排班 / 补卡申请。
 * 三者都是「员工本人每天要看的那点事」，拆成三个侧栏入口时用户要在三处之间来回跳。
 */
const TABS: MergedTab[] = [
  { key: 'punch', label: '打卡', permission: 'attendance:view', render: () => <PunchPage /> },
  { key: 'my-schedule', label: '我的排班', permission: 'attendance:view', render: () => <MySchedulePage /> },
  { key: 'punch-makeup', label: '补卡申请', permission: 'attendance:view', render: () => <PunchMakeupPage /> },
];

export default function MyAttendancePage() {
  return <MergedTabs tabs={TABS} />;
}

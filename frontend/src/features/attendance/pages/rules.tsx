'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import DeductionRulesPage from './deduction-rules';
import ExceptionRulesPage from './exception-rules';
import VacationTypeSettingsPage from './vacation-type-settings';
import AttendanceSettingsPage from './settings';

/**
 * 考勤规则 = 扣款 / 异常 / 假期设置 / 考勤设置。
 * 这四个页面都是「管理员配置规则」，逐条挂在侧栏只会让考勤域长到需要滚动。
 */
const TABS: MergedTab[] = [
  { key: 'deduction', label: '扣款规则', permission: 'attendance:deduction:view', render: () => <DeductionRulesPage /> },
  { key: 'exceptions', label: '异常规则', permission: 'attendance:exception:view', render: () => <ExceptionRulesPage /> },
  { key: 'vacation', label: '假期设置', permission: 'vacation:manage', render: () => <VacationTypeSettingsPage /> },
  { key: 'settings', label: '考勤设置', permission: 'attendance:manage', render: () => <AttendanceSettingsPage /> },
];

export default function AttendanceRulesPage() {
  return <MergedTabs tabs={TABS} />;
}

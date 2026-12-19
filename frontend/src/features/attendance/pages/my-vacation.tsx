'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import VacationBalancePage from './vacation-balance';
import VacationLeavePage from './vacation-leave';
import VacationOvertimePage from './vacation-overtime';

/** 我的休假 = 额度 / 请假记录 / 加班记录（申请入口都在列表页里） */
const TABS: MergedTab[] = [
  { key: 'balance', label: '休假额度', permission: 'attendance:view', render: () => <VacationBalancePage /> },
  { key: 'leave', label: '请假记录', permission: 'attendance:view', render: () => <VacationLeavePage /> },
  { key: 'overtime', label: '加班记录', permission: 'attendance:view', render: () => <VacationOvertimePage /> },
];

export default function MyVacationPage() {
  return <MergedTabs tabs={TABS} />;
}

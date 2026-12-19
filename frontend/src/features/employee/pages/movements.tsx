'use client';

import dynamic from 'next/dynamic';
import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import TransactionsPage from './transactions';
import ChangeLogsPage from './change-logs';

// 人员履历页原路由就是 ssr:false（内部依赖浏览器端时间线渲染），合并后保持同样处理
const TimelinePage = dynamic(() => import('./timeline'), { ssr: false });

/** 人事异动 = 员工事务 / 人员履历 / 变动流水（同一批异动记录的三种视角） */
const TABS: MergedTab[] = [
  { key: 'transactions', label: '员工事务', permission: 'employee:view', render: () => <TransactionsPage /> },
  { key: 'timeline', label: '人员履历', permission: 'transfer:view', render: () => <TimelinePage /> },
  { key: 'change-logs', label: '变动流水', permission: 'employee:view', render: () => <ChangeLogsPage /> },
];

export default function EmployeeMovementsPage() {
  return <MergedTabs tabs={TABS} />;
}

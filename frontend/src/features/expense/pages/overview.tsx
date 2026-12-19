'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import MyReimbursementPage from './my-list';
import ExpenseApprovalPage from './approval';

/** 报销 = 我的报销 / 待我审批（同一张报销单的员工视角与审批视角） */
const TABS: MergedTab[] = [
  { key: 'my', label: '我的报销', permission: 'reimbursement:view', render: () => <MyReimbursementPage /> },
  { key: 'approval', label: '报销审批', permission: 'reimbursement:approve', render: () => <ExpenseApprovalPage /> },
];

export default function ExpensePage() {
  return <MergedTabs tabs={TABS} />;
}

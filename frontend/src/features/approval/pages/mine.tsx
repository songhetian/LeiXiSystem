'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import ApprovalTodoPage from './todo';
import ApprovalApprovedPage from './approved';
import ApprovalSubmissionsPage from './submissions';

/** 我的审批 = 待办 / 已办 / 我的申请（同一条个人审批流水线的三个状态） */
const TABS: MergedTab[] = [
  { key: 'todo', label: '待办审批', permission: 'approval:todo:view', render: () => <ApprovalTodoPage /> },
  { key: 'approved', label: '已办审批', permission: 'approval:todo:view', render: () => <ApprovalApprovedPage /> },
  { key: 'submissions', label: '我的申请', permission: 'approval:submitted:view', render: () => <ApprovalSubmissionsPage /> },
];

export default function ApprovalMinePage() {
  return <MergedTabs tabs={TABS} />;
}

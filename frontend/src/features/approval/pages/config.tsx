'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import ApprovalSettingsPage from './settings';
import ApprovalApproversPage from './approvers';
import ApprovalRoleWorkflowPage from './role-workflow';

/** 流程配置 = 流程设置 / 审批人 / 适用角色（同一张流程图上的三块配置） */
const TABS: MergedTab[] = [
  { key: 'workflow', label: '流程设置', permission: 'approval:workflow:manage', render: () => <ApprovalSettingsPage /> },
  { key: 'approvers', label: '审批人管理', permission: 'approval:manage', render: () => <ApprovalApproversPage /> },
  { key: 'roles', label: '流程适用角色', permission: 'approval:workflow:manage', render: () => <ApprovalRoleWorkflowPage /> },
];

export default function ApprovalConfigPage() {
  return <MergedTabs tabs={TABS} />;
}

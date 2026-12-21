'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import DepartmentsPage from './departments';
import PositionsPage from './positions';
import TagsPage from '@/features/employee/pages/tags';

/**
 * 组织与岗位 = 部门管理 / 岗位管理。
 * 这是本页唯一的 Tab 层：departments.tsx 自带的内层 Tabs 已去除（2026-12-16），
 * 否则会出现 Tab 套 Tab、且「岗位管理」同时出现在两层。
 */
const TABS: MergedTab[] = [
  { key: 'departments', label: '部门管理', permission: 'department:manage', render: () => <DepartmentsPage /> },
  { key: 'positions', label: '岗位管理', permission: 'position:manage', render: () => <PositionsPage /> },
  { key: 'tags', label: '员工标签', permission: 'employee:view', render: () => <TagsPage /> },
];

export default function OrganizationPage() {
  return <MergedTabs tabs={TABS} />;
}

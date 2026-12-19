'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import UsersPage from './users';
import RolesPage from './roles';
import PermissionsPage from './permissions';

/** 用户与权限 = 用户 / 角色 / 权限（账号 → 角色 → 权限点是一条链） */
const TABS: MergedTab[] = [
  { key: 'users', label: '用户管理', permission: 'system:user:manage', render: () => <UsersPage /> },
  { key: 'roles', label: '角色权限', permission: 'system:role:manage', render: () => <RolesPage /> },
  { key: 'permissions', label: '权限管理', permission: 'system:role:view', render: () => <PermissionsPage /> },
];

export default function SystemAccessPage() {
  return <MergedTabs tabs={TABS} />;
}

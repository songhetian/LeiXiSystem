'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import LocationsPage from '@/features/employee/pages/locations';
import LocationReviewPage from './location-review';
import PunchDevicesPage from './punch-devices';
import RemoteWorkPage from './remote-work';

/** 打卡设置 = 定位 / 定位异常审核 / 居家异地办公 / 打卡设备（围绕「在哪里打卡」的一组配置） */
const TABS: MergedTab[] = [
  { key: 'locations', label: '打卡定位', permission: 'employee:view', render: () => <LocationsPage /> },
  { key: 'location-review', label: '定位异常审核', permission: 'attendance:view', render: () => <LocationReviewPage /> },
  { key: 'remote-work', label: '居家/异地办公', permission: 'attendance:manage', render: () => <RemoteWorkPage /> },
  { key: 'devices', label: '打卡设备', permission: 'attendance:manage', render: () => <PunchDevicesPage /> },
];

export default function AttendancePunchSettingsPage() {
  return <MergedTabs tabs={TABS} />;
}

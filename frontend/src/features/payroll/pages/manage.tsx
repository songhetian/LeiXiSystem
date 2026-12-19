'use client';

import MergedTabs, { type MergedTab } from '@/components/MergedTabs';
import PayrollRunsPage from './runs';
import PayslipsPage from './payslips';
import SocialInsurancePage from './social-insurance';

/** 薪资管理 = 算薪批次 / 工资条 / 参保（算薪 → 出条 → 社保扣缴是同一条算薪链） */
const TABS: MergedTab[] = [
  { key: 'runs', label: '算薪批次', permission: 'payroll:view', render: () => <PayrollRunsPage /> },
  { key: 'payslips', label: '工资条管理', permission: 'payroll:view', render: () => <PayslipsPage /> },
  { key: 'social-insurance', label: '参保管理', permission: 'payroll:view', render: () => <SocialInsurancePage /> },
];

export default function PayrollManagePage() {
  return <MergedTabs tabs={TABS} />;
}

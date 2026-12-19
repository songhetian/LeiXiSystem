import { Suspense } from 'react';
import PayrollManagePage from '@/features/payroll/pages/manage';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PayrollManagePage />
    </Suspense>
  );
}

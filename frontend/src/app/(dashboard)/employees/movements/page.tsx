import { Suspense } from 'react';
import EmployeeMovementsPage from '@/features/employee/pages/movements';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <EmployeeMovementsPage />
    </Suspense>
  );
}

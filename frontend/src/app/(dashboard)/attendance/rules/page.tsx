import { Suspense } from 'react';
import AttendanceRulesPage from '@/features/attendance/pages/rules';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AttendanceRulesPage />
    </Suspense>
  );
}

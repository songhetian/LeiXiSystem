import { Suspense } from 'react';
import AttendanceReportsPage from '@/features/attendance/pages/reports';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AttendanceReportsPage />
    </Suspense>
  );
}

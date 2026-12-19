import { Suspense } from 'react';
import AttendanceSchedulingPage from '@/features/attendance/pages/scheduling';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AttendanceSchedulingPage />
    </Suspense>
  );
}

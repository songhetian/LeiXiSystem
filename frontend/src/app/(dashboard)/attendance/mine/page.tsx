import { Suspense } from 'react';
import MyAttendancePage from '@/features/attendance/pages/mine';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MyAttendancePage />
    </Suspense>
  );
}

import { Suspense } from 'react';
import AttendancePunchSettingsPage from '@/features/attendance/pages/punch-settings';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AttendancePunchSettingsPage />
    </Suspense>
  );
}

import { Suspense } from 'react';
import MyVacationPage from '@/features/attendance/pages/my-vacation';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MyVacationPage />
    </Suspense>
  );
}

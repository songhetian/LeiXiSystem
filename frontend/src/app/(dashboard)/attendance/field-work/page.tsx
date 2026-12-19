import { Suspense } from 'react';
import FieldWorkPage from '@/features/attendance/pages/field-work';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <FieldWorkPage />
    </Suspense>
  );
}

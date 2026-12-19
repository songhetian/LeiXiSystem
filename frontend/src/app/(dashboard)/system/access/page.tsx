import { Suspense } from 'react';
import SystemAccessPage from '@/features/system/pages/access';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SystemAccessPage />
    </Suspense>
  );
}

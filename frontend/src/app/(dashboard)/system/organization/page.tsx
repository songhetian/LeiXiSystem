import { Suspense } from 'react';
import OrganizationPage from '@/features/system/pages/organization';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <OrganizationPage />
    </Suspense>
  );
}

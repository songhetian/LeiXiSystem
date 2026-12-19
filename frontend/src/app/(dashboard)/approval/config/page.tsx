import { Suspense } from 'react';
import ApprovalConfigPage from '@/features/approval/pages/config';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ApprovalConfigPage />
    </Suspense>
  );
}

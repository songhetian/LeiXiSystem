import { Suspense } from 'react';
import ApprovalMinePage from '@/features/approval/pages/mine';

export default function Page() {
  // useSearchParams（Tab 参数）要求上层有 Suspense 边界
  return (
    <Suspense fallback={null}>
      <ApprovalMinePage />
    </Suspense>
  );
}

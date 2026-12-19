import { Suspense } from 'react';
import ExpensePage from '@/features/expense/pages/overview';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ExpensePage />
    </Suspense>
  );
}

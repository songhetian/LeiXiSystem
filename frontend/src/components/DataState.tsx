'use client';

import { ReactNode } from 'react';
import { Empty, Button, Result, Skeleton } from '@arco-design/web-react';
import LoaderDots from '@/components/LoaderDots';

export interface DataStateProps {
  loading?: boolean;
  loadingText?: string;
  /** 加载态变体：spinner（默认波点加载）/ skeleton（骨架屏） */
  loadingVariant?: 'spinner' | 'skeleton';
  /** 骨架屏行数 */
  skeletonRows?: number;
  /** 骨架屏类型：card | list | text */
  skeletonType?: 'card' | 'list' | 'text';
  isEmpty?: boolean;
  emptyText?: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
  error?: string | null;
  onRetry?: () => void;
  children: ReactNode;
}

function SkeletonCard({ rows = 3 }: { rows?: number }) {
  return (
    <div className="data-state-skeleton-card">
      <div className="data-state-skeleton-card-head">
        <Skeleton text={{ rows: 1, width: 80 }} animation />
        <Skeleton text={{ rows: 1, width: 40 }} animation />
      </div>
      <Skeleton text={{ rows, width: ['100%', '80%', '60%'] }} animation />
    </div>
  );
}

function SkeletonList({ rows = 5 }: { rows?: number }) {
  return (
    <div className="data-state-skeleton-list">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="data-state-skeleton-row">
          <Skeleton animation style={{ width: 32, height: 32, borderRadius: 6 }} />
          <div className="data-state-skeleton-row-body">
            <Skeleton text={{ rows: 1, width: '50%' }} animation />
          </div>
          <Skeleton text={{ rows: 1, width: 60 }} animation />
        </div>
      ))}
    </div>
  );
}

/** 显式变体：波点加载 */
export function DataStateLoading({ text = '加载中...' }: { text?: string }) {
  // 与非骨架加载态共用同一组件：文案、波点动画、延迟播报只维护一处，避免两套实现漂移
  return <LoaderDots text={text} />;
}

/** 显式变体：骨架屏加载 */
export function DataStateSkeleton({
  rows = 3,
  type = 'card',
  label = '加载中...',
}: {
  rows?: number;
  type?: 'card' | 'list' | 'text';
  label?: string;
}) {
  return (
    // 骨架屏同样要有可播报的加载态：只画灰块不吭声，读屏用户会以为页面卡住。
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {type === 'list' ? <SkeletonList rows={rows} /> : <SkeletonCard rows={rows} />}
    </div>
  );
}

/** 显式变体：加载失败 */
export function DataStateError({
  error,
  onRetry,
}: {
  error: string;
  onRetry?: () => void;
}) {
  return (
    // 加载失败同样需要播报，且用 assertive 让错误优先被读出
    <div role="alert" aria-live="assertive" className="data-state-block">
      <Result
        status="error"
        title="加载失败"
        subTitle={error}
        extra={onRetry ? (
          <Button type="primary" onClick={onRetry}>
            重试
          </Button>
        ) : null}
      />
    </div>
  );
}

/** 显式变体：空数据 */
export function DataStateEmpty({
  text = '暂无数据',
  actionLabel,
  onAction,
}: {
  text?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="data-state-block">
      <Empty description={text} />
      {actionLabel && onAction ? (
        <div className="data-state-empty-action">
          <Button type="primary" onClick={onAction}>
            {actionLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default function DataState({
  loading = false,
  loadingText = '加载中...',
  loadingVariant = 'spinner',
  skeletonRows = 3,
  skeletonType = 'card',
  isEmpty = false,
  emptyText = '暂无数据',
  emptyActionLabel,
  onEmptyAction,
  error = null,
  onRetry,
  children,
}: DataStateProps) {
  if (loading) {
    return loadingVariant === 'skeleton' ? (
      <DataStateSkeleton rows={skeletonRows} type={skeletonType} label={loadingText} />
    ) : (
      <DataStateLoading text={loadingText} />
    );
  }

  if (error) {
    return <DataStateError error={error} onRetry={onRetry} />;
  }

  if (isEmpty) {
    return (
      <DataStateEmpty text={emptyText} actionLabel={emptyActionLabel} onAction={onEmptyAction} />
    );
  }

  return <>{children}</>;
}

'use client';

import type { ReactNode } from 'react';

/**
 * 列表空态占位（ProTable `emptyElement` 专用）。
 * 统一为「品牌小圆点 + 一句说明」的轻量样式，替代各页零散的
 * `<span className="text-text-3">`，让配置类列表页的空态外观与全站一致。
 */
export default function TableEmpty({ children }: { children: ReactNode }) {
  return <span className="pro-empty">{children}</span>;
}

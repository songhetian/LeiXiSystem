'use client';

import type { ReactNode } from 'react';

export interface SegmentedOption {
  value: string;
  label: ReactNode;
  /** 可选的计数徽标（待处理数等），0 或未传时不显示 */
  count?: number;
}

export interface SegmentedProps {
  options: SegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  /** 无障碍名称：告诉屏幕阅读器这组开关筛的是什么 */
  ariaLabel?: string;
}

/**
 * 分段筛选（Segmented control）。
 *
 * 与页面级 Tabs 区分：Tabs 是「换一个页面」，分段是「在同一列表里筛一类数据」。
 * 用在被合并进外层 Tab 的页面里，避免出现 Tab 套 Tab。
 */
export default function Segmented({ options, value, onChange, ariaLabel = '筛选' }: SegmentedProps) {
  return (
    <div className="lx-segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            className={`lx-segmented-item ${active ? 'active' : ''}`}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
            {opt.count && opt.count > 0 ? (
              <span className="lx-segmented-count">{opt.count > 99 ? '99+' : opt.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

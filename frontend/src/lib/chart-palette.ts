'use client';

/**
 * 图表配色：从 `--lx-*` 读值给 ECharts 用（Canvas 读不到 CSS 变量）。
 *
 * 为什么放在 lib 而不是图表组件里：
 * - `design-token-hardcode` 闸门禁止 features/app/components 下出现硬编码 hex。
 *   图表的回退值只能在**唯一被认可的**位置声明——与 `lib/design-tokens.ts` 的
 *   `LIGHT_FALLBACK` 同一性质：仅用于 SSR / jsdom（读不到 computedStyle）兜底，
 *   值取自 globals.css 的浅色主题 token，**不构成第二套色值真值**；
 * - 换主题（data-theme）或换主色（data-accent，ADR-0034）时需要重新读值，
 *   否则暗色下坐标轴文字停在浅色灰、主色停在切换前的色板。
 */

import { useEffect, useState } from 'react';
import type { TrendPalette } from './dashboard-trend';

const FALLBACK: TrendPalette = {
  present: '#2e6f8e',
  late: '#f59e0b',
  leave: '#14b8a6',
  absent: '#ef4444',
  text: '#64748b',
  grid: '#e2e8f0',
  tooltipBg: '#ffffff',
  tooltipBorder: '#e2e8f0',
  tooltipText: '#0f172a',
};

function readVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function readChartPalette(): TrendPalette {
  return {
    present: readVar('--lx-primary', FALLBACK.present),
    late: readVar('--lx-warning', FALLBACK.late),
    leave: readVar('--lx-teal', FALLBACK.leave),
    absent: readVar('--lx-danger', FALLBACK.absent),
    text: readVar('--lx-text-3', FALLBACK.text),
    grid: readVar('--lx-border-1', FALLBACK.grid),
    tooltipBg: readVar('--lx-bg-card', FALLBACK.tooltipBg),
    tooltipBorder: readVar('--lx-border-1', FALLBACK.tooltipBorder),
    tooltipText: readVar('--lx-text-1', FALLBACK.tooltipText),
  };
}

/** 读当前主题的图表配色，并在 `data-theme` / `data-accent` 变化时刷新 */
export function useChartPalette(): TrendPalette {
  const [palette, setPalette] = useState<TrendPalette>(FALLBACK);

  useEffect(() => {
    setPalette(readChartPalette());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => setPalette(readChartPalette()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-accent'],
    });
    return () => observer.disconnect();
  }, []);

  return palette;
}

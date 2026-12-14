'use client';

import { useEffect, useRef, useState } from 'react';
import type { EChartsType } from 'echarts/core';
import { buildTrendOption, summarizeTrend, type TrendPoint } from '@/lib/dashboard-trend';
import { useChartPalette } from '@/lib/chart-palette';

/**
 * ECharts 堆叠柱：近 N 日出勤趋势。
 *
 * 三个刻意的实现选择：
 * 1. **按需异步加载** `echarts/core` + Bar/Grid/Tooltip/Legend + CanvasRenderer，
 *    走 tree-shaking 入口而不是 `import * as echarts from 'echarts'`：后者会把
 *    地图/关系图/3D 等全部模块打进产物（≈1MB），工作台并不需要。
 * 2. **颜色从 `--lx-*` 读值再传给 option**（chart 模块本身不写死色值），
 *    并监听 `data-theme` / `data-accent`：换暗色或换主色（ADR-0034）时图表同步，
 *    否则暗色下坐标轴文字会停在浅色的灰。
 * 3. jsdom 里 ECharts 无法初始化（没有 canvas 尺寸），所以本组件只负责「挂载/销毁」，
 *    口径与 option 全在 `lib/dashboard-trend.ts` 的纯函数里，测试不依赖真实渲染。
 *
 * 取色实现见 `lib/chart-palette.ts`（回退值只能声明在 lib 一处，组件内不得出现 hex）。
 */

export interface TrendChartProps {
  points: TrendPoint[];
  /** 容器高度（px）；面板布局决定，图表不自作主张 */
  height?: number;
  /** 无障碍描述：图表的文字摘要 */
  label?: string;
}

export default function TrendChart({ points, height = 232, label }: TrendChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const palette = useChartPalette();
  const [ready, setReady] = useState(false);

  // 挂载：异步加载 echarts 模块 → init；卸载时 dispose（KeepAlive 下页面会反复挂卸）
  useEffect(() => {
    let disposed = false;

    (async () => {
      const echarts = await import('echarts/core');
      const [{ BarChart }, { GridComponent, TooltipComponent, LegendComponent }, { CanvasRenderer }] =
        await Promise.all([
          import('echarts/charts'),
          import('echarts/components'),
          import('echarts/renderers'),
        ]);
      echarts.use([BarChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);
      if (disposed || !hostRef.current) return;
      chartRef.current = echarts.init(hostRef.current, undefined, { renderer: 'canvas' });
      setReady(true);
    })();

    return () => {
      disposed = true;
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, []);

  // 数据/配色变化：整体替换 option（true），否则旧系列在切换部门后会残留
  useEffect(() => {
    if (!ready) return;
    chartRef.current?.setOption(buildTrendOption(points, palette), true);
  }, [ready, points, palette]);

  // 容器尺寸变化（侧栏折叠、窗口缩放）→ resize
  useEffect(() => {
    if (!ready) return;
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => chartRef.current?.resize());
    observer.observe(host);
    return () => observer.disconnect();
  }, [ready]);

  const summary = summarizeTrend(points);
  const aria = label
    ? `${label}：合计 ${summary.total} 人次，出勤 ${summary.present}，迟到 ${summary.late}，请假 ${summary.leave}，缺勤 ${summary.absent}`
    : '出勤趋势图';

  return <div ref={hostRef} className="trend-canvas" style={{ height }} role="img" aria-label={aria} />;
}

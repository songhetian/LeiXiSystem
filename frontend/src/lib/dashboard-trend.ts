/**
 * 工作台「近 N 日出勤趋势」的口径与 ECharts option 构造（纯函数）。
 *
 * 为什么把 option 构造抽成纯函数：
 * 1. ECharts 在 jsdom 里跑不起来（依赖 canvas 尺寸测量），把「配色 + 数据结构 +
 *    提示文案」搬出来，测试就能直接断言「日期轴完整、四类计数正确、提示含合计」；
 * 2. 颜色不能在图表模块里写死：一律由调用方传入从 `--lx-*` 读到的值，
 *    这样换主题/换主色（ADR-0034）时图表跟着变，也不会绕过 design-token 闸门。
 */

/** 一条按日的出勤聚合（与后端 /dashboard/attendance-trend 出参同形） */
export interface TrendPoint {
  date: string;
  present: number;
  absent: number;
  late: number;
  leave: number;
}

export type TrendMetric = 'present' | 'late' | 'leave' | 'absent';

/** 堆叠顺序（自下而上）：出勤是主段贴底，异常段往上叠 */
export const TREND_SERIES: readonly { key: TrendMetric; name: string }[] = [
  { key: 'present', name: '出勤' },
  { key: 'late', name: '迟到' },
  { key: 'leave', name: '请假' },
  { key: 'absent', name: '缺勤' },
];

/** 图表取色（由调用方从 CSS token 读值后传入，禁止在图表内部写死） */
export interface TrendPalette {
  present: string;
  late: string;
  leave: string;
  absent: string;
  /** 坐标轴文字 */
  text: string;
  /** 分割线 */
  grid: string;
  /** 提示框底色/描边/文字 */
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 'YYYY-MM-DD' → 'MM-DD'（不做时区换算：后端给的就是北京业务日） */
export function shortDate(date: string): string {
  return date.length >= 10 ? date.slice(5) : date;
}

/** 'YYYY-MM-DD' → '周X'；无法解析返回空串 */
export function weekdayLabel(date: string): string {
  const t = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(t.getTime())) return '';
  return WEEKDAYS[t.getUTCDay()] ?? '';
}

/** 单日合计（四类互斥：出勤/迟到/请假/缺勤，迟到的人当天也算出勤，故合计即当日有记录人数上限） */
export function trendTotal(point: TrendPoint): number {
  return point.present + point.late + point.leave + point.absent;
}

export interface TrendSummary {
  present: number;
  late: number;
  leave: number;
  absent: number;
  /** 区间内有记录的合计（用于「共 N 人次」） */
  total: number;
  /** 出勤占比（%）：出勤 / 合计；无记录时 null（不显示 0% 免得像「全员缺勤」） */
  rate: number | null;
}

export function summarizeTrend(points: TrendPoint[]): TrendSummary {
  const sum = points.reduce(
    (acc, p) => {
      acc.present += p.present;
      acc.late += p.late;
      acc.leave += p.leave;
      acc.absent += p.absent;
      return acc;
    },
    { present: 0, late: 0, leave: 0, absent: 0 },
  );
  const total = sum.present + sum.late + sum.leave + sum.absent;
  return { ...sum, total, rate: total > 0 ? Math.round((sum.present / total) * 100) : null };
}

/**
 * 提示框的纯文本行（无障碍摘要 / 测试断言用）。
 *
 * 注意：ECharts 的 `formatter` **只接受 string / HTMLElement**，
 * 返回 `string[]` 会被当成空内容——提示框会显示成一个空白小方块（踩过）。
 * 真正给 ECharts 用的是下面的 `trendTooltipHtml`。
 */
export function trendTooltipLines(date: string, point: TrendPoint): string[] {
  const lines = [`${date} ${weekdayLabel(date)}`.trim()];
  for (const s of TREND_SERIES) lines.push(`${s.name}  ${point[s.key]}`);
  lines.push(`合计  ${trendTotal(point)}`);
  return lines;
}

/** 极简转义：日期/计数都来自自有后端，但仍不把数据当 HTML 拼 */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

/** 提示框 HTML：表头（日期 + 星期）+ 四行计数 + 合计 */
export function trendTooltipHtml(date: string, point: TrendPoint): string {
  const head = `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(
    `${date} ${weekdayLabel(date)}`.trim(),
  )}</div>`;
  const rows = TREND_SERIES.map(
    (s) =>
      `<div style="display:flex;justify-content:space-between;gap:16px;line-height:18px"><span style="opacity:.7">${s.name}</span><span>${point[s.key]}</span></div>`,
  ).join('');
  const total = `<div style="display:flex;justify-content:space-between;gap:16px;line-height:18px;margin-top:3px;padding-top:3px;border-top:1px solid rgba(128,128,128,.3)"><span style="opacity:.7">合计</span><span>${trendTotal(point)}</span></div>`;
  return head + rows + total;
}

/**
 * 日期轴刻度：30 根柱全标会挤成竖排，只标每 5 天与首尾。
 * 用函数式 `interval`（ECharts 支持）而非改数据，保证类目与柱子一一对应。
 */
export function showAxisLabel(index: number, total: number): boolean {
  if (index === 0 || index === total - 1) return true;
  return index % 5 === 0;
}

/** option 里用得到的 ECharts 结构（只声明用到的字段，避免引 echarts 类型到纯函数模块） */
export interface TrendChartOption {
  /** 索引用签名：ECharts 的 ECBasicOption 要求 index signature，结构化类型才能直接传 setOption */
  [key: string]: unknown;
  animationDuration: number;
  grid: Record<string, unknown>;
  tooltip: Record<string, unknown>;
  legend: Record<string, unknown>;
  xAxis: Record<string, unknown>;
  yAxis: Record<string, unknown>;
  series: Record<string, unknown>[];
}

/**
 * 构造 ECharts option。
 *
 * 关键取舍：
 * - 类目轴用**完整的每一天**（后端已补齐 0 值日），不能只画有数据的天 ——
 *   否则横轴相邻两根柱可能相差 3 天，「日期看着是错的」正是这么来的；
 * - tooltip 走 `trigger: 'axis'`：鼠标在那一列任意高度都能出提示，
 *   不用精确指到 8px 宽的柱子上（旧版原生 title 要指准柱子且有 1s 延迟）；
 * - 系列名与图例由 ECharts 管理，点击图例可单独隐藏某类，不需要额外代码。
 */
export function buildTrendOption(points: TrendPoint[], palette: TrendPalette): TrendChartOption {
  const dates = points.map((p) => p.date);
  const total = points.length;

  return {
    animationDuration: 260,
    grid: { left: 4, right: 4, top: 34, bottom: 0, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: palette.grid } },
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: palette.tooltipText, fontSize: 12 },
      extraCssText: 'box-shadow: var(--lx-shadow-card); border-radius: var(--lx-radius-md);',
      formatter: (params: Array<{ dataIndex: number }>) => {
        const first = params?.[0];
        const point = first ? points[first.dataIndex] : undefined;
        return point ? trendTooltipHtml(point.date, point) : '';
      },
    },
    legend: {
      top: 0,
      left: 0,
      icon: 'roundRect',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 14,
      textStyle: { color: palette.text, fontSize: 12 },
      data: TREND_SERIES.map((s) => s.name),
    },
    xAxis: {
      type: 'category',
      data: dates.map(shortDate),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: palette.grid } },
      axisLabel: {
        color: palette.text,
        fontSize: 11,
        hideOverlap: true,
        interval: (index: number) => showAxisLabel(index, total),
      },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
      axisLabel: { color: palette.text, fontSize: 11 },
    },
    series: TREND_SERIES.map((s, i) => ({
      name: s.name,
      type: 'bar',
      stack: 'day',
      barMaxWidth: 18,
      // 最上面一段加圆角，堆叠柱顶看起来才不毛糙；其余段直角与下一段相接
      itemStyle: {
        color: palette[s.key],
        borderRadius: i === TREND_SERIES.length - 1 ? [3, 3, 0, 0] : 0,
      },
      emphasis: { focus: 'series' },
      data: points.map((p) => p[s.key]),
    })),
  };
}

import {
  buildTrendOption,
  trendTooltipHtml,
  showAxisLabel,
  shortDate,
  summarizeTrend,
  trendTooltipLines,
  trendTotal,
  weekdayLabel,
  TREND_SERIES,
  type TrendPalette,
  type TrendPoint,
} from '../dashboard-trend';

const PALETTE: TrendPalette = {
  present: '#0aa',
  late: '#fa0',
  leave: '#0a0',
  absent: '#f00',
  text: '#666',
  grid: '#eee',
  tooltipBg: '#fff',
  tooltipBorder: '#ddd',
  tooltipText: '#111',
};

function point(date: string, present = 0, late = 0, leave = 0, absent = 0): TrendPoint {
  return { date, present, late, leave, absent };
}

describe('dashboard-trend — 日期与刻度', () => {
  it('shortDate 只截 MM-DD，不做时区换算', () => {
    expect(shortDate('2026-12-01')).toBe('12-01');
    expect(shortDate('bad')).toBe('bad');
  });

  it('weekdayLabel 按 UTC 解析业务日（北京 2026-12-01 是周二）', () => {
    expect(weekdayLabel('2026-12-01')).toBe('周二');
    expect(weekdayLabel('2026-12-13')).toBe('周日');
    expect(weekdayLabel('nope')).toBe('');
  });

  it('showAxisLabel 只标每 5 天与首尾（30 天才不会挤成竖排）', () => {
    expect(showAxisLabel(0, 30)).toBe(true);
    expect(showAxisLabel(29, 30)).toBe(true);
    expect(showAxisLabel(5, 30)).toBe(true);
    expect(showAxisLabel(6, 30)).toBe(false);
  });
});

describe('dashboard-trend — 汇总口径', () => {
  it('trendTotal 是四类之和', () => {
    expect(trendTotal(point('2026-12-01', 10, 1, 2, 3))).toBe(16);
  });

  it('summarizeTrend 汇总各段并给出出勤占比', () => {
    const s = summarizeTrend([
      point('2026-12-01', 10, 1, 0, 0),
      point('2026-12-02', 8, 0, 1, 1),
    ]);
    expect(s).toEqual({ present: 18, late: 1, leave: 1, absent: 1, total: 21, rate: 86 });
  });

  it('全区间无记录时 rate 为 null（不能显示 0%，那看起来像全员缺勤）', () => {
    const s = summarizeTrend([point('2026-12-01'), point('2026-12-02')]);
    expect(s.total).toBe(0);
    expect(s.rate).toBeNull();
  });
});

describe('dashboard-trend — 提示框文案', () => {
  it('纯文本行含日期、星期、四类计数与合计（无障碍摘要用）', () => {
    expect(trendTooltipLines('2026-12-01', point('2026-12-01', 12, 1, 2, 0))).toEqual([
      '2026-12-01 周二',
      '出勤  12',
      '迟到  1',
      '请假  2',
      '缺勤  0',
      '合计  15',
    ]);
  });

  /**
   * ECharts 的 formatter 只接受 string / HTMLElement：曾返回 string[]，
   * 提示框就变成一个空白小方块（"移上去什么都不显示"正是这个原因）。
   */
  it('给 ECharts 的是 HTML 字符串（含表头、四行计数与合计）', () => {
    const html = trendTooltipHtml('2026-12-01', point('2026-12-01', 12, 1, 2, 0));
    expect(typeof html).toBe('string');
    expect(html).toContain('2026-12-01 周二');
    expect(html).toContain('出勤');
    expect(html).toContain('>12<');
    expect(html).toContain('合计');
    expect(html).toContain('>15<');
  });

  it('提示框不对数据做 HTML 透传（日期里的尖括号被转义）', () => {
    const html = trendTooltipHtml('<img src=x>', point('2026-12-01', 1));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});

describe('dashboard-trend — ECharts option', () => {
  const points = [
    point('2026-11-15', 5, 0, 0, 0),
    point('2026-11-16'),
    point('2026-11-17', 3, 1, 0, 0),
  ];

  it('类目轴是完整的每一天（0 值日也占位），不是只画有数据的天', () => {
    const option = buildTrendOption(points, PALETTE);
    expect(option.xAxis.data).toEqual(['11-15', '11-16', '11-17']);
  });

  it('四个堆叠系列按「出勤→迟到→请假→缺勤」叠在同一天，颜色取传入的 token 值', () => {
    const option = buildTrendOption(points, PALETTE);
    expect(option.series.map((s) => s.name)).toEqual(['出勤', '迟到', '请假', '缺勤']);
    expect(option.series.every((s) => s.stack === 'day')).toBe(true);
    expect((option.series[0].itemStyle as { color: string }).color).toBe(PALETTE.present);
    // 最上面一段才有圆角
    expect((option.series[3].itemStyle as { borderRadius: number[] }).borderRadius).toEqual([3, 3, 0, 0]);
    expect((option.series[0].itemStyle as { borderRadius: number }).borderRadius).toBe(0);
  });

  it('tooltip 走 axis 触发（悬停整列即出提示，不用指准 8px 的柱子）', () => {
    const option = buildTrendOption(points, PALETTE);
    expect(option.tooltip.trigger).toBe('axis');
    const formatter = option.tooltip.formatter as (p: Array<{ dataIndex: number }>) => string;
    // ECharts 传进来的是当列所有系列；取首个 dataIndex 映射回原始点
    expect(formatter([{ dataIndex: 2 }])).toContain('>4<');
    expect(formatter([{ dataIndex: 1 }])).toContain('>0<');
    // 空参数必须返回空串，不能返回数组（数组会被 ECharts 当空内容）
    expect(formatter([])).toBe('');
  });

  it('图例与系列同源，点击即可隐藏某一类', () => {
    const option = buildTrendOption(points, PALETTE);
    expect(option.legend.data).toEqual(TREND_SERIES.map((s) => s.name));
  });

  it('空数据也能构造出 option（不抛错，交给 EmptyState 处理「暂无数据」）', () => {
    const option = buildTrendOption([], PALETTE);
    expect(option.xAxis.data).toEqual([]);
    expect(option.series).toHaveLength(4);
  });

  it('formatter 越界/空参数返回空串，不抛错', () => {
    const option = buildTrendOption(points, PALETTE);
    const formatter = option.tooltip.formatter as (p: Array<{ dataIndex: number }>) => string;
    expect(formatter([{ dataIndex: 99 }])).toBe('');
    expect(formatter(undefined as any)).toBe('');
    expect(formatter([{ dataIndex: -1 }])).toBe('');
  });

  it('weekdayLabel 非法日期返回空串；shortDate 超短串原样返回', () => {
    expect(weekdayLabel('2026-99-99')).toBe('');
    expect(weekdayLabel('')).toBe('');
    expect(shortDate('')).toBe('');
    expect(shortDate('12-01')).toBe('12-01');
  });

  it('summarizeTrend 空数组返回全 0 与 rate=null', () => {
    expect(summarizeTrend([])).toEqual({
      present: 0,
      late: 0,
      leave: 0,
      absent: 0,
      total: 0,
      rate: null,
    });
  });
});

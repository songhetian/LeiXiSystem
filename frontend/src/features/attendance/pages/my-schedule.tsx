'use client';

import { useState, useMemo, useCallback } from 'react';
import { Button, Typography } from '@arco-design/web-react';
import { IconLeft, IconRight } from '@arco-design/web-react/icon';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import { attendanceApi, type Schedule, type Shift } from '@/services/attendance';
import { useCachedData } from '@/hooks/use-cached-data';
import { formatDate as formatDateTz, getTzParts } from '@/lib/format';

const { Text } = Typography;

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

function pad2(n: number) {
  return n < 10 ? `0${n}` : String(n);
}
function formatDate(y: number, m0: number, d: number) {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}
/** 月份天数 / 当月 1 日是星期几：用 UTC 构造再取，避免宿主机时区与夏令时干扰 */
function getDaysInMonth(y: number, m0: number) {
  return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
}
function getFirstWeekday(y: number, m0: number) {
  return new Date(Date.UTC(y, m0, 1)).getUTCDay();
}
function dateOnly(s?: string): string {
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // 时间戳按全站展示口径（北京时间）折算成日期，不用宿主机本地时区
  return formatDateTz(s, 'YYYY-MM-DD', s);
}

const DEFAULT_COLOR = 'var(--lx-primary-weak)';
/** 后端 /schedules/my 的 pageSize 上限 */
const MY_PAGE_SIZE = 400;

/** 班次时长（分钟）：按 HH:mm 计算，跨夜班次（结束早于开始）按 +24h 处理 */
function shiftMinutes(shift?: Shift): number {
  if (!shift) return 0;
  const parse = (t?: string) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  };
  const start = parse(shift.startTime);
  const end = parse(shift.endTime);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return end >= start ? end - start : end + 24 * 60 - start;
}

export default function MySchedulePage() {
  // 「今天」按北京时间判定：在非 +08 时区的机器上，月初/月末会开错月份，
  // 「今天」也会标到隔壁那天
  const today = useMemo(() => getTzParts(new Date()), []);
  const todayYear = Number(today.Y);
  const todayMonth0 = Number(today.M) - 1;
  const todayDateStr = formatDate(todayYear, todayMonth0, Number(today.D));

  const [viewYear, setViewYear] = useState(todayYear);
  const [viewMonth, setViewMonth] = useState(todayMonth0);

  const daysInMonth = getDaysInMonth(viewYear, viewMonth);
  const monthStart = formatDate(viewYear, viewMonth, 1);
  const monthEnd = formatDate(viewYear, viewMonth, daysInMonth);

  // SWR 缓存：cacheKey 含月份区间，切月/回到本月即重新订阅
  const cacheKey = `attendance:my-schedule:${monthStart}:${monthEnd}`;
  const { data: list, loading, error, revalidate } = useCachedData<Schedule[]>(
    cacheKey,
    async () => {
      // 后端 /schedules/my 的 pageSize 上限是 400，超过单页时循环拉全量，
      // 否则当月排班只显示前 400 条（多班次/补排场景会被静默截断）
      const rows: Schedule[] = [];
      let page = 1;
      while (true) {
        const res = await attendanceApi.getMyScheduleList({
          startDate: monthStart,
          endDate: monthEnd,
          page,
          pageSize: MY_PAGE_SIZE,
        });
        if (res.code !== 0) throw new Error(res.message || '排班加载失败');
        const pageList = res.data?.list ?? [];
        rows.push(...pageList);
        const total = res.data?.total ?? 0;
        if (pageList.length === 0 || rows.length >= total) break;
        page += 1;
      }
      return rows;
    },
    { staleTime: 30_000 },
  );
  const schedules = list ?? [];

  const byDate = useMemo(() => {
    const m = new Map<string, Shift | undefined>();
    schedules.forEach((s) => {
      if (!s || !s.workDate) return;
      m.set(dateOnly(s.workDate), s.shift);
    });
    return m;
  }, [schedules]);

  const goPrev = useCallback(() => {
    // 年份/月份是两个独立 state：不能在 setViewMonth 的 updater 里再 setViewYear
    // （StrictMode 下 updater 会被调用两次，年份会连减两次）
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear(viewYear - 1);
    } else {
      setViewMonth(viewMonth - 1);
    }
  }, [viewMonth, viewYear]);
  const goNext = useCallback(() => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear(viewYear + 1);
    } else {
      setViewMonth(viewMonth + 1);
    }
  }, [viewMonth, viewYear]);

  const shiftSet = new Map<number, Shift>();
  schedules.forEach((s) => {
    if (s.shift) shiftSet.set(s.shift.id, s.shift);
  });
  const distinctShifts = Array.from(shiftSet.values());

  // 本月概览：排班天数 / 总工时（按班次时段累加）/ 休息日
  const monthStats = useMemo(() => {
    const counted = new Set<string>();
    let minutes = 0;
    schedules.forEach((s) => {
      if (!s?.workDate) return;
      const d = dateOnly(s.workDate);
      if (!d || counted.has(d)) return;
      counted.add(d);
      minutes += shiftMinutes(s.shift);
    });
    return { days: counted.size, hours: Math.round((minutes / 60) * 10) / 10 };
  }, [schedules]);
  const restDays = Math.max(0, daysInMonth - monthStats.days);
  // 只有停留在本月时「今日班次」才有意义（翻到别的月份时 byDate 里没有今天的排班）
  const isCurrentMonth = viewYear === todayYear && viewMonth === todayMonth0;
  const todayShift = isCurrentMonth ? byDate.get(todayDateStr) : undefined;

  return (
    <PageContainer >
      <div className="my-schedule-toolbar mb-3">
        <div className="my-schedule-toolbar-group">
          <Button icon={<IconLeft />} onClick={goPrev} disabled={loading} aria-label="上一月" />
          <Text bold className="my-schedule-month">
            {viewYear} 年 {viewMonth + 1} 月
          </Text>
          <Button icon={<IconRight />} onClick={goNext} disabled={loading} aria-label="下一月" />
          <Button
            onClick={() => {
              setViewYear(todayYear);
              setViewMonth(todayMonth0);
            }}
            disabled={loading || isCurrentMonth}
          >
            回到本月
          </Button>
        </div>
        {distinctShifts.length > 0 && (
          <div className="my-schedule-legend">
            {distinctShifts.map((s) => (
              <span key={s.id} className="my-schedule-legend-item">
                <span
                  className="my-schedule-legend-dot"
                  style={{ background: s.color || DEFAULT_COLOR }}
                  aria-hidden="true"
                />
                <span>
                  {s.name} {s.startTime}-{s.endTime}
                </span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="my-schedule-stats mb-3">
        <div className="my-schedule-stat">
          <span className="my-schedule-stat-label">本月排班</span>
          <span className="my-schedule-stat-value lx-num">
            {monthStats.days}
            <i>天</i>
          </span>
        </div>
        <div className="my-schedule-stat">
          <span className="my-schedule-stat-label">本月工时</span>
          <span className="my-schedule-stat-value lx-num">
            {monthStats.hours}
            <i>小时</i>
          </span>
        </div>
        <div className="my-schedule-stat">
          <span className="my-schedule-stat-label">休息日</span>
          <span className="my-schedule-stat-value lx-num">
            {restDays}
            <i>天</i>
          </span>
        </div>
        <div className="my-schedule-stat my-schedule-stat--today">
          <span className="my-schedule-stat-label">今日班次</span>
          <span className="my-schedule-stat-value my-schedule-stat-value--text">
            {isCurrentMonth ? (todayShift ? todayShift.name : '休息') : '—'}
            {todayShift && (
              <i>
                {todayShift.startTime}-{todayShift.endTime}
              </i>
            )}
          </span>
        </div>
      </div>

      <div className="pro-card my-schedule-card">
        {/*
          不要用 isEmpty 换掉整个日历：本月没有任何排班时，用户恰恰最需要看到
          "这个月的格子是空的"（比如确认自己确实没被排班），而空状态会把日历
          整块换成一行"本月暂无排班"，看着像页面坏了。空提示放到日历下方。
        */}
        <DataState loading={loading} error={error} onRetry={revalidate}>
          <div className="my-schedule-grid">
            {WEEKDAY_LABELS.map((w, idx) => (
              <div
                key={w}
                className={`my-schedule-weekday${idx === 0 || idx === 6 ? ' my-schedule-weekday--weekend' : ''}`}
              >
                {w}
              </div>
            ))}
            {Array.from({ length: getFirstWeekday(viewYear, viewMonth) }).map((_, i) => (
              <div key={`pad_${i}`} className="my-schedule-pad" />
            ))}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const dateStr = formatDate(viewYear, viewMonth, day);
              const shift = byDate.get(dateStr);
              const isToday = dateStr === todayDateStr;
              const weekday = (getFirstWeekday(viewYear, viewMonth) + i) % 7;
              const isWeekend = weekday === 0 || weekday === 6;
              return (
                <div
                  key={dateStr}
                  className={[
                    'my-schedule-day',
                    isWeekend ? 'my-schedule-day--weekend' : '',
                    isToday ? 'my-schedule-day--today' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <div className="my-schedule-day-head">
                    <span className="my-schedule-day-num">{day}</span>
                    {isToday && <span className="my-schedule-today-tag">今天</span>}
                  </div>
                  {shift && (
                    <div className="my-schedule-shift">
                      <span
                        className="my-schedule-shift-bar"
                        style={{ background: shift.color || DEFAULT_COLOR }}
                        aria-hidden="true"
                      />
                      <div className="my-schedule-shift-body">
                        <span className="my-schedule-shift-name">{shift.name}</span>
                        <span className="my-schedule-shift-time">
                          {shift.startTime}-{shift.endTime}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </DataState>
        {!loading && !error && schedules.length === 0 && (
          <div className="my-schedule-empty text-text-3 text-sm">本月暂无排班</div>
        )}
      </div>
    </PageContainer>
  );
}
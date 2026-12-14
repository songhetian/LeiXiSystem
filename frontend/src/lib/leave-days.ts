const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n: number) => String(n).padStart(2, '0');
import { formatDate } from '@/lib/format';

/**
 * 归一日历日期为 `YYYY-MM-DD`，容忍后端返回的完整 datetime 串
 * （如 `2026-08-10T00:00:00.000Z`）；空值或无法解析时返回空串。
 */
export function toDateOnly(s?: string): string {
  if (!s) return '';
  const t = formatDate(s);
  if (DATE_RE.test(t)) return t;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 将一条请假的起止日期展开为逐日 `${employeeId}_${YYYY-MM-DD}` 键列表，
 * 供排班日历按 `员工_日期` 匹配请假标记。兼容 datetime 串输入。
 */
export function leaveDateKeys(
  employeeId: number,
  startDate?: string,
  endDate?: string,
): string[] {
  const start = toDateOnly(startDate);
  const end = toDateOnly(endDate);
  if (!start || !end || start > end) return [];
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const last = new Date(ey, em - 1, ed);
  const keys: string[] = [];
  while (cur.getTime() <= last.getTime()) {
    keys.push(`${employeeId}_${cur.getFullYear()}-${pad(cur.getMonth() + 1)}-${pad(cur.getDate())}`);
    cur.setDate(cur.getDate() + 1);
  }
  return keys;
}

/**
 * 「整天被假占满」的日期键（比 leaveDateKeys 严格）：只有这些天不允许排班。
 *
 * 为什么需要区分：请假可以是**半天**（`days = 0.5`，如"上午请假下午上班"）。
 * 之前排班日历把所有请假日都当成不能排班 —— 半天假的人当天排不上班，
 * 打卡时 PunchService 查不到排班，迟到早退判定直接失效（漏排比错排更难发现）。
 *
 * 判定规则（保守取"整段被覆盖"）：
 *   - 请假天数 >= 这段日历天数 → 每天都算整天假，占满，禁止排班
 *   - 否则（含半天/部分天）→ 不占用，允许排班（宁可放行也不漏排）
 *
 * 跨多天且含半天的请假无法从前端字段判断是哪半天，按不占用处理。
 */
export function fullDayLeaveKeys(leave: {
  employeeId: number;
  startDate?: string;
  endDate?: string;
  days?: number | null;
}): string[] {
  const all = leaveDateKeys(leave.employeeId, leave.startDate, leave.endDate);
  if (all.length === 0) return [];
  const days = Number(leave.days ?? 0);
  if (!Number.isFinite(days)) return [];
  // 请假天数达到日历天数 → 整天占满
  return days >= all.length ? all : [];
}

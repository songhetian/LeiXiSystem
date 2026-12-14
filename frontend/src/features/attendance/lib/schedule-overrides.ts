/**
 * 排班日历的乐观值（overrides）与服务端数据的对齐。
 *
 * 为什么单独抽出来：原来每次刷新成功都 `setOverrides({})` —— 把**整张表的**
 * 本地写入一起丢掉。连续快速点格子时会出现肉眼可见的"闪回"：
 *
 *   t=0    点 A（写入成功，overrides={A}）
 *   t=800  A 的防抖刷新发出请求（这是 A 的刷新，不包含后面点的 B）
 *   t=900  点 B（写入成功，overrides={A,B}）
 *   t=1000 A 的刷新响应返回 → setOverrides({}) → B 从日历上消失
 *   t=1750 B 自己的刷新才回来 → B 重新出现
 *
 * 用户看到的就是「明明保存成功，格子却空了一下」。正确做法是**按 key 判定**：
 * 服务端这次返回的数据已经能解释这条记录时，才丢掉这条乐观值。
 */

/** key = `${employeeId}_${workDate}`；null 表示"这条已被删除" */
export type ScheduleOverrides = Record<string, unknown | null>;

/**
 * 用服务端本次返回的 key 集合裁剪乐观值。
 *
 * @param overrides 当前乐观值
 * @param serverKeys 本次服务端数据里实际存在的 (员工, 日期) 键
 * @returns 仍需保留的乐观值
 */
export function pruneOverrides(
  overrides: ScheduleOverrides,
  serverKeys: Set<string>,
): ScheduleOverrides {
  const next: ScheduleOverrides = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) {
      // 我删掉了它：服务端这次已经查不到 → 删除已生效，乐观值可以丢
      // 服务端仍能查到 → 删除还没落库/被回滚，乐观值必须保留，否则格子会"复活"
      if (serverKeys.has(key)) next[key] = value;
      continue;
    }
    // 我写入/改成了它：服务端已有这条记录 → 以服务端为准（也包含别人改的结果）
    // 服务端还没有 → 写入尚未被这次查询看到，保留乐观值
    if (!serverKeys.has(key)) next[key] = value;
  }
  return next;
}

/** 从排班列表构造 (员工, 日期) 键集合 */
export function scheduleKeys(
  schedules: { employeeId: number; workDate: string }[],
  toDateKey: (workDate: string) => string,
): Set<string> {
  const keys = new Set<string>();
  for (const s of schedules) {
    if (!s || !s.workDate) continue;
    keys.add(`${s.employeeId}_${toDateKey(s.workDate)}`);
  }
  return keys;
}

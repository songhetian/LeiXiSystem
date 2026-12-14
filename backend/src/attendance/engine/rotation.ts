// S26 · 排班轮转（domain 纯函数，零框架依赖）
//
// 依据钉钉「排班周期」：一个考勤组可以按「早班 → 中班 → 晚班」循环轮转，
// 设好周期天数后一键生成整月排班。本系统原先只能给整组排**同一个**班次，
// 三班倒的门店/客服线只能逐人手工排，一个月上千条，实际不会有人这么做。

export interface RotationPlan {
  /** 轮转班次序列，按周期依次取用 */
  shiftIds: readonly number[];
  /** 周期天数：几天一个循环；缺省等于序列长度 */
  cycleDays?: number;
}

/**
 * 取「第 dayIndex 天」应该排哪个班次。
 *
 * - 序列为空 → null（调用方回落到组默认班次，不猜测）
 * - 周期天数 ≤ 0 / 缺省 → 视为序列长度，即标准轮转
 * - 周期天数 > 序列长度 → 周期内超出的那几天沿用序列最后一个班次
 *   （例如 [早,晚] 配 3 天周期 = 早、晚、晚 循环），而不是回到第一个
 *   —— 回到第一个会让「周末固定晚班」这类真实诉求无法表达。
 */
export function resolveRotationShift(plan: RotationPlan | null | undefined, dayIndex: number): number | null {
  const shiftIds = (plan?.shiftIds ?? []).filter(
    (id) => Number.isInteger(id) && Number(id) > 0,
  );
  if (!shiftIds.length) return null;

  const cycleDays = Math.floor(Number(plan?.cycleDays ?? shiftIds.length));
  const cycle = cycleDays > 0 ? cycleDays : shiftIds.length;
  const index = Math.max(0, Math.floor(Number(dayIndex) || 0)) % cycle;
  return shiftIds[Math.min(index, shiftIds.length - 1)] ?? null;
}

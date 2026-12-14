// S10 · 算薪引擎（domain 纯函数，零框架依赖）
// 依据：CONTEXT.md 业务规则、spec 2.3、prototypes/engine-demo.mjs 验证结论
// 规则 A1：小时基数 = 基本工资 ÷ 21.75 ÷ 8
// 规则：加班平日1.5/休息日2/法定3倍
// 规则：缺勤扣款 = 基本工资 ÷ 当月应出勤天数 × 缺勤天数
// 规则：全勤奖 = 无迟到/无早退/无缺勤/无请假（有薪假除外）
// 规则：迟到/早退按次扣款
// 规则：餐补按出勤天数；社保按员工参保记录注入（未参保不扣，见 social-insurance.ts）

import { toCents, fromCents, sumCents, round2 } from '../../common/money.util';

/** 绩效等级（与 performance/engine/score.ts 的 Rating 同值域，此处本地声明避免跨域模块依赖） */
export type PerformanceRating = 'S' | 'A' | 'B' | 'C' | 'D';

/** 绩效等级 → 奖金系数（ADR-0032）：S1.5 / A1.2 / B1.0 / C0.7 / D0.4 */
export const RATING_BONUS_COEFFICIENT: Record<PerformanceRating, number> = {
  S: 1.5,
  A: 1.2,
  B: 1.0,
  C: 0.7,
  D: 0.4,
};

/** 无有效等级返回 0（不发绩效奖），避免未评级员工也拿满额 */
export function performanceBonusForRating(base: number, rating: unknown): number {
  if (typeof rating !== 'string' || !(rating in RATING_BONUS_COEFFICIENT)) return 0;
  return round2(base * RATING_BONUS_COEFFICIENT[rating as PerformanceRating]);
}

export interface EmployeePayrollInput {
  name: string;
  basicSalary: number;
  /** 员工当期绩效等级（由 service 从绩效周期读取注入；引擎不碰库） */
  performanceRating?: PerformanceRating | string | null;
}

export interface OvertimeHours {
  weekday: number;
  weekend: number;
  holiday: number;
}

export interface AttendanceSnapshot {
  workDays: number;
  scheduledDays: number;
  absentDays: number;
  lateCount: number;
  earlyCount: number;
  noLeave: boolean;
  overtimeHours: OvertimeHours;
  /**
   * 社保个人承担合计（元，正数，落为负项「社保代扣」）。
   * 由社保引擎按员工的参保方案（险种比例 × 缴费基数，夹上下限）算出；
   * 缺省 = 未参保 → 不产生社保项（此前是一刀切固定扣 500，没参保的人也被扣）。
   */
  socialInsurance?: number;
}

export interface PayrollConfig {
  fullAttendanceBonus: number;
  mealAllowancePerDay: number;
  lateDeductionPerTime?: number;
  earlyDeductionPerTime?: number;
  /** 绩效奖金基准（元）；缺省/为 0 时不产生绩效奖金项（默认关闭） */
  performanceBonusBase?: number;
}

export interface PayrollItem {
  code: string;
  name: string;
  amount: number;
}

export interface PayrollResult {
  employee: string;
  items: PayrollItem[];
  total: number;
}

// ===== 金额一律走 common/money.util 的定点工具（整数分运算）=====
// 算薪与报销共用同一套口径，避免跨模块各自实现导致对账口径漂移。

/**
 * 算薪对账断言：所有明细的定点累加必须等于批次总额。
 * 不相等说明累加点出现浮点漂移或明细漏项，直接抛错阻断写库。
 */
export function assertPayrollBalanced(itemAmounts: number[], total: number): void {
  const itemsCents = sumCents(itemAmounts);
  const totalCents = toCents(total);
  if (itemsCents !== totalCents) {
    throw new Error(
      `算薪对账失败：明细定点累加 ${fromCents(itemsCents)} ≠ 批次合计 ${fromCents(totalCents)}`,
    );
  }
}

export function calculatePayroll(
  emp: EmployeePayrollInput,
  snapshot: AttendanceSnapshot,
  cfg: PayrollConfig,
): PayrollResult {
  const items: PayrollItem[] = [];
  const hourly = emp.basicSalary / 21.75 / 8;

  items.push({ code: 'base', name: '基本工资', amount: round2(emp.basicSalary) });

  const ot = snapshot.overtimeHours;
  const otAmount = ot.weekday * hourly * 1.5 + ot.weekend * hourly * 2 + ot.holiday * hourly * 3;
  if (otAmount > 0) {
    items.push({ code: 'overtime', name: '加班费', amount: round2(otAmount) });
  }

  if (snapshot.absentDays > 0) {
    const deduct = (emp.basicSalary / snapshot.scheduledDays) * snapshot.absentDays;
    items.push({ code: 'absent', name: '缺勤扣款', amount: round2(-deduct) });
  }

  if (cfg.lateDeductionPerTime && snapshot.lateCount > 0) {
    const deduct = cfg.lateDeductionPerTime * snapshot.lateCount;
    items.push({ code: 'lateDeduct', name: '迟到扣款', amount: round2(-deduct) });
  }

  if (cfg.earlyDeductionPerTime && snapshot.earlyCount > 0) {
    const deduct = cfg.earlyDeductionPerTime * snapshot.earlyCount;
    items.push({ code: 'earlyDeduct', name: '早退扣款', amount: round2(-deduct) });
  }

  const fullAttendance =
    snapshot.lateCount === 0 &&
    snapshot.earlyCount === 0 &&
    snapshot.absentDays === 0 &&
    snapshot.noLeave;
  if (fullAttendance && cfg.fullAttendanceBonus > 0) {
    items.push({ code: 'bonus', name: '全勤奖', amount: round2(cfg.fullAttendanceBonus) });
  }

  // 绩效奖金（ADR-0032）：基准 × 等级系数，默认关闭；无有效等级不发
  const perfBonus = performanceBonusForRating(cfg.performanceBonusBase ?? 0, emp.performanceRating);
  if (perfBonus > 0) {
    items.push({ code: 'performanceBonus', name: '绩效奖金', amount: perfBonus });
  }

  if (cfg.mealAllowancePerDay > 0 && snapshot.workDays > 0) {
    items.push({
      code: 'meal',
      name: '餐补',
      amount: round2(snapshot.workDays * cfg.mealAllowancePerDay),
    });
  }

  // 社保按员工参保情况注入：金额由社保引擎算出（个人承担合计），
  // 未参保（缺省/0）不产生社保项 —— 有的人有五险、有的人没有
  if (snapshot.socialInsurance != null && snapshot.socialInsurance > 0) {
    items.push({ code: 'social', name: '社保代扣', amount: round2(-snapshot.socialInsurance) });
  }

  // 合计走定点累加，保证 total 恒等于明细的定点累加（写库对账的前提）
  const total = fromCents(sumCents(items.map((i) => i.amount)));
  return { employee: emp.name, items, total };
}

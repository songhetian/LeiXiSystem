// S25 · 异常规则命中（domain 纯函数，零框架依赖）
//
// 背景：`AttendanceExceptionRule` 表与异常记录表早已存在，前端也能配规则，
// 但日报/月报从未读取 —— 规则「配了不生效」，异常列表永远只能人工补录。
// 这里把「某天某人的日报事实 + 启用中的规则」映射为应生成的异常记录，
// 由 attendance-daily.service 在重算后落库（幂等，按 员工+日期+类型 去重）。

/** 自动生成标记：清理过期异常时只删带此前缀的行，人工补录的绝不动 */
export const AUTO_EXCEPTION_PREFIX = '[自动]';

/** 规则类型（与日报事实对应） */
export type ExceptionType =
  | 'late'
  | 'early'
  | 'absent'
  | 'missing_punch'
  | 'missing_in'
  | 'missing_out'
  | 'serious_late'
  | 'absent_late';

export const EXCEPTION_TYPE_LABELS: Record<string, string> = {
  late: '迟到',
  early: '早退',
  absent: '缺勤',
  missing_punch: '缺卡',
  // 钉钉把缺卡拆两个方向：补卡单据按方向审批，扣款也按方向区分责任
  missing_in: '上班缺卡',
  missing_out: '下班缺卡',
  // 迟到分级：严重迟到/旷工迟到各自可配独立扣款规则
  serious_late: '严重迟到',
  absent_late: '旷工迟到',
};

export interface ExceptionRuleLike {
  id: number;
  name: string;
  type: string;
  departmentId: number | null;
  threshold: number;
  thresholdMax: number | null;
  autoResolve: boolean;
  autoResolveType: string | null;
  deductMinutes: number;
  status: string;
  sortOrder: number;
}

/** 日报事实（判定所需的最小集） */
export interface DailyExceptionFact {
  employeeId: number;
  /** 员工所属部门：规则可按部门限定，null 视为全局规则 */
  departmentId: number | null;
  /** 业务日 YYYY-MM-DD */
  workDate: string;
  status: string;
  lateMinutes: number;
  earlyMinutes: number;
  punchCount: number;
  /** 迟到分级（late-level.ts）：严重/旷工迟到规则据此命中 */
  lateLevel?: string;
  /** 缺卡方向（late-level.ts）：上班缺卡 / 下班缺卡规则据此命中 */
  missingIn?: boolean;
  missingOut?: boolean;
}

export interface MatchedException {
  employeeId: number;
  workDate: string;
  type: ExceptionType;
  description: string;
  status: 'pending' | 'resolved';
  resolveType: string | null;
  deductMinutes: number;
}

/** 该事实在某类型下的「偏差量」（分钟/次数），无偏差返回 null */
function deviationOf(fact: DailyExceptionFact, type: ExceptionType): number | null {
  switch (type) {
    case 'late':
      return fact.lateMinutes > 0 ? fact.lateMinutes : null;
    case 'early':
      return fact.earlyMinutes > 0 ? fact.earlyMinutes : null;
    case 'absent':
      // 缺勤按「天」计，偏差量恒为 1；是否缺勤看状态
      return fact.status === 'absent' ? 1 : null;
    case 'missing_punch':
      // 只打了一次卡 = 缺上班卡或下班卡之一（打两次以上才可能完整出勤）
      return fact.punchCount === 1 ? 1 : null;
    case 'missing_in':
      return fact.missingIn ? 1 : null;
    case 'missing_out':
      return fact.missingOut ? 1 : null;
    case 'serious_late':
      // 旷工迟到必然也满足「严重迟到」的分钟数，故按分钟判定而不看分级标签，
      // 这样把旷工阈值调大后，原本的旷工迟到会自然回落到严重迟到规则。
      return fact.lateMinutes > 0 && fact.lateLevel !== 'normal' && fact.lateLevel !== undefined
        ? fact.lateMinutes
        : null;
    case 'absent_late':
      return fact.lateLevel === 'absent_late' ? fact.lateMinutes : null;
    default:
      return null;
  }
}

function inRange(value: number, rule: ExceptionRuleLike): boolean {
  const min = Number(rule.threshold ?? 0);
  if (value < min) return false;
  if (rule.thresholdMax === null || rule.thresholdMax === undefined) return true;
  return value <= rule.thresholdMax;
}

/** 规则是否适用于该员工（全局规则 or 同部门） */
function appliesTo(rule: ExceptionRuleLike, fact: DailyExceptionFact): boolean {
  if (rule.status !== 'enabled') return false;
  if (rule.departmentId === null || rule.departmentId === undefined) return true;
  return fact.departmentId !== null && rule.departmentId === fact.departmentId;
}

function describe(type: ExceptionType, value: number, rule: ExceptionRuleLike): string {
  const label = EXCEPTION_TYPE_LABELS[type] ?? type;
  let detail = '一次';
  if (type === 'late' || type === 'early' || type === 'serious_late' || type === 'absent_late') {
    detail = `${value} 分钟`;
  } else if (type === 'absent') {
    detail = '全天';
  }
  return `${AUTO_EXCEPTION_PREFIX} ${label} ${detail}（规则：${rule.name}）`;
}

/**
 * 互斥分组：同一件事只能按**最具体**的一条规则生成异常，其余低优先级类型跳过。
 *
 * 为什么必须互斥：一次 90 分钟的迟到同时满足「迟到」「严重迟到」「旷工迟到」三条规则，
 * 若三条都落库，一次迟到会被扣三次款；缺卡同理（缺上班卡也满足「缺卡」）。
 * 组内按优先级从高到低排列，命中高优先级后低优先级不再生成。
 */
const EXCLUSIVE_GROUPS: readonly (readonly ExceptionType[])[] = [
  ['absent_late', 'serious_late', 'late'],
  ['missing_in', 'missing_out', 'missing_punch'],
];

/**
 * 命中规则 → 应生成的异常记录。
 *
 * 同一类型只取 **sortOrder 最小的一条命中规则**：多条规则重叠时（例如
 * 「迟到 1–30 分钟扣 10 分钟」与「迟到 1 分钟以上扣 20 分钟」）若全部落库，
 * 一次迟到会生成两条异常并被重复扣款。排序口径与列表页一致（sortOrder, id）。
 */
export function matchExceptions(
  fact: DailyExceptionFact,
  rules: readonly ExceptionRuleLike[],
): MatchedException[] {
  const ordered = [...rules].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const picked = new Map<ExceptionType, ExceptionRuleLike>();

  for (const rule of ordered) {
    const type = rule.type as ExceptionType;
    if (!EXCEPTION_TYPE_LABELS[type]) continue;
    if (picked.has(type)) continue;
    if (!appliesTo(rule, fact)) continue;
    const value = deviationOf(fact, type);
    if (value === null || !inRange(value, rule)) continue;
    picked.set(type, rule);
  }

  const result: MatchedException[] = [];
  for (const group of EXCLUSIVE_GROUPS) {
    const hit = group.find((type) => picked.has(type));
    if (!hit) continue;
    for (const type of group) {
      if (type !== hit) picked.delete(type);
    }
  }

  for (const [type, rule] of picked) {
    const value = deviationOf(fact, type)!;
    result.push({
      employeeId: fact.employeeId,
      workDate: fact.workDate,
      type,
      description: describe(type, value, rule),
      // autoResolve=「命中即视为已处理」，用于免打扰类规则（如 5 分钟内迟到不追）
      status: rule.autoResolve ? 'resolved' : 'pending',
      resolveType: rule.autoResolve ? rule.autoResolveType ?? 'auto' : null,
      deductMinutes: Math.max(0, Number(rule.deductMinutes ?? 0)),
    });
  }
  return result;
}

/** 异常记录去重键：员工 + 业务日 + 类型 */
export function exceptionKey(employeeId: number, workDate: string, type: string): string {
  return `${employeeId}:${workDate}:${type}`;
}

// 加班补偿规则解析器（ADR-0044）
//
// 三级配置：员工规则 → 所属部门（沿 parentId 向上取最近非空字段）→ 全局考勤设置。
// 继承是「字段级」而非整行覆盖：员工只覆盖了倍率时，补偿策略仍可继承部门/全局。
// 纯函数 + 批量上下文加载，方便算薪一次性解析上百员工，也便于单测。

import {
  DEFAULT_UNIFIED_OVERTIME_RATE,
  parseOptionalRate,
  parseOvertimeRate,
  resolveEffectiveRates,
  type OvertimeRates,
} from './overtime-rates';

export type OvertimeCompensationMode = 'keep' | 'auto_comp_time' | 'auto_overtime_pay';
export type OvertimeKeepExpireAction = 'comp_time' | 'overtime_pay';

/** 单条规则的可继承字段（null/undefined = 跟随上级） */
export interface OvertimeRuleFields {
  compensationMode: OvertimeCompensationMode | null;
  overtimeRate: number | null;
  weekdayRate: number | null;
  weekendRate: number | null;
  holidayRate: number | null;
}

export const EMPTY_OVERTIME_RULE_FIELDS: OvertimeRuleFields = {
  compensationMode: null,
  overtimeRate: null,
  weekdayRate: null,
  weekendRate: null,
  holidayRate: null,
};

/** 解析后的员工有效规则 */
export interface ResolvedOvertimeRule extends OvertimeRuleFields {
  /** 有效统一倍率（已落到默认值 1.5） */
  overtimeRate: number;
  /** 三种日类型的最终有效倍率 = 覆盖值 ?? 统一倍率 */
  rates: OvertimeRates;
  /** 全局保留待选超期动作（月报生成时兜底） */
  keepExpireAction: OvertimeKeepExpireAction;
}

export interface OvertimeRuleContext {
  global: OvertimeRuleFields & {
    overtimeRate: number;
    compensationMode: OvertimeCompensationMode;
    keepExpireAction: OvertimeKeepExpireAction;
  };
  deptRules: Map<number, OvertimeRuleFields>;
  employeeRules: Map<number, OvertimeRuleFields>;
  deptParents: Map<number, number | null>;
  employeeDept: Map<number, number>;
}

/** 把 Prisma 行转成可继承字段（Decimal → number，非法值按 null） */
export function toRuleFields(row: {
  compensationMode?: string | null;
  overtimeRate?: unknown;
  weekdayRate?: unknown;
  weekendRate?: unknown;
  holidayRate?: unknown;
} | null | undefined): OvertimeRuleFields {
  if (!row) return { ...EMPTY_OVERTIME_RULE_FIELDS };
  const mode =
    row.compensationMode === 'keep' ||
    row.compensationMode === 'auto_comp_time' ||
    row.compensationMode === 'auto_overtime_pay'
      ? row.compensationMode
      : null;
  const num = (v: unknown): number | null => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 5) return null;
    return n;
  };
  return {
    compensationMode: mode,
    overtimeRate: num(row.overtimeRate),
    weekdayRate: num(row.weekdayRate),
    weekendRate: num(row.weekendRate),
    holidayRate: num(row.holidayRate),
  };
}

/** 字段级合并：高优先级非空字段覆盖低优先级 */
function mergeFields(
  ...layers: Array<Partial<OvertimeRuleFields> | undefined>
): OvertimeRuleFields {
  const result: OvertimeRuleFields = { ...EMPTY_OVERTIME_RULE_FIELDS };
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.compensationMode !== null && layer.compensationMode !== undefined) {
      result.compensationMode = layer.compensationMode;
    }
    if (layer.overtimeRate !== null && layer.overtimeRate !== undefined) {
      result.overtimeRate = layer.overtimeRate;
    }
    if (layer.weekdayRate !== null && layer.weekdayRate !== undefined) {
      result.weekdayRate = layer.weekdayRate;
    }
    if (layer.weekendRate !== null && layer.weekendRate !== undefined) {
      result.weekendRate = layer.weekendRate;
    }
    if (layer.holidayRate !== null && layer.holidayRate !== undefined) {
      result.holidayRate = layer.holidayRate;
    }
  }
  return result;
}

/**
 * 解析某员工的有效规则。
 * 部门链从员工所属部门开始沿 parentId 向上，每个字段取最近一个非空值；
 * 都没有则落到全局设置。
 */
export function resolveOvertimeRuleFromContext(
  ctx: OvertimeRuleContext,
  employeeId: number,
): ResolvedOvertimeRule {
  const employeeRule = ctx.employeeRules.get(employeeId);
  const deptLayers: OvertimeRuleFields[] = [];
  let deptId = ctx.employeeDept.get(employeeId) ?? null;
  const visited = new Set<number>();
  while (deptId !== null && deptId !== undefined && !visited.has(deptId)) {
    visited.add(deptId);
    const rule = ctx.deptRules.get(deptId);
    if (rule) deptLayers.push(rule);
    deptId = ctx.deptParents.get(deptId) ?? null;
  }

  const globalLayer: OvertimeRuleFields = {
    compensationMode: ctx.global.compensationMode,
    overtimeRate: ctx.global.overtimeRate,
    weekdayRate: ctx.global.weekdayRate,
    weekendRate: ctx.global.weekendRate,
    holidayRate: ctx.global.holidayRate,
  };
  // 合并顺序：全局 → 部门链（由远到近）→ 员工
  const merged = mergeFields(globalLayer, ...deptLayers.reverse(), employeeRule);

  const overtimeRate = merged.overtimeRate ?? DEFAULT_UNIFIED_OVERTIME_RATE;
  const rates = resolveEffectiveRates(overtimeRate, {
    weekday: merged.weekdayRate,
    weekend: merged.weekendRate,
    holiday: merged.holidayRate,
  });
  return {
    ...merged,
    overtimeRate,
    compensationMode: merged.compensationMode ?? ctx.global.compensationMode ?? 'keep',
    rates,
    keepExpireAction: ctx.global.keepExpireAction,
  };
}

type RuleReader = {
  systemSetting: {
    findMany: (args: { where: { key: { in: string[] } } }) => Promise<Array<{ key: string; value: string }>>;
  };
  overtimeCompensationRule: {
    findMany: (args?: any) => Promise<
      Array<{
        scope: string;
        targetId: number;
        compensationMode?: string | null;
        overtimeRate?: unknown;
        weekdayRate?: unknown;
        weekendRate?: unknown;
        holidayRate?: unknown;
      }>
    >;
  };
  department: {
    findMany: (args?: any) => Promise<Array<{ id: number; parentId: number | null }>>;
  };
  employee: {
    findMany: (args?: any) => Promise<Array<{ id: number; departmentId: number }>>;
  };
};

export const OVERTIME_RULE_SETTING_KEYS = {
  unifiedRate: 'attendance.overtime_rate',
  weekdayRate: 'attendance.overtime_weekday_rate',
  weekendRate: 'attendance.overtime_weekend_rate',
  holidayRate: 'attendance.overtime_holiday_rate',
  compensationMode: 'attendance.overtime_compensation_mode',
  keepExpireAction: 'attendance.overtime_keep_expire_action',
} as const;

/** 批量加载解析上下文（算薪/月报一次加载，逐员工解析） */
export async function loadOvertimeRuleContext(
  client: RuleReader,
  employeeIds?: number[],
): Promise<OvertimeRuleContext> {
  const settingKeys = Object.values(OVERTIME_RULE_SETTING_KEYS);

  const [settings, rules, departments, employees] = await Promise.all([
    client.systemSetting.findMany({ where: { key: { in: settingKeys } } }),
    // 规则表规模小，整表读取避免按员工多次查询
    client.overtimeCompensationRule.findMany(),
    client.department.findMany({ select: { id: true, parentId: true } }),
    client.employee.findMany({
      ...(employeeIds && employeeIds.length > 0 ? { where: { id: { in: employeeIds } } } : {}),
      select: { id: true, departmentId: true },
    }),
  ]);

  const settingMap = new Map<string, string>();
  for (const row of settings ?? []) settingMap.set(row.key, row.value);

  const modeRaw = settingMap.get(OVERTIME_RULE_SETTING_KEYS.compensationMode);
  const globalMode: OvertimeCompensationMode =
    modeRaw === 'auto_comp_time' || modeRaw === 'auto_overtime_pay' ? modeRaw : 'keep';
  const expireRaw = settingMap.get(OVERTIME_RULE_SETTING_KEYS.keepExpireAction);
  const keepExpireAction: OvertimeKeepExpireAction =
    expireRaw === 'overtime_pay' ? 'overtime_pay' : 'comp_time';

  const global = {
    compensationMode: globalMode,
    overtimeRate: parseOvertimeRate(
      settingMap.get(OVERTIME_RULE_SETTING_KEYS.unifiedRate),
      DEFAULT_UNIFIED_OVERTIME_RATE,
    ),
    weekdayRate: parseOptionalRate(settingMap.get(OVERTIME_RULE_SETTING_KEYS.weekdayRate)),
    weekendRate: parseOptionalRate(settingMap.get(OVERTIME_RULE_SETTING_KEYS.weekendRate)),
    holidayRate: parseOptionalRate(settingMap.get(OVERTIME_RULE_SETTING_KEYS.holidayRate)),
    keepExpireAction,
  };

  const deptRules = new Map<number, OvertimeRuleFields>();
  const employeeRules = new Map<number, OvertimeRuleFields>();
  for (const rule of rules ?? []) {
    const fields = toRuleFields(rule);
    if (rule.scope === 'department') deptRules.set(rule.targetId, fields);
    else if (rule.scope === 'employee') employeeRules.set(rule.targetId, fields);
  }

  const deptParents = new Map<number, number | null>();
  for (const d of departments ?? []) deptParents.set(d.id, d.parentId ?? null);

  const employeeDept = new Map<number, number>();
  for (const e of employees ?? []) employeeDept.set(e.id, e.departmentId);

  return { global, deptRules, employeeRules, deptParents, employeeDept };
}

/** 单员工解析（申请创建、月报结算等场景） */
export async function resolveOvertimeRule(
  client: RuleReader,
  employeeId: number,
): Promise<ResolvedOvertimeRule> {
  const ctx = await loadOvertimeRuleContext(client, [employeeId]);
  return resolveOvertimeRuleFromContext(ctx, employeeId);
}

/** 保留待选超期/离职时的最终动作：员工有效策略优先，keep 时回退给定兜底动作 */
export function resolvePendingAction(
  rule: Pick<ResolvedOvertimeRule, 'compensationMode' | 'keepExpireAction'>,
  fallbackForKeep: OvertimeKeepExpireAction,
): OvertimeKeepExpireAction {
  if (rule.compensationMode === 'auto_comp_time') return 'comp_time';
  if (rule.compensationMode === 'auto_overtime_pay') return 'overtime_pay';
  return fallbackForKeep;
}

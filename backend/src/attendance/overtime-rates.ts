// 加班费倍率读取（ADR-0043 → ADR-0044）
//
// 统一倍率 overtimeRate（默认 1.5）+ 日类型可选覆盖（weekday/weekend/holiday）。
// 有效倍率 = 覆盖值 ?? 统一倍率；允许小数（1 = 正常工资，0 = 不给加班费）。
// 存储键与 AttendanceSettingsService 注册表一致（group='attendance'），算薪引擎只读这里，
// 避免「设置页改了但算薪还按 1.5/2/3 硬编码」的口径漂移。

export interface OvertimeRates {
  weekday: number;
  weekend: number;
  holiday: number;
}

export interface OvertimeRateOverrides {
  weekday?: number | null;
  weekend?: number | null;
  holiday?: number | null;
}

export const DEFAULT_UNIFIED_OVERTIME_RATE = 1.5;

/** 兼容导出：统一倍率默认 1.5 时，未配置覆盖的三种日类型有效倍率均为 1.5 */
export const DEFAULT_OVERTIME_RATES: OvertimeRates = { weekday: 1.5, weekend: 1.5, holiday: 1.5 };

export const OVERTIME_RATE_KEYS = {
  unified: 'attendance.overtime_rate',
  weekday: 'attendance.overtime_weekday_rate',
  weekend: 'attendance.overtime_weekend_rate',
  holiday: 'attendance.overtime_holiday_rate',
} as const;

/** 合法区间：0 ~ 5 倍；非法值回退默认，避免脏配置把工资算飞 */
export function parseOvertimeRate(raw: string | null | undefined, fallback: number): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 5) return fallback;
  return n;
}

/** 解析可选覆盖值：空/非法 → null（跟随上级），合法 → 0~5 数值 */
export function parseOptionalRate(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 5) return null;
  return n;
}

/** 有效倍率 = 日类型覆盖 ?? 统一倍率 */
export function resolveEffectiveRates(
  unified: number,
  overrides: OvertimeRateOverrides = {},
): OvertimeRates {
  const base = parseOvertimeRate(String(unified), DEFAULT_UNIFIED_OVERTIME_RATE);
  const pick = (value: number | null | undefined) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 5 ? value : base;
  return {
    weekday: pick(overrides.weekday),
    weekend: pick(overrides.weekend),
    holiday: pick(overrides.holiday),
  };
}

type SettingReader = {
  systemSetting: {
    findMany: (args: { where: { key: { in: string[] } } }) => Promise<Array<{ key: string; value: string }>>;
  };
};

/** 读取全局统一倍率与三项覆盖（供规则解析器复用） */
export async function getGlobalOvertimeRateConfig(client: SettingReader): Promise<{
  unifiedRate: number;
  overrides: OvertimeRateOverrides;
}> {
  const rows = await client.systemSetting.findMany({
    where: {
      key: {
        in: [
          OVERTIME_RATE_KEYS.unified,
          OVERTIME_RATE_KEYS.weekday,
          OVERTIME_RATE_KEYS.weekend,
          OVERTIME_RATE_KEYS.holiday,
        ],
      },
    },
  });
  const map = new Map<string, string>();
  for (const row of rows ?? []) map.set(row.key, row.value);
  return {
    unifiedRate: parseOvertimeRate(map.get(OVERTIME_RATE_KEYS.unified), DEFAULT_UNIFIED_OVERTIME_RATE),
    overrides: {
      weekday: parseOptionalRate(map.get(OVERTIME_RATE_KEYS.weekday)),
      weekend: parseOptionalRate(map.get(OVERTIME_RATE_KEYS.weekend)),
      holiday: parseOptionalRate(map.get(OVERTIME_RATE_KEYS.holiday)),
    },
  };
}

export async function getOvertimeRates(client: SettingReader): Promise<OvertimeRates> {
  const { unifiedRate, overrides } = await getGlobalOvertimeRateConfig(client);
  return resolveEffectiveRates(unifiedRate, overrides);
}

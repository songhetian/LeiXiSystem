// 系统设置项的「控件判定」唯一口径（纯函数，零 React 依赖）
//
// 背景：`system_setting` 表只有 key/value/label/description/group，没有类型列。
// 设置页此前一律渲染 `<Input>`，于是「密码最小长度」「会话超时」「是否要求复杂度」
// 都成了自由文本框：用户能把数字填成汉字、把布尔填成 true/false 之外的任意串，
// 存进库后由各消费方 `Number()` 出 NaN / `=== 'true'` 恒假 —— 配置看起来改了但不生效。
//
// 这里按 key 的**语义后缀**判定控件，而不是按当前值猜类型：
// 值可能是脏的（线上就存在 `password_require_complex='false'` 与 `loginFailMax='5'`
// 这类混合形态），用值猜类型会让同一个键在不同租户下换控件。key 是稳定的。

export type SettingControl =
  | { kind: 'text' }
  | { kind: 'number'; suffix?: string; min?: number; max?: number; step?: number }
  | { kind: 'switch' }
  | { kind: 'select'; options: ReadonlyArray<{ label: string; value: string }> }
  | { kind: 'time' }
  | { kind: 'duration'; units: ReadonlyArray<'m' | 'h' | 'd'> }
  | { kind: 'color' };

const PASSWORD_STRENGTH_OPTIONS = [
  { label: '弱（6 位以上，不校验字符种类）', value: 'weak' },
  { label: '中（需大小写或数字）', value: 'medium' },
  { label: '强（大小写 + 数字 + 符号）', value: 'strong' },
] as const;

/** 精确键 → 控件（语义无法从后缀推出的，只有这几个） */
const EXPLICIT_CONTROLS: Record<string, SettingControl> = {
  themeColor: { kind: 'color' },
  theme_color: { kind: 'color' },
  accent: { kind: 'color' },
  password_strength_level: { kind: 'select', options: PASSWORD_STRENGTH_OPTIONS },
  password_strength: { kind: 'select', options: PASSWORD_STRENGTH_OPTIONS },
  password_require_complex: { kind: 'switch' },
  jwtExpiresIn: { kind: 'duration', units: ['m', 'h', 'd'] },
};

/** 数字字段的边界：下限不是 0 的必须显式给出，否则存 0 会把功能锁死 */
const NUMBER_LIMITS: Record<string, { min: number; max: number; step?: number }> = {
  password_min_length: { min: 4, max: 64 },
  passwordMinLength: { min: 4, max: 64 },
  login_max_attempts: { min: 1, max: 20 },
  loginFailMax: { min: 1, max: 20 },
  session_timeout_minutes: { min: 5, max: 1440, step: 5 },
  overtime_to_leave_hours: { min: 1, max: 24 },
  workday_per_week: { min: 1, max: 7 },
};

const DEFAULT_LIMITS = { min: 0, max: 9999 };

/** 时间点字段：09:00 / 18:00（`_start` / `_end` / `Start` / `End` 结尾） */
const TIME_KEY = /(?:^|[._])(?:start|end)$|(?:Start|End)$/i;
/** 数字字段：分钟/小时/天/位/次/次数/上限 */
const NUMBER_KEY = /(?:minutes?|mins?|hours?|days?|length|attempts?|max|min|count|week|days)$/i;

function numberSuffix(key: string): string | undefined {
  if (/per_week$/i.test(key)) return '天/周';
  if (/minutes?$|mins?$/i.test(key)) return '分钟';
  if (/hours?$/i.test(key)) return '小时';
  if (/days?$/i.test(key)) return '天';
  if (/length$/i.test(key)) return '位';
  if (/attempts?$|max$/i.test(key)) return '次';
  return undefined;
}

export function resolveSettingControl(key: string): SettingControl {
  const normalized = (key || '').trim();
  const explicit = EXPLICIT_CONTROLS[normalized];
  if (explicit) return explicit;

  if (TIME_KEY.test(normalized)) return { kind: 'time' };

  if (NUMBER_KEY.test(normalized)) {
    const limits = NUMBER_LIMITS[normalized] ?? DEFAULT_LIMITS;
    return { kind: 'number', suffix: numberSuffix(normalized), ...limits };
  }

  return { kind: 'text' };
}

/**
 * 遗留键：线上库里同时存在 `companyName` 与 `company_name`、`loginFailMax` 与
 * `login_max_attempts` 这类成对数据（早期驼峰命名 + 现行下划线命名）。旧键没有任何
 * 后端消费方，改它不会有任何效果 —— 展示成可编辑项等于给管理员一个假开关。
 */
const LEGACY_SUPERSEDED: Record<string, string | null> = {
  companyName: 'company_name',
  companyLogo: 'system.logo',
  loginFailMax: 'login_max_attempts',
  passwordMinLength: 'password_min_length',
  workTimeStart: 'default_work_start',
  workTimeEnd: 'default_work_end',
  // 纯测试数据，没有任何语义
  historyTestKey: null,
};

export function isLegacySettingKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(LEGACY_SUPERSEDED, key);
}

/** 被哪个现行键取代；测试遗留键返回 null（无取代者） */
export function supersededBy(key: string): string | null {
  return LEGACY_SUPERSEDED[key] ?? null;
}

// ---------- 值解析 / 序列化（库内一律字符串） ----------

/** 空串与非法值返回 null —— 0 与「没填」必须可区分，不能统一兜底成 0 */
export function parseNumberValue(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatNumberValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return String(value);
}

export function parseBooleanValue(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

export interface DurationValue {
  amount: number;
  unit: 'm' | 'h' | 'd';
}

/** `2h` / `30m` / `7d` → 分段值；空或非法返回 null */
export function parseDurationValue(raw: string | null | undefined): DurationValue | null {
  if (raw === null || raw === undefined) return null;
  const matched = /^\s*(\d+(?:\.\d+)?)\s*([mhd])\s*$/i.exec(String(raw));
  if (!matched) return null;
  const amount = Number(matched[1]);
  if (!Number.isFinite(amount)) return null;
  return { amount, unit: matched[2].toLowerCase() as DurationValue['unit'] };
}

export function formatDurationValue(amount: number | null | undefined, unit: 'm' | 'h' | 'd'): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '';
  return `${amount}${unit}`;
}

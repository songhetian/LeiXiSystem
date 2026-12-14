import {
  formatDurationValue,
  formatNumberValue,
  isLegacySettingKey,
  parseBooleanValue,
  parseDurationValue,
  parseNumberValue,
  resolveSettingControl,
  supersededBy,
} from '@/features/system/settings-field';

describe('设置项控件判定', () => {
  /**
   * 表驱动取自线上库真实存在的 26 个键（`GET /settings` 实测）。
   * 目的不是"猜得像"，而是保证每个现存键都落到可用控件上 —— 一个 key 落到
   * text 就说明它还在用自由文本框填数字/布尔，等于没改造。
   */
  it.each([
    ['company_address', 'text'],
    ['company_name', 'text'],
    ['system.name', 'text'],
    ['system.logo', 'text'],
    ['themeColor', 'color'],
    ['password_strength_level', 'select'],
    ['password_require_complex', 'switch'],
    ['jwtExpiresIn', 'duration'],
    ['default_work_start', 'time'],
    ['default_work_end', 'time'],
    ['lunch_break_start', 'time'],
    ['lunch_break_end', 'time'],
    ['workTimeStart', 'time'],
    ['workTimeEnd', 'time'],
    ['workday_per_week', 'number'],
    ['late_tolerance_minutes', 'number'],
    ['early_leave_tolerance_minutes', 'number'],
    ['overtime_to_leave_hours', 'number'],
    ['password_min_length', 'number'],
    ['passwordMinLength', 'number'],
    ['login_max_attempts', 'number'],
    ['loginFailMax', 'number'],
    ['session_timeout_minutes', 'number'],
    ['historyTestKey', 'text'],
  ] as const)('%s → %s 控件', (key, kind) => {
    expect(resolveSettingControl(key).kind).toBe(kind);
  });

  it('数字控件带单位与边界（否则用户不知道填的是分钟还是小时）', () => {
    const minutes = resolveSettingControl('late_tolerance_minutes');
    expect(minutes).toMatchObject({ kind: 'number', suffix: '分钟' });
    expect(minutes.kind === 'number' && minutes.min).toBe(0);
    expect(minutes.kind === 'number' && minutes.max).toBeGreaterThan(0);

    expect(resolveSettingControl('overtime_to_leave_hours')).toMatchObject({ suffix: '小时' });
    expect(resolveSettingControl('login_max_attempts')).toMatchObject({ suffix: '次' });
    expect(resolveSettingControl('password_min_length')).toMatchObject({ suffix: '位' });
    expect(resolveSettingControl('workday_per_week')).toMatchObject({ suffix: '天/周' });
  });

  it('密码长度这类有物理下限的字段给出边界，避免存进 0 或负数把登录锁死', () => {
    const spec = resolveSettingControl('password_min_length');
    expect(spec.kind).toBe('number');
    if (spec.kind === 'number') {
      expect(spec.min).toBeGreaterThanOrEqual(4);
      expect(spec.max).toBeLessThanOrEqual(64);
    }
  });

  it('密码强度是枚举下拉，选项覆盖 weak/medium/strong 三档', () => {
    const spec = resolveSettingControl('password_strength_level');
    expect(spec.kind).toBe('select');
    if (spec.kind === 'select') {
      expect(spec.options.map((o) => o.value)).toEqual(['weak', 'medium', 'strong']);
    }
  });

  it('时长类（2h / 30m / 7d）拆成「数字 + 单位」两段，不让人手写字符串', () => {
    const spec = resolveSettingControl('jwtExpiresIn');
    expect(spec.kind).toBe('duration');
    expect(parseDurationValue('2h')).toEqual({ amount: 2, unit: 'h' });
    expect(parseDurationValue('30m')).toEqual({ amount: 30, unit: 'm' });
    expect(parseDurationValue('7d')).toEqual({ amount: 7, unit: 'd' });
    // 脏值不能把输入框清成 NaN
    expect(parseDurationValue('')).toBeNull();
    expect(parseDurationValue('abc')).toBeNull();
    expect(formatDurationValue(2, 'h')).toBe('2h');
  });

  it('未知键回落文本控件（新增键不会因为没有规则而渲染失败）', () => {
    expect(resolveSettingControl('brand_new_setting').kind).toBe('text');
    expect(resolveSettingControl('').kind).toBe('text');
  });

  it('数字解析：空串与非法值返回 null，不做 0 兜底（0 与"没填"必须可区分）', () => {
    expect(parseNumberValue('5')).toBe(5);
    expect(parseNumberValue(' 12 ')).toBe(12);
    expect(parseNumberValue('')).toBeNull();
    expect(parseNumberValue('abc')).toBeNull();
    expect(parseNumberValue('5.5')).toBe(5.5);
    expect(formatNumberValue(5)).toBe('5');
    expect(formatNumberValue(5.5)).toBe('5.5');
  });

  it('布尔解析：只有 true/1/yes 为真，其余（含 false/空）为假', () => {
    expect(parseBooleanValue('true')).toBe(true);
    expect(parseBooleanValue('1')).toBe(true);
    expect(parseBooleanValue('yes')).toBe(true);
    expect(parseBooleanValue('false')).toBe(false);
    expect(parseBooleanValue('')).toBe(false);
    expect(parseBooleanValue(undefined)).toBe(false);
  });
});

describe('遗留设置键（不生效的历史数据）', () => {
  it('被新键取代的 camelCase 旧键能识别，并给出取代者', () => {
    expect(isLegacySettingKey('companyName')).toBe(true);
    expect(supersededBy('companyName')).toBe('company_name');
    expect(supersededBy('companyLogo')).toBe('system.logo');
    expect(supersededBy('loginFailMax')).toBe('login_max_attempts');
    expect(supersededBy('passwordMinLength')).toBe('password_min_length');
    expect(supersededBy('workTimeStart')).toBe('default_work_start');
    expect(supersededBy('workTimeEnd')).toBe('default_work_end');
  });

  it('测试遗留键识别为遗留，且没有取代者（只有它自己是垃圾数据）', () => {
    expect(isLegacySettingKey('historyTestKey')).toBe(true);
    expect(supersededBy('historyTestKey')).toBeNull();
  });

  it('现行键不得被误判为遗留（否则设置页会把可用的配置藏进折叠区）', () => {
    for (const key of [
      'company_name',
      'themeColor',
      'password_strength_level',
      'password_min_length',
      'login_max_attempts',
      'default_work_start',
      'system.name',
      'system.logo',
      'workday_per_week',
      'session_timeout_minutes',
    ]) {
      expect(isLegacySettingKey(key)).toBe(false);
    }
  });
});

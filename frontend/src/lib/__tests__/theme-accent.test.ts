import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  accentPreset,
  isAccentId,
  resolveAccentId,
} from '@/lib/theme-accent';

describe('主题色板口径', () => {
  it('默认色板是现行品牌青蓝，且每个预设都有亮/暗两档真实色值', () => {
    expect(DEFAULT_ACCENT).toBe('teal');
    expect(ACCENT_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const preset of ACCENT_PRESETS) {
      expect(preset.name.length).toBeGreaterThan(0);
      expect(preset.light).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.dark).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // 默认色必须与 globals.css 的 --lx-primary 一致，否则「默认态」与「选中态」不同色
    expect(accentPreset('teal').light.toLowerCase()).toBe('#2563eb');
  });

  it('色板 id 互不重复（Select 以 id 为 value，重复会让选中态错乱）', () => {
    const ids = ACCENT_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('未知 / 脏值一律回落默认色板，不抛错（历史库里的 themeColor=blue 属此类）', () => {
    expect(isAccentId('indigo')).toBe(true);
    expect(isAccentId('blue')).toBe(false);
    expect(resolveAccentId('blue')).toBe(DEFAULT_ACCENT);
    expect(resolveAccentId('')).toBe(DEFAULT_ACCENT);
    expect(resolveAccentId(null)).toBe(DEFAULT_ACCENT);
    expect(resolveAccentId(undefined)).toBe(DEFAULT_ACCENT);
  });

  it('库里的历史值 blue 能映射到现行色板（否则系统设置选中态空白）', () => {
    // 旧版主题色枚举 blue/green/red… 与现行色板不同名，需要一次性迁移映射
    expect(resolveAccentId('blue')).toBe('teal');
    expect(resolveAccentId('green')).toBe('green');
    expect(resolveAccentId('indigo')).toBe('indigo');
  });

  it('accentPreset 对脏值返回默认预设而不是 undefined（调用方不做空判断）', () => {
    expect(accentPreset('nope').id).toBe(DEFAULT_ACCENT);
  });
});

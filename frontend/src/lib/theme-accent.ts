/**
 * 主题色板（accent）的单一真值源。
 *
 * 为什么是「预设色板」而不是任意取色器：
 * 1. 换主色要连带 10 档色阶 + hover/active/light 等语义档，运行时算色阶必然
 *    在某些色相上跑出低对比度（例如浅色主题下的黄色主色按钮）；
 * 2. 每个色板的完整 token 写在 `globals.css` 的 `[data-accent="..."]` 里，可被
 *    `design-tokens-a11y` 闸门静态取证；JS 只负责切 `data-accent`，不写死色值；
 * 3. 因此本模块只维护「展示用」的少量真值（名称 + 亮/暗基色 + 色块），
 *    色阶派生不放这里，避免出现第二套色值。
 *
 * 默认色板 teal 的 light 值必须与 `globals.css` 的 `--lx-primary` 相同，
 * 否则「默认态」和「切回默认」两处观感不一致。
 */

export type AccentId = 'teal' | 'indigo' | 'green' | 'amber' | 'rose' | 'violet';

export interface AccentPreset {
  id: AccentId;
  name: string;
  /** 亮色主题主色（= 色阶 600 档） */
  light: string;
  /** 暗色主题主色（同样的色相，提亮后再用） */
  dark: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: 'teal', name: '青蓝', light: '#2563eb', dark: '#60a5fa' },
  { id: 'indigo', name: '靛蓝', light: '#4f46e5', dark: '#818cf8' },
  { id: 'green', name: '墨绿', light: '#15803d', dark: '#4ade80' },
  { id: 'amber', name: '赭橙', light: '#b45309', dark: '#fbbf24' },
  { id: 'rose', name: '绯红', light: '#be123c', dark: '#fb7185' },
  { id: 'violet', name: '紫罗兰', light: '#7c3aed', dark: '#a78bfa' },
];

export const DEFAULT_ACCENT: AccentId = 'teal';

/**
 * 旧版 `themeColor` 枚举（blue/green/red…）→ 现行色板。
 * 库里存的是旧值时，若不映射，设置页的下拉会选中空白、顶栏也不高亮。
 */
const LEGACY_ACCENT_ALIAS: Record<string, AccentId> = {
  blue: 'teal',
  cyan: 'teal',
  geekblue: 'indigo',
  indigo: 'indigo',
  green: 'green',
  lime: 'green',
  orange: 'amber',
  gold: 'amber',
  red: 'rose',
  magenta: 'rose',
  purple: 'violet',
  violet: 'violet',
};

export function isAccentId(value: unknown): value is AccentId {
  return typeof value === 'string' && ACCENT_PRESETS.some((preset) => preset.id === value);
}

/** 任意输入 → 合法色板 id（未知/脏值回落默认，不抛错） */
export function resolveAccentId(value: unknown): AccentId {
  if (isAccentId(value)) return value;
  if (typeof value === 'string') {
    const alias = LEGACY_ACCENT_ALIAS[value.trim().toLowerCase()];
    if (alias) return alias;
  }
  return DEFAULT_ACCENT;
}

export function accentPreset(value: unknown): AccentPreset {
  const id = resolveAccentId(value);
  return ACCENT_PRESETS.find((preset) => preset.id === id) ?? ACCENT_PRESETS[0];
}

/** Select 选项：value 存 id，色块由调用方用 preset 的 light/dark 渲染 */
export function accentOptions(): Array<{ label: string; value: AccentId }> {
  return ACCENT_PRESETS.map((preset) => ({ label: preset.name, value: preset.id }));
}

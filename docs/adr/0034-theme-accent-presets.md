# ADR-0034: 主色可切换（预设色板 + `<html data-accent>` 静态色阶）

- 状态：已接受（Accepted）
- 日期：2026-12-14
- 关联：`frontend/src/lib/theme-accent.ts`、`frontend/src/store/accent.ts`、`frontend/src/app/globals.css`、`frontend/src/lib/design-tokens.ts`、`frontend/src/components/AppHeader.tsx`、`frontend/src/features/system/settings-field.ts`、`frontend/src/app/__tests__/design-tokens-a11y.test.ts`、ADR-0028（修订）

## 背景

ADR-0028 把配色收敛为「品牌 + 中性 + 警示」三档，主色固定为 `#2E6F8E`。用户随后提出「增加一个可以设置颜色的功能」，即希望整体主色可换（不是只换某个按钮），并要求把系统设置里原本的自由文本输入换成对应控件（颜色 → 下拉）。

直接给一个任意取色器是最容易的做法，但会破坏 ADR-0028 已建立的两道保障：

- **对比度不可静态取证**：主色一变，`--lx-primary-50…900` 十档色阶、hover/active/light/bg、`--lx-info-text` 全都要重算。运行时算色阶在某些色相上必然跑出低对比度（典型：亮色主题下黄色主色 + 白字），`design-tokens-a11y` 只能在构建期解析 CSS 真值，算不到运行时的 `style` 内联值。
- **会出现第二套色值真值**：取色器把 hex 存进库、再由 JS 派生色阶，就等于 `globals.css` 之外多一份口径，ADR-0028「色阶集中在一处」的结论失效。

## 决策

1. **只提供预设色板**（6 套：青蓝 `teal` 默认 / 靛蓝 `indigo` / 墨绿 `green` / 赭橙 `amber` / 绯红 `rose` / 紫罗兰 `violet`），不做任意取色。
2. **色板真值分两层，各管一段**：
   - `lib/theme-accent.ts` 只存「展示用」信息（id、中文名、亮/暗基色），供设置页下拉与顶栏色块渲染；**不派生色阶**。
   - 完整 token（`--lx-primary`、hover/active/light/bg/weak、50–900 色阶、`--lx-info`/`--lx-info-text`）以 `globals.css` 的 `[data-accent="<id>"]` 与 `[data-theme="dark"][data-accent="<id>"]` 成对静态声明，**只有 teal 是 `:root` 默认值**（与 `ACCENT_PRESETS.teal.light` 必须同值，否则「默认态」与「切回默认」观感不一致）。
3. **JS 只切属性，不写色值**：唯一 DOM 写入点是 `store/accent.ts#applyAccent` → `document.documentElement.setAttribute('data-accent', id)`。CSS 层叠负责生效，因此所有既有 `var(--lx-primary-*)` 组件零改动。
4. **作用域：本机偏好**（`localStorage: lx_accent`），与明暗模式（`store/theme.ts`）正交。系统设置的 `themeColor` 是**全局默认值**，只在「本机没有偏好」时由 `applyGlobalDefault()` 应用；个人选择优先，避免同一台电脑上互相改观感。设置页保存 `themeColor` 后同时 `setAccent()`，让当前设备立刻生效。
5. **旧的 `themeColor` 枚举必须映射**：库里历史值可能是 `blue/green/red/…`，`resolveAccentId()` 统一走 `LEGACY_ACCENT_ALIAS`（`blue|cyan → teal`、`geekblue → indigo`、`orange|gold → amber`、`magenta → rose`、`purple → violet` …），未知值回落默认且不抛错。否则设置页下拉会选中空白、顶栏也不高亮。
6. **Arco 组件要跟着换**：`components/ConfigProvider` 的主色来自 `lib/design-tokens.ts#useArcoThemeTokens()`，它用 `MutationObserver` 读 `<html data-theme>`。观察器必须把 `data-accent` 加进 `attributeFilter`，否则换色后 CSS 变量变了、Arco 的 `token.colorPrimary` 仍是旧值（按钮文字色/链接色与底色错档）。

## 闸门

- `lib/__tests__/theme-accent.test.ts`：默认 id 与基色、id 唯一、脏值回落、历史值映射。
- `app/__tests__/design-tokens-a11y.test.ts`：直接解析 `globals.css` 全部 `[data-accent=…]` 块的 `--lx-primary` / `--lx-info-text` 与背景对比度，**新增色板必须一并加进闸门的色板清单**，否则可能出现「新色板对比度不足却无人拦」。
- 前端全局禁硬编码 hex（`design-token-hardcode.test.ts`），色板的亮/暗基色是白名单内的少数真值。

## 后果

- 正向：换主色 = 改一个 `data-accent`，组件、图表、侧栏选中态、页签、Arco 主题同步生效，无需逐处改样式。
- 正向：全部色阶是静态 CSS，可被无障碍闸门静态取证；不会出现运行时代际算出低对比度的组合。
- 代价：新增色板要人工写两份 CSS 块（亮/暗）+ 登记 `ACCENT_PRESETS` + 加进 a11y 闸门清单，三处必须同改。
- 代价：非浏览器端（`manifest.theme_color`、`themeColor` 元信息、`RouteProgress` 的 `var()` 兜底）只能取默认 teal，不跟随用户偏好——PWA 标题栏颜色属可接受降级。

## 已知坑

- 顶栏色板面板与设置页下拉的「色块」要按当前明暗档取色：亮色主题用 `preset.light`、暗色主题用 `preset.dark`，否则暗色下色块偏暗、看不出色相。
- 色板切换后**不要**在 store 里缓存任何色值用于内联样式，否则会绕过 CSS 层叠，暗色档与 `--lx-*` 脱钩。

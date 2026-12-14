# ADR-0028: 配色收敛为「品牌 + 中性 + 警示」三档（主色 #2E6F8E）

- 状态：已接受（Accepted）
- 日期：2026-12-13
- 关联：`frontend/src/app/globals.css`、`frontend/src/config/navigation.tsx`（`GROUP_TONE`）、`frontend/src/lib/design-tokens.ts`、`frontend/src/app/__tests__/design-tokens-a11y.test.ts`、ADR-0026

## 背景

范围收敛为六域（ADR-0026）后，界面上仍留着一整套按模块铺开的色相：侧栏分组点有青/紫/橙/靛，分类标签有青/珊瑚/紫/粉/靛/翡翠。用户的原话是「模块和配色要舒服」——问题不在「缺颜色」，而在于：

- **色相不承载信息**：用户找「考勤」靠的是汉字，不是记住考勤是青色；八种色相只是让侧栏花起来。
- **警示色被当装饰用掉**：橙、红既用于模块图标，也用于异常提示，真正出问题时没有更重的颜色可用。
- **主色偏艳**：`#2455D9` 是饱和度很高的商务蓝，大面积按钮 + 侧栏选中态在长时间使用下显得扎眼。

## 决策

1. **主色改为 `#2E6F8E`**（低饱和青蓝），并按 base 向白/黑两端插值派生 `--lx-primary-50…900` 色阶；`--lx-primary-hover/active/bg/bg-hover/weak/light` 一律由该色阶取档，不再各处手写 hex。
   - 深色主题覆盖同一组色阶，方向反转（50 最深 → 900 最亮），保证「浅档做底、亮档做字」在深底上依然成立。
   - Arco 无法读 CSS 变量的少数位置（`design-tokens.ts` 的 SSR 回退、`themeColor`、`manifest.theme_color`、`RouteProgress` 的 `var()` 兜底）同步为 `#2E6F8E`。
2. **业务域只分三档**（`GROUP_TONE`）：
   - 品牌（`--lx-primary`）：常用 / 人员 / 考勤 / 排班 / 考核 / 报销——六个域共用一色；
   - 中性（`--lx-neutral-*`）：系统域（配置类页面不该和业务主路径抢注意力）；
   - 警示色（`--lx-danger` / `--lx-warning`）**不参与分组装饰**，只留给异常、失败、待处理。
3. **语义色（成功/警告/危险/信息/紫）保持既有取值**，只把「信息态」继续绑到品牌色（`--lx-info: var(--lx-primary)`），文字态 `--lx-info-text` 随主色改为深一档的 `#265d77`（浅色）/ `#9cc0cf`（深色），继续满足 AA。
4. **无障碍闸门不变**：`design-tokens-a11y.test.ts` 直接解析 `globals.css` 真值计算对比度，主色换档后必须仍然全绿；任何「换色顺手把对比度降下去」的改动都会被拦。

## 后果

- 正向：侧栏只剩「品牌 + 中性」两种强调，警示色重新变成稀缺资源；主色降饱和后大按钮与选中态不再扎眼。
- 正向：色阶集中在一处，换主色只改 `globals.css` 的 base 值即可，组件无需逐个改。
- 代价：`--lx-teal-text` / `--lx-coral-text` / `--lx-indigo-text` 与分类色（purple/teal/coral/pink/indigo/emerald）仍保留在 token 里供既有分类标签使用；它们不再是「模块色」，新代码不要拿它表达业务域。
- 代价：员工标签默认色、班次默认色等少量 TS 侧字面量（`#2E6F8E`）无法读 CSS 变量，需与主色一起维护。

## 修订（2026-12-14，ADR-0034）

本 ADR 的「主色固定 `#2E6F8E`」在 ADR-0034 中被放宽为「**默认色板**」：主色可在 6 套预设色板间切换（青蓝 `teal` = 原 `#2E6F8E` 仍为默认），每套色板的完整色阶以 `globals.css` 的 `[data-accent="<id>"]` / `[data-theme="dark"][data-accent="<id>"]` 静态声明，JS 只切 `<html data-accent>`、不持有色值。

本文档其余结论（三档业务域配色、语义色取值、`design-tokens-a11y` 闸门、色阶只维护一处）**全部继续有效**，切换色板不改变这些约束。

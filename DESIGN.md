# DESIGN.md — 雷犀管理系统设计规范（Carbon 骨架）

> 决策依据：ADR-0038。骨架取 IBM Carbon（`docs/` 未收录外部参考，原始规范见 awesome-design-md `references/ibm.md`），财务数字排版取 Stripe（tnum）。
> 本文是 AI agent 与人共用的唯一视觉真相来源。改动视觉前先读本文；本文与旧文档冲突时以本文为准。

## 1. 视觉主题与气质

企业后台的「通透专业感」：淡蓝紫渐变页面底 + 白色悬浮卡面 + 蓝紫品牌渐变强调色，深度靠**卡面柔和投影 + 底色分层**，所有间距吸附 8px 网格。视觉个性集中在三个允许的位置：品牌渐变强调面（hero / 主按钮 / 快捷入口 / 侧栏 Logo）、业务分类色记号（小面积）、数据本身。装饰性光团、毛玻璃、网格纹理仍然禁止。

> 2026-12-15 方向变更（ADR-0040）：本文件里「不用渐变」「卡面零阴影」「单一交互蓝」三条旧口径**已作废**，以本节与下方更新后的条目为准。

## 2. 色彩体系与角色

### 交互色（唯一）
`--lx-primary`（#2e6f8e 灰蓝）统治一切交互态：主按钮、链接、选中态、焦点描边、进度指示。整站唯一色相的交互色，不引入第二种交互色相。
- 明色阶 `--lx-primary-50…900` 已建全，暗色主题整组翻转（现有 `[data-theme="dark"]` 结构）。
- 文字/图标态用深档（`--lx-primary-700`），浅档只给底色与图形。

### 中性面（三层分层，替代阴影）
| 层 | Token | 明色 | 角色 |
|---|---|---|---|
| 背景层 | `--lx-bg`（页面底） | 页面 | 最低层 |
| Layer 01 | `--lx-surface`（卡面） | 白色卡 | 默认容器 |
| Layer 02 | `--lx-surface-muted`（嵌底） | 灰 10 类 | 卡中嵌块、交替行 |

深度 = 背景颜色差，不是投影。白卡放在灰底上就完成了层级表达。

### 语义状态
`--lx-success` / `--lx-danger` / `--lx-warning` / `--lx-info` 及各自 `-bg` `-text` 档，值不变（对比度闸门已覆盖）。

### 业务分类色（Carbon「单一 accent」的唯一例外）
`config/navigation.tsx` 的 `GROUP_TONE`（青/紫/橙/靛/绿等）是**业务编码**不是装饰：侧栏分组点、面板竖条、KPI 标签点、命令面板图标。规则沿用：6px 点 / 3px 竖条 / 34px 图标块等小面积记号，文字态取 `--lx-*-text` 深档，亮档只给图形。新增页面不得自挑色相。

## 3. 字体排印

### 字体栈（不改）
`-apple-system, "PingFang SC", "Microsoft YaHei", …` 系统栈。**不引入 IBM Plex**——内网后台，字体加载成本 > 品牌收益；Carbon 的纪律在网格与字阶，不在字形。

### 字阶（productive 档）
| 角色 | 字号 | 字重 | 备注 |
|---|---|---|---|
| 页标题 | 20px | 600 | |
| 区块标题 | 16px | 600 | |
| 正文/表格 | 14px | 400 | 行高 1.5 |
| 辅助/说明 | 13px | 400 | |
| 标注/时间戳 | 12px | 400 | |
| 大数字（KPI） | 28–32px | 600 | **tabular-nums** |

### 数字排版（财务铁律，取自 Stripe）
所有表格数字、金额、工时、百分比：`font-variant-numeric: tabular-nums;`。等宽位数对齐是钱链可读性的底线。

### 中文禁则（沿用既有规约）
- 中文标题**不做负字距**、不做 `text-transform: uppercase`、不做斜体。
- 字距微调（0.16px）只允许作用于西文与数字段落。
- 字重禁 700：中文粗体发虚，强调用 600 + 颜色（`--lx-text-1`）。

## 4. 组件形态

### 圆角（2026-12-15 用户拍板：圆润体系，整体放大一档）
- 六档 token（2xs 4 / xs 8 / sm 10 / md 12 / lg 16 / xl 20）：按钮/输入框走 sm，卡片/弹窗/侧栏走 lg，内嵌块与图标方块走 md，小徽标走 2xs，标签药丸走 full。
- **药丸**（`--lx-radius-full`）：标签 Tag、状态徽章、搜索入口、计数胶囊。
- **圆形**：头像、状态点、开关。
- `--lx-radius-2xs`（2px）只给微型内嵌件（kbd、徽标、页签顶角）。

### 按钮
- 主按钮：`--lx-primary` 底 + 白字，radius xs（4px），高 32px（Arco default），hover `--lx-primary-hover`，active `--lx-primary-active`。
- 次按钮：白底 + 1px `--lx-border` 描边，radius xs。
- 文字/危险按钮沿用 Arco 语义色。同一视图只有一颗主按钮。

### 卡片
白底 Layer 01，**无边框可选、无阴影**；与页面底的距离靠 `--lx-bg` vs `#fff` 的色差。内嵌块用 `--lx-surface-muted`。hover 不加阴影，用底色微变。

### 输入框（Carbon 例外：保留包框）
Arco 输入框是包框 DOM，硬改底边线形态会踩 Arco 类名陷阱，**不采纳** Carbon 的 bottom-border-only。焦点态改为 Carbon 双环：`2px solid var(--lx-focus-outline)` 外描边 + 1px 白内衬，替代原 3px 光晕。

### 标签 Tag
`--lx-radius-full` 药丸，底色 = 业务色 8% 透明（`--lx-*-bg`），文字 = 对应 `-text` 深档，12px。

## 5. 布局原则

- **8px 网格**：间距取值只允许 `2 / 4 / 8 / 12 / 16 / 24 / 32 / 48`。页面骨架 16/24，组件内 8/12，紧凑密度 4。
- 16 列栅格意识：表单区 2 列起，列表页筛选区+表格+分页构成固定三段。
- 功能密度优先：这是生产工具，不是营销页——紧凑但不拥挤，行高与留白按 8px 网格推。

## 6. 深度与层级

| 层级 | 处理 | 用途 |
|---|---|---|
| L0 页面 | `--lx-bg`，无阴影 | 底 |
| L1 卡面 | 白色，无阴影 | 卡片、面板 |
| L2 嵌底 | `--lx-surface-muted`，无阴影 | 卡内嵌块 |
| 浮层 | `--lx-shadow-dropdown` | 下拉、命令面板、Toast |
| 模态框 | `--lx-shadow-modal` + 1px 发丝描边 | 弹窗（最高层级） |
| 焦点 | 2px 描边 + 1px 白内衬（暗色内衬换暗底色） | 全部可交互元素 |

**卡面用柔和投影，浮层用更深一档**——卡面投影只做环境光（y 偏移大、模糊大、透明度低），让白卡从渐变底上轻轻浮起；浮层（下拉/弹窗/抽屉/命令面板）用 `--lx-shadow-dropdown` / `--lx-shadow-modal`，层级明显高于卡面。三档 token：`--lx-shadow-card`（卡面）、`--lx-shadow-card-hover`（可点卡面 hover）、`--lx-shadow-dropdown`/`--lx-shadow-modal`（浮层）。品牌强调面用 `--lx-shadow-brand`（同色相柔光，不是灰影）。

### 弹窗（2026-12-15 定稿：Notion 皮肤 + Linear 键盘行为）

- **深度**：`--lx-shadow-modal` 五层低透明度堆叠（Notion 式环境光遮蔽），亮/暗两套 token 成对定义。
- **描边**：1px `--lx-border-1` 发丝线收边（亮色 whisper border；暗色靠描边亮度与深底分离）。
- **结构**：header/footer 不画分割线——标题用字重（500）与留白分层；header `20px 24px 0`、content `16px 24px 8px`、footer `16px 24px 20px`。
- **键盘行为**（Linear 式，由 `ModalForm` 承载）：打开即聚焦第一个可编辑字段；普通输入框回车提交；textarea 回车换行；日期选择器/下拉展开时回车交给 Arco 确认选择。
- 入场动画保持「淡入 + 上移 8px」160ms（性能规约，禁 scale）。

## 7. Do / Don't

**Do**
- 深度用底色分层 + 卡面柔和阴影
- 金额数字一律 tabular-nums
- 按钮输入框卡片适度圆角（4–12px），标签药丸
- 全站只有一颗主按钮、一个交互色相
- 间距吸附 8px 网格
- 业务分类色只做小面积记号

**Don't**
- 允许品牌蓝紫渐变（`--lx-primary-gradient`）做小面积强调；毛玻璃（backdrop-filter）、光团背景、网格纹理、渐变文字仍禁止
- 不给卡面/表格加 box-shadow
- 不引入第二种交互色相；不为新页面自挑色相
- 中文标题负字距 / uppercase / 斜体 / 700 字重
- 圆角自由发挥（七档圆角混用）
- 装饰性空态插画底图、时段问候语、AI 味图标墙

## 8. 响应式

后台以桌面为主（≥1280px 全密度）；侧栏在 <1024px 收窄为图标列；表格横向滚动，不折行截断关键列（单号/姓名/金额）；触控目标 ≥32px。

## 9. Agent 速查

- 主交互：`var(--lx-primary)`；hover `-hover`；文字态 `--lx-primary-700`
- 卡面：白 + 无阴影；页面底：`var(--lx-bg)`；嵌块：`var(--lx-surface-muted)`
- 描边：`var(--lx-border)`；圆角：`0`（面）/ `var(--lx-radius-full)`（药丸）
- 数字：`font-variant-numeric: tabular-nums`
- 焦点：`2px solid var(--lx-focus-outline)` + 1px 内衬
- 浮层阴影：`var(--lx-shadow-dropdown)`（唯一）

---

## 附录：token 修订清单（落地作业单）

图例：**保留**=不动；**修订**=改值/改用途；**新增**=建 token；**废弃**=删 token + 迁移引用；**不采纳**=明确拒绝的 Carbon 特性。

| # | 对象 | 现状 | 动作 | 说明 |
|---|---|---|---|---|
| 1 | `--lx-radius-xs/sm/md/lg/xl`（4/6/8/10/12） | 七档混用 | **废弃** | 迁移到 0；微型内嵌件→`2xs`；引用处逐个清 |
| 2 | `--lx-radius-2xs` | 2px | **保留** | 唯一非零非药丸档（开关、小徽标） |
| 3 | `--lx-radius-full` | 9999px | **保留** | 药丸标签/状态徽章专用 |
| 4 | `--lx-shadow-card/-card-hover/-sm/-md/-lg/-xl/-login-card-shadow` | 7 个 token | **废弃** | 卡面改底色分层；登录卡改纯色+描边 |
| 5 | `--lx-shadow-dropdown` | 有 | **保留** | 全站唯一阴影，只给浮层 |
| 6 | `--lx-focus-ring`（3px 光晕） | 有 | **修订** | 换 Carbon 双环：2px `--lx-focus-outline` + 1px 白内衬；`design-tokens-a11y.test.ts` 同步 |
| 7 | `--lx-primary` 及 50–900 阶 | #2e6f8e 系 | **保留** | 对比度闸门已过，不换色 |
| 8 | `--lx-success/danger/warning/info` 族 | 有 | **保留** | |
| 9 | `--lx-text-1…4`（slate 阶） | 有 | **保留** | 相当于 Carbon Gray 阶的中文环境实现 |
| 10 | `--lx-surface` / `--lx-surface-muted` | 无统一 token（散在 sider-bg 等） | **新增** | 三层分层语义（背景/L1/L2），先归拢再引用 |
| 11 | GROUP_TONE 业务分类色 | 有 | **保留** | Carbon 单一 accent 的书面例外：业务编码非装饰 |
| 12 | IBM Plex 字体族 | 无 | **不采纳** | 系统栈成本更低；纪律在网格不在字形 |
| 13 | 底边线输入框（bottom-border-only） | Arco 包框 | **不采纳** | Arco DOM 强耦合，类名陷阱前科；焦点改双环即可 |
| 14 | 48px 通用控件高 / Display 300 细字重 | 28–32px / 无 | **不采纳** | 中文后台密度更高；中文无稳定细体 |
| 15 | tnum 等宽数字 | 无 | **新增** | 表格数字、金额、工时统一 `tabular-nums`（取自 Stripe） |
| 16 | 8px 网格间距纪律 | 无成文 | **新增** | 间距只取 2/4/8/12/16/24/32/48 |
| 17 | 700 字重 | 个别残留 | **修订** | 收敛 600；中文粗体发虚 |

### 落地顺序（每步独立可编译、可回退）

1. **新增** #10/#15/#16：建 surface token + tnum + 网格规约（纯增量，零风险）。
2. **修订** #6：焦点环双环化 + a11y 测试同步。
3. **修订** #17 + **废弃** #1：字重收敛 + 圆角收直（视觉变化最大的一步，过 `arco-classnames` 闸门）。
4. **废弃** #4：清 7 个阴影 token 的 40 处引用（按页面分批）。
5. 收尾：删全部废弃 token，跑三道闸门（`design-token-hardcode` / `design-tokens-a11y` / `arco-classnames`）+ 亮暗双主题目检。

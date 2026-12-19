# ADR-0038: 设计语言采用 IBM Carbon 骨架并落 DESIGN.md

日期: 2026-12-15
状态: 视觉条款已被 ADR-0040 取代（Carbon 的「卡面零阴影 / 禁渐变 / 单一交互色」不再适用；a11y 闸门与网格纪律继续有效）

## 背景

系统已有克制的企业后台底子（灰蓝主色 #2e6f8e、白底扁平、明暗双主题、WCAG 对比度闸门、反渐变/无毛玻璃性能规约），但缺少一份成文的设计规范，token 七档圆角混用、7 个阴影 token + 40 处 box-shadow 引用散落、焦点环与字重无统一纪律。经 54 套参考设计对比（IBM Carbon / Stripe / Coinbase 候选），Carbon 的「灰阶分层出深度、单一交互色、a11y 一等公民、生产密度」与现有方向完全同路。

## 决策

1. 以 IBM Carbon 为骨架，落在仓库根 `DESIGN.md`（含 9 节规范 + token 修订清单 + 5 步落地顺序）。
2. Carbon 特性逐条裁决：采纳（0px 直角、灰阶分层、8px 网格、字重收敛 600）、调整（焦点环 3px 光晕 → 2px+1px 双环）、不采纳（IBM Plex 字体、底边线输入框、48px 控件高、300 细字重——中文环境与 Arco 底座约束）。
3. 从 Stripe 只取一条：表格/金额数字 `tabular-nums`。
4. 既有资产全部保留：`--lx-primary` 色阶、GROUP_TONE 业务分类色（作为 Carbon「单一 accent」的书面例外）、语义状态色族。
5. 废弃 7 个阴影 token 与 5 档圆角 token，按 DESIGN.md 附录清单分 5 步迁移，每步独立可编译可回退。

## 后果

- 视觉变化最大的两步：圆角收直、卡面去阴影（约 40 处引用迁移）。
- `design-tokens-a11y.test.ts`（焦点环）、`arco-classnames.test.ts`、`design-token-hardcode` 闸门在步骤 2/3/5 各需同步。
- 后续所有 UI 改动以 `DESIGN.md` 为唯一视觉真相来源；本文不再展开细节。

# ADR-0035: 界面一致性三则——操作列固定、设置项按语义控件化、侧栏分区收敛

- 状态：已接受（Accepted）
- 日期：2026-12-14
- 关联：`frontend/src/app/__tests__/table-operation-fixed.test.ts`、`frontend/src/features/system/settings-field.ts`、`frontend/src/features/system/pages/settings.tsx`、`frontend/src/config/navigation.tsx`、`frontend/src/components/AppSider.tsx`、`frontend/src/app/arco-overrides.css`、ADR-0026、ADR-0034

## 背景

一轮用户反馈里三件事被同时提出，都是「同一类界面在不同页面做法不一致」：

1. 考勤月报的「逐日明细 / 确认 / 撤销确认」等按钮在表格操作列，横向滚动后按钮被滚出视口，必须先滚回去才能点。全站 42 处表格操作列只有 1 处固定。
2. 系统设置页所有配置项（含开关、数字、时间、颜色）都渲染成同一个文本 `Input`，用户不知道能填什么、填了合不合法；而 `system_setting` 表只有 `key/value/label/description/group`，**没有类型列**。
3. 侧栏「太空白」：`考核` 分组只有一个入口却单开一组（一个组占掉整块纵向空间），其余分组之间也没有任何视觉分隔。

## 决策

### 一、操作列一律 `fixed: 'right'`

- **约定**：任何 `title: '操作'` 的列必须同时带 `fixed: 'right'`。操作列是「行级动作」的唯一入口，不该依赖横向滚动位置。
- **固化方式**：`app/__tests__/table-operation-fixed.test.ts` 扫描全仓 `title: '操作'` 的列定义，要求其后 8 行内出现 `fixed: 'right'`。这是扫描型闸门而非运行时断言——新页面漏加会直接红，成本最低。
- **类型坑**：`fixed` 是字面量联合类型，在展开数组（`...[...]`）或未标注类型的 `columns` 常量里会被推成 `string`，需给 `columns` 显式类型（`TableColumnProps<T>` / `ProTableColumn<T>`，Arco 未导出 `ColumnProps`）或在字面量处 `as const`。

### 二、设置项按 key 语义解析控件（不新增类型列）

- **口径唯一来源**：`features/system/settings-field.ts#resolveSettingControl(key)` → `text | number | switch | select | time | duration | color`。判定依据是 key 的语义与既有约定（`*_enabled` → switch、`*_minutes`/`*_days`/`*_hours` → number、`default_work_start` → time、`theme_color` → color…），并在同模块内维护数字边界（`NUMBER_LIMITS`）与单位（`numberSuffix`）。
- **不为控件化加表字段**：`system_setting` 是纯 KV，加 `type`/`min`/`max` 列会让「读设置」这条热路径依赖新列，且历史数据全为 NULL 还得回填。类型属于**界面契约**，不是业务数据，放在前端单点维护即可（后端仍是「字符串进、字符串出」）。
- **值编解码集中**：`parseNumberValue/formatNumberValue`、`parseBooleanValue`、`parseDurationValue/formatDurationValue` —— 库里一律存字符串（`'true'`/`'30'`/`'480'`），控件只做展示层转换，保存时写回字符串，**不改变后端任何契约**。
- **遗留键必须隔离**：线上库里存在 `companyName`（vs `company_name`）、`loginFailMax`（vs `login_max_attempts`）、`workTimeStart`（vs `default_work_start`）、`historyTestKey` 等历史/测试键，其中多数后端从未消费。设置页主区**只渲染生效键**，遗留键收进「历史遗留配置（不生效）」只读卡片并用 `supersededBy()` 标注「→ 现行键」。若把遗留键也做成可编辑控件，等于让用户改一个永远不生效的值。

### 三、侧栏按六域收敛（不再为单入口开一组）

- **分组只按业务域**（ADR-0026）：常用 / 人员 / 考勤 / 排班 / 报销 / 系统。原 `考核` 分组取消，`绩效管理` 作为**人员组的平级叶子**（它服务的是「人」这条链路，不该自成一组）。
- **「空白」的解法是提高信息密度，不是加装饰**：`.side-group-title` 加分隔细线、`.side-menu` / `.side-item` 内边距压缩（`7px 12px`、gap 9、图标 16px）、`side-item` 圆角走 `--lx-radius-sm`；折叠态隐藏分隔线与搜索入口。
- **补一个搜索入口**（`IconSearch` → 命令面板），比继续往侧栏塞入口更有效：入口数量增长时，用户找东西靠搜而不是靠扫。
- **配色不变**：分组点仍取 `GROUP_TONE`（ADR-0028），本次不引入新色相；「空白」不等于「缺颜色」，靠留白与分隔线解决。

## 后果

- 正向：行级动作始终可点；设置项一眼看得出该填什么、边界在哪；侧栏一个分组对应一个业务域，「绩效考核」不再漂浮在薪资子菜单里。
- 正向：设置类型不落库，后端零改动；遗留键进入只读区后，用户可以判断「这个值到底有没有用」。
- 代价：新增设置项必须在 `settings-field.ts` 登记语义（否则回落 `text`），且 `settings-field.test.ts` 的表驱动用例覆盖线上真实键——**新增键不加用例会失去保护**。
- 代价：操作列固定会占用右侧约 160–220px 宽度，窄屏表格可横向区域变小；这是刻意取舍（动作可达 > 一屏多显示一列）。

## 已知坑

- 固定列的背景会盖住横向滚动的单元格，表格若自定义了行背景（斑马纹、选中态）需同步 `--lx-*` token，否则固定列与滚动区出现色差。
- 设置页保存 `themeColor` 后要同时调用 `useAccentStore.setAccent()`（ADR-0034）：只写库不切换，用户会以为「保存了但没生效」。
- 侧栏分组若再出现「一个入口一组」，正确做法是把它并入语义最近的域，或让它作为既有域的叶子，**不要**为它恢复独立分组。

## 修订（2026-12-14，ADR-0036）

本文档 §三「侧栏按六域收敛」只解决了「单入口开一组」和「留白零散」，没有解决**层级语义**问题：同一层里混着「可展开枝干」与「直接跳转的页面」。侧栏已按 ADR-0036 重构为「域（可折叠）→ 域内分组（只做扫读）→ 页面（唯一可跳转）」；§一（操作列固定）与 §二（设置项按语义控件化）继续有效。

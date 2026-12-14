# ADR-0037: 工作台按部门取数 + 出勤趋势改用 ECharts

- 状态：已接受（Accepted）
- 日期：2026-12-14
- 关联：`backend/src/dashboard/dashboard.service.ts`、`backend/src/dashboard/dashboard.controller.ts`、`backend/src/common/data-scope.service.ts`、`frontend/src/lib/dashboard-trend.ts`、`frontend/src/lib/chart-palette.ts`、`frontend/src/components/TrendChart.tsx`、`frontend/src/app/(dashboard)/page.tsx`、ADR-0010、ADR-0034

## 背景

工作台是登录后的第一屏，但三处口径/呈现有问题：

1. **只有全公司口径**：KPI（在职/出勤/待审/加班）与出勤趋势图都是全公司聚合，部门经理看不出「我这周到底怎么样」。用户的原话是「你这个是所有的，不是按照部门显示的」。
2. **图表是手写堆叠柱**（零依赖）：
   - 没有坐标轴，只有一排间距 5 天的日期文字，柱子落在哪天全靠数；
   - 悬停只靠 HTML 原生 `title`——要**准确指到 8px 宽的柱子**、且有约 1 秒延迟，实际体验等于「移上去没有反应」；
   - 图例是静态装饰，不能单独隐藏某一类。
3. **首屏入场动画**把卡片从 `opacity: 0` 淡入，首帧/慢机上看起来就是「卡片没样式、文字错位」——用户报的「样式乱了」很可能就包含这个瞬间。

## 决策

### 一、整页跟随部门（不是只让图跟着变）

- `GET /dashboard/stats`、`/dashboard/attendance-trend`、`/dashboard/department-stats` 都接受 `departmentId`，前端一个下拉同时驱动三者；面板副标题与 KPI 说明同步改口径文案（「统计口径：客服部（含子部门）」「客服部累计」）。
- 同一屏内**不允许存在两种口径**：只让图跟随会造成「在职 82 人」与「部门趋势」并排，比不筛选更误导（这正是选项 B 被否掉的理由）。
- 传部门时先展开「本部门 + 全部子部门」（`DataScopeService#descendantsOf`，一次查全表在内存建树，O(1) 查询）：

  ```
  appliedIds = descendantsOf(departmentId) ∩ visibleScope.ids   // scope.all 时不做交集
  ```
- **数据隔离铁律（ADR-0010）在这里的落地**：显式筛选只能缩小、不能绕过可见范围；交集为空时 `appliedIds = []` → `in: []` → 所有指标恒为 0（fail-closed）。**不允许**「查不到就退回全公司」。
- 返回 `departmentScope: { all, visibleIds, appliedIds }`，前端据此**限定下拉可选范围**：受限用户看不到「研发部」这个选项，也就不会选了之后发现是 0（数字为 0 与「无权看」在界面上无法区分，这是最容易被误读的状态）。
- 非法 `departmentId`（非数字/≤0）在 controller 层被丢成「未指定」，不让脏查询串变成 `in: [NaN]`（Prisma 会直接 500）。

### 二、趋势图换 ECharts（按需加载）

- 用 `echarts/core` + `BarChart / GridComponent / TooltipComponent / LegendComponent / CanvasRenderer` 精细注册，`import()` 动态加载。不用 `import * as echarts from 'echarts'`（会打进地图/关系图/3D，约 1MB）。
- **类目轴是完整的每一天**（后端本就补齐 0 值日）：只画有数据的天会让相邻两根柱相差好几天，「日期看着是错的」正是这么来的。
- `tooltip.trigger = 'axis'`：整列可命中，指针不用精确落在柱子上；提示框内容是日期 + 星期 + 四类计数 + 合计。
- 图例交给 ECharts（点击可隐藏某类），不再维护一份静态图例。
- **颜色不进图表模块**：`lib/chart-palette.ts` 从 `--lx-*` 读值，监听 `data-theme` / `data-accent`（ADR-0034）后重读。回退色只能声明在 `lib` 一处（`design-token-hardcode` 闸门禁止 features/app/components 出现 hex），与 `lib/design-tokens.ts` 的 `LIGHT_FALLBACK` 同性质。
- **口径抽成纯函数**（`lib/dashboard-trend.ts`）：`buildTrendOption` / `summarizeTrend` / `trendTooltipHtml` 不依赖 DOM，jsdom 里可断言「轴完整、四系列堆叠、提示含合计」。ECharts 在 jsdom 里无法初始化（没有 canvas 尺寸），组件测试用 stub 替换图表本身。

### 三、去掉首屏入场动画

`dsh-rise`（`opacity: 0` + `translateY(8px)`，Stagger 60ms）整块删除。淡入对「读数字」零增益，却让首帧变成「半透明错位卡片」——被截图取证时会当作样式损坏。`StatCard` 的 `stagger` prop 随之删除。

## 后果

- 正向：部门维度一次点击可切；KPI / 图表 / 部门分布永远同口径；受限用户不会点到看不见的部门。
- 正向：悬停即时出数（不再依赖原生 title 的延迟），轴、图例、自适应 Y 轴都是图表库的标准行为。
- 代价：包体增加 echarts（gzip ≈ 100KB，且只在进工作台时异步加载）；`pnpm-lock.yaml` 多一份依赖。
- 代价：新增口径要同时维护「纯函数 + ECharts option」两层，改口径先改 `lib/dashboard-trend.ts`，不要在组件里散写 formatter。

## 已知坑

1. **ECharts `tooltip.formatter` 只接受 `string` / `HTMLElement`**：早期版本返回 `string[]`，提示框会以 `display: block` 出现但**内容为空**（一个空白小方块）。用户视角就是「移上去什么都不显示」。手机版/旧版 ECharts 文档里 `string[]` 也从未生效过。
2. **`Page.captureScreenshot({ captureBeyondViewport: true })` 会触发 resize**，ECharts 收到 resize 会关闭 tooltip——用截图验证悬停时，必须裁到 hover 前，或改用 `dispatchAction({ type:'showTip', x, y })` 取证。
3. 单会话单 token：用 curl 重新登录会让浏览器里的旧 cookie 失效，截图脚本随即跳登录页；每次 curl 登录后要把 cookie 同步给截图脚本。
4. `attendanceCount`（今日出勤）按**北京业务日**统计，种子数据不覆盖当天时恒为 0，这不是筛选失效——用趋势图最后一天的数据交叉验证。

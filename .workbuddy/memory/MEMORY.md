# 雷犀管理系统 — 项目长期记忆

> 详细背景见 `docs/adr/`（ADR 编号引用）与 `.workbuddy/memory/YYYY-MM-DD.md` 日志；本文件只留「会踩坑的硬约束」。

## 结构 & 栈
- pnpm workspace：`backend/`(@lei/backend, NestJS10+Fastify+Prisma6+MySQL8.2)、`frontend/`(@lei/frontend, Next14 App Router+React18+Arco)、`shared/`(Zod)。`pnpm-workspace.yaml` 显式列三者，包名与目录名解耦。
- 辅助：`docs/`(ADR/tickets/spec)、`legacy/`(只读归档)、`scripts/`、`prototypes/`；`.trae/` 属其他工具，不动。
- 端口：前端 4000 / 后端 4001。TDD：改 `src/**/*.service.ts` 先写同名 spec。

## 迁移与部署（ADR-0017）
- 迁移基线 `0_init`，**禁止 `db push`**，schema 变更只走 migration；`_prisma_migrations` 不得手改，仅可用官方 `prisma migrate resolve --applied` 修复。
- 启动 `backend/entrypoint.sh` 必跑 `migrate deploy`；种子仅 `SEED_ON_BOOT=true`（生产 false）。回滚靠事前 `mysqldump`。
- pnpm 11：构建白名单只能用 `pnpm-workspace.yaml#allowBuilds`（`onlyBuiltDependencies` 已废弃并静默忽略）。前端镜像用 `next start`（workspace 下 standalone 依赖悬空）。
- 存量数据回填 = 只含 DML 的幂等 migration，且**不得改 `updated_at`**（否则撑大 ApprovalReconciler 的重放窗口）。

## 后端口径（单一来源，勿另写一份）
- 跨模块只走 token 注入（`APPROVAL_CLIENT`/`NOTIFICATION_CLIENT`），`common/module-boundary.spec.ts` 扫 import 强制。
- 日报状态 `attendance/daily-status.ts#resolveDailyStatus`（merge/审批监听/申诉三处委托）；加班日类型 `engine/workday-calendar.ts#resolveDayType`；加班转调休 `overtime-conversion.ts`；补卡值域 `punch-makeup-type.ts`；月假 `vacation-monthly.ts`（前端同口径 `lib/vacation-type.ts`）。
- 加班：`holidays` 存日类型；日报三桶 `overtime_{weekday,weekend,holiday}_minutes`；加班=min(已批申请,实际)，无申请即 0；休息日/法定无排班到岗也生成日报。`vacation_types.is_paid` → `unpaid_leave_days` → 月报 → 算薪 `noLeave`；餐补按 `monthly.work_days`。
- 月报写 = CAS：`updateMany({employeeId,month,status:'draft'})` 命中 0 再 create；锁键 `attendance:monthly:{employeeId}:{month}`。
- 金额用「分」整数（`common/money.util.ts`），落库才转 Decimal；有「明细累加 == 批次总额」对账断言。
- 时区：业务日 UTC 午夜，取年月用 `getUTC*`；「当前年月」判断必须按北京时间。
- 数据隔离：显式部门过滤与可见范围**取交集**，范围为空 fail-closed。
- 审批人解析四处同源（`notifyApproversForNode`/`canUserApprove`/`buildTodoWhere`/`ApprovalReminderService`）；`type='user'` 无 `user_id` fail-closed；`startInstance` 必透传 `userId`+`approvalGroupId`（引擎只读这两个键）。
- 职责授权 `role_workflows`(workflow_id, role_id)：同一角色可绑同模块多条流程；批量写 `PUT /approval/role-bindings/batch`；业务错误明细只能用 `detail`（message 会被 `error-messages.ts` 覆盖）。
- 绩效/算薪三项（ADR-0032）：周期级 `PerformanceCycle.scoreMode`（hybrid 默认 / manual / auto），口径 `performance/engine/score.ts#resolveScore`（manual 不查目标，非法值回落 hybrid）；改薪预览 `GET /employees/:id/salary-preview`（`employees/salary-preview.ts`，只换 base 项）；绩效奖金 `payroll/engine/payroll-engine.ts`（系数 S1.5/A1.2/B1.0/C0.7/D0.4 × 基准 800，无评级不发，基准 0 = 关闭）。
- 工资条签字（ADR-0033）：口径 `payroll/payslip-signature.ts`（click/handwriting，3018/3019/3020，笔迹按**文件头**校验 + ≤512KB）；`signMyPayslip` 复用二级密码门禁、`payslipSignature.upsert`（click 重签清旧图）、笔迹走 `FilesService` 存 `/uploads/payslip-signature/`；读取回 `imageDataUrl`（打印窗口不继承登录态）；管理端只读无代签。新增错误码必须同步 `error-messages.ts`（`Record<ErrorCode,string>` 缺键直接编译失败）。前端自研 `SignaturePad`（canvas 初始化必须用 **callback ref**，Arco Modal portal 延迟挂载会让 useEffect 拿不到节点；features 下禁硬编码 hex，色值走 token）。**笔迹固定「白纸 + 深墨」**（`--lx-signature-paper`/`--lx-signature-ink`，亮暗同值，初始化与「清空」都 `fillRect` 补纸面）：曾用 `--lx-text-1`/`currentColor` 当墨色 + 透明底导出，暗色下是近白笔迹，打印到白纸即不可见（状态却仍是 signed）。样式对照页：仓库根 `工资条签字样式说明.html`，改样式须同步。

## 前端样式
- Arco 类名先取证（`node_modules/@arco-design/web-react/dist/css/arco.css` + `es/<Comp>`）：Input 是 `.arco-input-inner-wrapper > input.arco-input`，**无 `.arco-input-wrapper`**。闸门 `app/__tests__/arco-classnames.test.ts`（`.arco-*` 必须存在 + `.lx-*` 必须被引用）。
- 特异性：状态类带 `:not(.arco-btn-disabled)` 为 (0,2,0)，单类选择器恒输 → 需补 `.arco-btn` 前缀；同权重靠加载顺序，非必要不加 `!important`。
- 色值一律走 `--lx-*` token（`:root`/`[data-theme="dark"]` 成对），`design-tokens-a11y.test.ts` 有对比度闸门。
- 不用就删（Ribbon/Steps/Transfer/Cascader 等 0 使用）；禁通配符清焦点（`.x *:focus-within`）；整站禁 `backdrop-filter`；浮层禁 scale 入场。
- `GROUP_TONE`（`config/navigation.tsx`）是唯一分类配色：业务域全用品牌蓝、系统域中性；禁装饰性 AI 味（hue 渐变、光团、玻璃卡、时段问候、每入口一色）。侧栏一级域 6 个（2026-12-15 二次重组）：工作台（单项域直跳）/审批（我的审批/流程配置）/人事（组织/员工档案/薪酬与绩效）/考勤（我的考勤/考勤管理/排班与班组/规则与设备）/报销/系统。侧栏无数字角标，域图标 28px tile 用 tone 色底。
- Arco Select：`options` 数组的 `filterOption` 里 option 是 React 元素，搜索串须塞 `option.extra`；Select 完全受控，onChange 必须自维护乐观值。
- **主色可切换（ADR-0034）**：6 套预设，`lib/theme-accent.ts` 只存展示用 id/名称/亮暗基色（**不派生色阶**），完整色阶在 `globals.css` 的 `[data-accent="x"]` / `[data-theme="dark"][data-accent="x"]` 静态成对声明（teal = `:root` 默认，必须与 `ACCENT_PRESETS.teal.light` 同值）；`store/accent.ts#applyAccent` 是唯一 DOM 写入点（只写 `<html data-accent>`），本机偏好 `localStorage: lx_accent`，系统设置 `themeColor` 只作全局默认（本机有偏好不覆盖）。**新增色板要三处同改**：CSS 亮暗两块 + `ACCENT_PRESETS` + `design-tokens-a11y` 闸门清单。`lib/design-tokens.ts` 的 MutationObserver 必须含 `data-accent`，否则 Arco `token.colorPrimary` 不跟随。
- **工作台统计口径（ADR-0037）**：`/dashboard/{stats,attendance-trend,department-stats}` 接 `departmentId`，生效集合 = 本部门+子部门 ∩ 可见范围，交集空 → `in: []` 恒 0（不许退化全公司）；出参 `departmentScope` 供前端限定下拉。趋势图 `lib/dashboard-trend.ts`（纯函数 option/汇总）+ `components/TrendChart.tsx`（echarts/core 按需 import）。**ECharts `tooltip.formatter` 只收 string/HTMLElement，返回 string[] 会得到空白提示框**；图表回退色只能在 `lib/chart-palette.ts`（闸门禁 components 下 hex）；`captureScreenshot({captureBeyondViewport})` 会触发 resize 关掉 tooltip，验证悬停用 `dispatchAction({type:'showTip',x,y})`。首页不要做 opacity 入场动画（首帧=卡片半透明错位）。
- **侧栏层级（ADR-0036）**：真值 `NAV_DOMAINS`（域→分组→页面），`NAV_TREE` 派生；一级域可折叠（`localStorage: lx_side_domains`，当前域强制展开）、二级分组不可点击、三级页面唯一可跳转；面包屑三级、`parentReturnFor` 必须递归（分组在第 2 层）。旧 `.side-parent/.side-children/.sp-*` 已删。
- **界面一致性（ADR-0035）**：任一 `title: '操作'` 列必须 `fixed: 'right'`（闸门 `app/__tests__/table-operation-fixed.test.ts` 扫 8 行内；`fixed` 是字面量联合，columns 需 `TableColumnProps<T>`，**Arco 无 `ColumnProps`**）。设置项控件由 `features/system/settings-field.ts#resolveSettingControl(key)` 按 key 语义判定（表无类型列，库内仍存字符串）；遗留键（`companyName`/`loginFailMax`/`workTimeStart`/`historyTestKey`）进只读区不入主区。侧栏分组只按业务域，单入口不开新组（`考核` 组已撤，绩效管理是人员组叶子）。

## 本地环境
- 账号 `admin/123456`（全权）、`staff/123456`；密码强度默认 weak。
- 种子：`prisma/seed.ts` → `seedRealData()`（`seed-real-data.ts` 只导出，直接跑无效）。
- Redis：`"D:\Program Files\FlyEnv-Data\env\redis\redis-server.exe" --port 6379 --requirepass 123456`；后端 `cd backend && npx dotenv -e ../.env -- node --watch --require ts-node/register src/main.ts`。
- 登录：HttpOnly cookie `access_token` + `X-CSRF-Token`；CsrfGuard 自行从 cookie 验 JWT（不依赖守卫顺序）；5012/5013 前端换 token 重放一次。
- 登录错误文案集中在 `common/error-messages.ts`（覆盖 service message）。本地库 `leixin_v2` 已按基线重建，旧库备份 `leixin_v2_old_backup`。

## 提交纪律
- 临时产物放 `.workbuddy/scratch/`（gitignore）；提交信息中文、分条列根因+验证；含反引号必须 `git commit -F <file>`。

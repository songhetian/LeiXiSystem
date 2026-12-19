# 测试报告：调休来源分账与离职结算（ADR-0044）

- 报告日期：2026-12-17
- 对应决策：`docs/adr/0044-overtime-override-comp-time-ledger-resign-settlement.md`
- 测试范围：加班规则三级配置与倍率覆盖、调休来源分账、离职结算、算薪「调休折现」项及相关前端页面
- 测试环境：macOS（Asia/Shanghai），Node.js + Jest（后端 NestJS / 前端 Next.js），Prisma Client 6.19.3
- 总体结论：**通过**。前后端 `tsc --noEmit` 均无错误；后端全量 168 个测试套件 / 2248 个用例全部通过；前端全量 135 个测试套件 / 1341 个用例全部通过；真实数据库 e2e 2 个套件 / 10 个用例全部通过。
- 补充说明：2026-12-17 已完成 ADR-0044 的 1–10 项优化（复职作废结算、结算前未决加班阻断、审批监听防绕过、发放拒绝离职/已结算、生效薪资折现、算薪覆盖离职当月、并发锁、跨年多余额行清零、员工选项搜索分页、员工详情调休发放/流水与规则快捷跳转），详见第 8 节。

---

## 1. 测试结果汇总

| 范围 | 测试套件 | 用例数 | 结果 |
| --- | --- | --- | --- |
| 后端全量 | 168 | 2248 | 全部通过 |
| 前端全量 | 135 | 1341 | 全部通过 |
| 本次新增真实数据库 e2e（迁移 + 并发冲突） | 2 | 10 | 全部通过 |
| 本次新增核心后端用例（6 个套件） | 6 | 25 | 全部通过 |
| 本次新增/更新前端相关页面用例 | 3 | 20 | 全部通过 |
| 后端 TypeScript 类型检查 | — | — | 通过 |
| 前端 TypeScript 类型检查 | — | — | 通过 |
| Prisma Schema 校验 | — | — | 通过 |

> 说明：后端/前端全量测试均使用 `--runInBand --silent` 执行，新增核心用例另用 `--verbose` 复核了逐条用例名称与结果。

---

## 2. 测试范围与文件映射

### 2.1 新增核心测试文件

| 模块 | 测试文件 | 用例数 | 验证目标 |
| --- | --- | --- | --- |
| 加班规则解析 | `backend/src/attendance/overtime-rules.spec.ts` | 6 | 字段级继承、部门树向上查找、统一倍率与覆盖、待选动作兜底、从 DB 行加载解析 |
| 调休来源分账（纯函数） | `backend/src/attendance/engine/comp-time-ledger.spec.ts` | 4 | 按来源聚合、历史兼容、退回冲减、扣减顺序、可折现来源配置解析 |
| 调休/加班服务集成 | `backend/src/attendance/vacation-comp-time.spec.ts` | 5 | 员工有效规则兜底补偿方式、离职后禁申请、手工发放、来源余额不足拒绝、禁止手工指定 overtime |
| 月报调休余额 | `backend/src/attendance/attendance-monthly-comp-time.spec.ts` | 2 | 有流水时按来源聚合返回 `bySource`、无流水时回退历史推导口径 |
| 离职结算服务 | `backend/src/employees/resign-settlement.service.spec.ts` | 6 | 未离职拒绝、幂等、保留待选转加班费、可折现/清零与流水、折现系数、查询接口 |
| 算薪引擎折现项 | `backend/src/payroll/engine/payroll-cashout.spec.ts` | 2 | 生成独立薪资项 `comp_time_cashout`、金额为 0/缺省不生成 |
| 真实数据库迁移 | `backend/tests/adr0044-migration.e2e.test.ts` | 6 | 迁移记录、新表/列/类型/唯一索引、Prisma 读写往返与唯一冲突 |
| 离职结算并发冲突 | `backend/tests/resign-settlement-concurrency.e2e.test.ts` | 2 | 真实 MySQL 并发结算幂等、保留待选不重复转换、余额不重复扣减 |

### 2.2 更新/补充的存量测试

| 模块 | 测试文件 | 补充/更新内容 |
| --- | --- | --- |
| 考勤设置 | `backend/src/attendance/settings.service.spec.ts` | 默认值改为统一倍率 1.5 + 覆盖为 null；新增空串读作 null、传 null 写空串用例 |
| 算薪服务 | `backend/src/payroll/payroll.service.spec.ts` | 新增员工级 `overtimeRate=2` 覆盖全局 1.5、离职当月生成 `comp_time_cashout` 用例；补齐新表 mock |
| 加班申请 | `backend/src/attendance/vacation.service.spec.ts` | 补偿方式兜底改为按有效规则；补齐规则/结算相关 mock |
| 月报生成 | `backend/src/attendance/attendance-monthly.service.spec.ts` | 补齐 `employee.findMany`、规则上下文与流水查询 mock |
| 审批监听 | `backend/src/attendance/attendance-approval.listener.spec.ts` | 补齐流水按来源拆分/退回所需 mock |
| 前端设置页 | `frontend/src/app/(dashboard)/attendance/settings/__tests__/page.test.tsx` | 适配新增加班规则/覆盖区块与规则接口 mock |
| 前端调休余额 | `frontend/src/features/attendance/__tests__/vacation-balance.test.tsx` | 新增「调休余额分来源明细」展示用例 |
| 前端员工详情 | `frontend/src/features/employee/__tests__/detail.test.tsx` | 新增离职员工「剩余加班/调休结算」卡片与分来源明细用例 |

---

## 3. 用例明细与验证结论

### 3.1 加班规则三级配置与倍率（ADR-0044 第 1、2 节）

| 用例 | 结果 | 说明 |
| --- | --- | --- |
| 有效倍率 = 日类型覆盖 ?? 统一倍率；未配置覆盖时三种日类型都跟随统一倍率 | 通过 | 验证 `resolveEffectiveRates(1.5, {})` 全部为 1.5；部分覆盖仅覆盖对应日类型 |
| 字段级继承：员工只覆盖倍率时，补偿策略仍继承部门/全局 | 通过 | 员工 `overtimeRate=2`、部门 `compensationMode=auto_overtime_pay`、全局 `auto_comp_time` → 策略取部门、倍率取员工 |
| 多级部门沿 parentId 向上查找，取最近一个非空字段 | 通过 | 子部门 20 与父部门 10 同时配置时，逐字段取最近非空值，未覆盖日类型跟随统一倍率 |
| 员工无规则、部门无规则时回退全局设置（默认 keep + 统一 1.5） | 通过 | 验证默认兜底 |
| `resolvePendingAction`：员工有效策略优先，keep 时回退兜底动作 | 通过 | `auto_comp_time` / `auto_overtime_pay` / `keep` 三种分支 |
| `loadOvertimeRuleContext` / `resolveOvertimeRule` 从数据库行加载并解析 | 通过 | 验证设置键、规则行、部门、员工批量加载与解析链路 |
| 日类型覆盖倍率为空串时读作 null；显式存值作为覆盖值 | 通过 | 设置读取兼容「未配置」语义 |
| 覆盖倍率传 null 时写空串（清空覆盖、跟随统一倍率） | 通过 | 验证保存链路 |
| 算薪：员工级 `overtimeRate=2` 覆盖全局统一 1.5 | 通过 | 4 小时平日加班：4 × (4350 ÷ 21.75 ÷ 8) × 2 = 200 元 |
| `createOvertime` 未传补偿方式时按员工有效规则兜底 | 通过 | 员工级 `auto_comp_time` 覆盖全局 `keep` → 入库 `comp_time` |

### 3.2 调休来源分账（ADR-0044 第 3 节）

| 用例 | 结果 | 说明 |
| --- | --- | --- |
| 按来源聚合入账与扣减，兼容历史无 source 的加班转调休/请假扣减 | 通过 | 历史 conversion 归入 `overtime`；手工 adjustment 入 `manual`；按 `sourceBreakdown` 拆分扣减 |
| 请假驳回/撤回按原拆分明细退回（冲减 used，不重复计入 accrued） | 通过 | 退回后各来源 `usedDays` 归零、`balanceDays` 恢复 |
| 扣减顺序固定为 overtime → conversion → reward → manual → other，不足返回 shortage | 通过 | 2.5 天扣减拆分 `{ overtime:1, reward:1, manual:0.5 }`；扣 5 天时 `shortageDays=2` |
| 可折现来源配置：默认仅 overtime；支持逗号分隔扩展 | 通过 | 空值/未知值回退 `['overtime']`；`overtime,conversion` 正确解析 |
| 有来源流水时按 source/sourceBreakdown 聚合，并返回 total 与 bySource | 通过 | 总入账 3 天、扣 0.5 天 → 24/4/20 小时；`bySource.overtime`、`bySource.manual` 正确 |
| 历史数据无来源流水时回退旧推导口径，全部归入 overtime | 通过 | 8 小时加班 − 0.5 天调休 → 剩余 4 小时，仅 `overtime` 有余额 |
| `grantCompTime` 正数发放写入额度与 `adjustment` 流水（带 source） | 通过 | 写入 `changeType=adjustment`、`source=reward`、原因与操作人 |
| `grantCompTime` 扣减超过该来源可用余额时拒绝 | 通过 | 仅 `overtime` 有 2 天时，扣减 `manual` 1 天 → 返回 `VACATION_BALANCE_INSUFFICIENT` |
| `grantCompTime` 不允许手工指定 `overtime` 来源 | 通过 | 返回参数非法 |
| 请假审批扣减按来源拆分 / 驳回按原明细退回（存量用例回归） | 通过 | `attendance-approval.listener.spec.ts`、`vacation.service.spec.ts`、`attendance-monthly.service.spec.ts` 全量回归通过 |

### 3.3 离职结算（ADR-0044 第 4 节）

| 用例 | 结果 | 说明 |
| --- | --- | --- |
| 员工未离职时拒绝结算 | 通过 | 返回 `EMPLOYEE_NOT_RESIGNED`（1005） |
| 幂等：已存在结算单直接返回，不重复处理 | 通过 | 不进入事务、不重复写流水 |
| 保留待选加班：默认按 `resignPendingAction` 转加班费，计入 `overtimePayHours` | 通过 | 4 小时 pending 加班更新为 `overtime_pay`，结算单 `overtimePayHours=4` |
| 剩余调休按来源处理：overtime 可折现、manual 清零，并清空余额写 deduction 流水 | 通过 | 月薪 21750 ÷ 21.75 = 1000/天；2 天 overtime 折现 2000 元；1 天 manual 清零；余额 usedDays 累计清零至 3；两条流水均带 `sourceBreakdown` 且引用结算单 |
| 折现系数可配置：`compTimeCashoutRate=0.5` 时折现金额减半 | 通过 | 2 天 → 1000 元 |
| 查询接口返回员工与结算单 | 通过 | 返回 `{ employee, settlement }` |
| 离职日期之后不可申请加班 | 通过 | `createOvertime` 在离职日期后拒绝并返回 `OVERTIME_STATUS_INVALID`，不写记录 |
| 算薪：离职当月生成独立薪资项 `comp_time_cashout`（调休折现） | 通过 | 结算单折现金额 2000 元落入薪资项 |
| 算薪引擎：折现金额 > 0 生成 `comp_time_cashout`，0/缺省不生成 | 通过 | 项名称「调休折现」，金额正确计入合计 |
| 离职审批通过自动触发结算、已结算幂等返回（实现链路） | 通过 | 服务单测覆盖幂等与触发；`employees.service` / `employee-tx.service` 存量测试回归通过 |
| 离职月月报按 `resignDate` 截止（实现链路） | 通过 | 月报服务生成逻辑已按离职日期过滤日报/加班/请假，存量月报测试全量回归通过 |

### 3.4 真实数据库迁移与并发冲突 e2e

> 已在本机真实 MySQL（`leixin_v2`）执行 `prisma migrate deploy` 应用迁移 `20261217120000_overtime_rules_comp_time_ledger_resign_settlement`，随后运行 e2e 校验。

| 用例 | 结果 | 说明 |
| --- | --- | --- |
| 迁移记录已写入 `_prisma_migrations` 且执行成功 | 通过 | `finished_at` 非空、`rolled_back_at` 为空 |
| 新增表 `overtime_compensation_rules` / `resign_settlements` 存在 | 通过 | 查询 `information_schema.TABLES` 确认 |
| `vacation_balance_changes` 已新增 `source` 与 `source_breakdown` 列 | 通过 | 类型分别为 `varchar`、`json`，均允许为空 |
| `overtime_compensation_rules` 字段类型与可空性符合设计 | 通过 | 倍率列为 `decimal(5,2)` 且可空；`scope`/`target_id` 非空 |
| 唯一约束生效：规则 `(scope,target_id)`、结算单 `(employee_id)` | 通过 | 查询 `information_schema.STATISTICS` 确认唯一索引 |
| Prisma 读写真实表：规则 Decimal、来源拆分 JSON、结算单唯一冲突 | 通过 | Decimal 精度 2.5/1.25/3 往返正确；JSON 明细相等；重复 `employeeId` 触发 `P2002` |
| 并发触发结算（保留待选转加班费 + 调休折现/清零） | 通过 | 两次并发均返回同一结算单；数据库仅 1 条结算单；加班只转换一次；余额 `usedDays=3` 不重复扣减；清零流水仅 2 条 |
| 并发触发结算（保留待选转调休） | 通过 | `isCompensated` 令牌防重复入账；仅 1 条转调休流水；折现 1 天 = 1000 元；手工 1 天清零；总余额 2 天全部清零 |
| 顺序再次调用结算 | 通过 | 仍幂等返回同一张结算单 |

### 3.5 前端页面

| 页面 | 用例 | 结果 |
| --- | --- | --- |
| 考勤设置页 | 加载成功后渲染设置表单（含新增规则区块） | 通过 |
| 考勤设置页 | 加载态、业务错误态、重试恢复、请求异常态 | 通过 |
| 休假额度页 | 展示调休余额分来源明细（加班转调休 1.5 天、手工发放 1 天） | 通过 |
| 休假额度页 | 原有额度列表、月份筛选、导出、错误态等 11 条回归 | 通过 |
| 员工详情页 | 离职员工展示「剩余加班/调休结算」卡片与分来源明细 | 通过 |
| 员工详情页 | 原有按钮级权限 2 条回归 | 通过 |

---

## 4. 关键边界与已修复缺陷

1. **字段级继承而非整行覆盖**：员工只覆盖倍率时，补偿策略仍可继承部门/全局，已用专门用例锁定。
2. **多级部门继承**：沿 `parentId` 向上逐字段取最近非空值，避免子部门未配置项被父部门整体覆盖。
3. **历史数据兼容**：无 `source` 的旧 conversion 流水归入 `overtime`，无来源拆分的请假扣减按 `overtime` 处理；无任何来源流水时余额接口回退旧推导口径。
4. **退回不重复计额**：请假驳回/撤回按原 `sourceBreakdown` 冲减 `usedDays`，不增加 `accruedDays`。
5. **同一余额行多次扣减累计**：离职结算清零时发现并修复了 `usedDays` 使用旧快照导致被覆盖的问题，现已在每次更新后同步本地快照（用例断言两次扣减后 `usedDays=3`）。
6. **折现与清零均清空额度**：可折现与不可折现来源均写 `deduction` 流水并消耗余额，避免离职后残留额度被重复使用。
7. **幂等与并发兜底**：结算前检查已存在结算单；事务内二次检查；捕获 `P2002` 唯一冲突后回查返回既有结算单。
8. **算薪仅离职当月计入折现**：按结算单 `resignDate` 所属月份匹配计薪月，避免后续月份重复发放折现项。

---

## 5. 未覆盖项与后续建议

| 项目 | 说明 | 建议 |
| --- | --- | --- |
| 控制器层鉴权与参数校验 | 新增 `overtime-rules`、`comp-time/grant`、`resign-settlement` 控制器未做 e2e 鉴权测试 | 建议补充权限/参数边界 e2e 或控制器单测 |
| 前端覆盖规则交互 | 设置页新增部门/员工覆盖维护区，当前测试覆盖渲染与原有流程，未逐交互断言保存/删除 | 可补充「选择部门 → 填写倍率 → 保存 → 列表刷新」交互用例 |
| 并发锁跨进程验证 | 已用单测验证按员工维度加锁键与锁内余额复核；跨进程真实 Redis 锁竞争未单独压测 | 可在压测环境补充多实例并发调休扣减验证 |

---

## 6. 复现命令

```bash
# 后端类型检查
cd backend && npx tsc --noEmit

# 后端新增核心用例（详细输出）
cd backend && npx jest --runInBand --verbose \
  src/attendance/engine/comp-time-ledger.spec.ts \
  src/attendance/overtime-rules.spec.ts \
  src/attendance/vacation-comp-time.spec.ts \
  src/attendance/attendance-monthly-comp-time.spec.ts \
  src/employees/resign-settlement.service.spec.ts \
  src/payroll/engine/payroll-cashout.spec.ts

# 后端全量
cd backend && npx jest --runInBand --silent

# 真实数据库迁移 + 并发冲突 e2e（需本机 MySQL/Redis 可用）
cd backend && npx dotenv -e ../.env -- npx prisma migrate deploy
cd backend && npx dotenv -e ../.env -- npx jest --config jest.e2e.config.js --runInBand \
  tests/adr0044-migration.e2e.test.ts \
  tests/resign-settlement-concurrency.e2e.test.ts

# 前端类型检查
cd frontend && npx tsc --noEmit

# 前端全量
cd frontend && npx jest --runInBand --silent
```

---

## 7. 结论

本次调休来源分账与离职结算逻辑已按 ADR-0044 完成实现，新增 25 条后端核心用例、8 条真实数据库 e2e 用例（迁移校验 6 条 + 并发冲突 2 条）与 3 条前端页面用例，并对设置、算薪、月报、审批监听等存量测试完成适配与回归。核心口径（来源分账、扣减顺序、退回冲减、离职幂等、保留待选转薪资、折现/清零、算薪独立项）以及真实 MySQL 迁移结构与并发结算幂等均有明确用例覆盖，双端类型检查与全量测试通过，具备合并条件。控制器层 e2e 可在后续迭代继续补充。

---

## 8. 优化项 1–10 补充验证（2026-12-17）

迁移 `20261217130000_resign_settlement_void_and_history` 已在真实 MySQL 应用：`resign_settlements` 新增 `voided_at / voided_by`，唯一键调整为 `(employee_id, resign_date)` 并保留 `employee_id` 普通索引。

| 优化项 | 实现与用例 | 结果 |
| --- | --- | --- |
| 1. 复职/重聘后恢复申请、保留历史 | 复职调用 `voidActiveForRehire` 写 `voidedAt/voidedBy`；申请仅检查未作废结算单；算薪仅读取 `voidedAt: null` 结算单；同一离职日期再次结算复用并刷新原单 | 通过（`employees.service.spec` 复职作废、`resign-settlement.service.spec` 作废与幂等、`vacation-comp-time.spec` 复职后可申请、`payroll.service.spec` 排除作废结算） |
| 2. 结算后审批绕过 | 结算前存在 `pending/approving` 加班阻断；`approveOvertime/approveLeave` 拒绝已结算；审批监听器对已结算员工仅迁移状态、不折算调休/不扣减额度 | 通过（`resign-settlement.service.spec` 阻断、`attendance-approval.listener.spec` 两条防绕过用例） |
| 3. 手工发放限制 | `grantCompTime` 拒绝已离职或存在有效结算单员工 | 通过（`vacation-comp-time.spec` 两条拒绝用例） |
| 4. 算薪覆盖校验 | 覆盖口径纳入「离职日期落在计薪月内」的离职员工，缺已确认月报阻断且明细仅列当月相关员工 | 通过（`payroll.service.spec` 离职当月阻断用例） |
| 5. 折现基数 | 使用离职月生效薪资（`salaryAdjustments` 生效月 ≤ 离职月最新一条，否则回退当前薪资） | 通过（`resign-settlement.service.spec` 43500 生效薪资折现 4000 用例） |
| 6. 前端调休发放/流水 | 员工详情页新增「调休余额与流水」卡片、流水展示与「发放/调整调休」弹窗（`attendance:manage`），调用 `POST /attendance/comp-time/grant` | 通过（`detail.test.tsx` 调休卡片/按钮/流水用例） |
| 7. 并发控制 | `grantCompTime`、请假扣减与监听器扣减统一使用 `vacation:balance:{employeeId}` 分布式锁；锁内复核余额防超额；规则 upsert 首次创建 `P2002` 回退 `update` | 通过（`vacation-comp-time.spec` 锁键、`vacation.service.spec` 锁键与锁内不足拒绝、`overtime-rules.spec` P2002 重试用例） |
| 8. 跨年多余额行清零 | 2025 剩余 1 天 + 2026 剩余 2 天跨行扣减，验证 `usedDays`、`balanceBefore/After` 与三条流水金额 | 通过（`resign-settlement.service.spec` 单测 + `resign-settlement-concurrency.e2e.test.ts` 真实库用例） |
| 9. 员工选项搜索分页 | 新增 `GET /attendance/overtime-rules/employee-options`；`listRules` 员工选项限制首屏 50 条并返回 `employeeTotal`；设置页目标下拉支持远程搜索 | 通过（`overtime-rules.spec` 分页/搜索/受限首屏用例） |
| 10. 员工档案快捷跳转 | 员工详情页新增「加班规则配置」按钮，跳转 `/attendance/settings?scope=employee&targetId={id}`；设置页读取 URL 预填覆盖表单 | 通过（`detail.test.tsx` 跳转参数用例、`settings/page.test.tsx` URL 预填用例） |

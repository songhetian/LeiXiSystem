# ADR-0044: 加班规则三级配置、调休来源分账与离职结算（设计稿）

- 状态：已接受（Accepted，2026-12-17 确认实施）
- 日期：2026-12-17
- 关联：ADR-0041、ADR-0042、ADR-0043、`CONTEXT.md`、`schema.prisma`（`VacationType` / `VacationBalance` / `VacationBalanceChange` / `OvertimeRecord` / `SalaryAdjustment`）

## 背景

1. 当前加班费倍率与补偿策略只有全局设置，且倍率拆成平日/休息日/法定三项，不支持「一个统一倍率 + 需要时按日类型覆盖」。
2. 无法按部门或员工单独配置加班补偿策略/倍率（如某岗位固定转调休、离职员工强制转薪资）。
3. 调休只有 `compensatory` 一个类型，余额 = 已批转调休加班 − 已批调休请假，不区分调休来源；实际还有手工发放/调整、年假折算、补偿奖励等其他来源。
4. 员工离职时没有结算逻辑：剩余加班（含保留待选）与剩余调休没有统一处理规则。

## 决策

### 1. 统一加班费倍率 + 日类型可选覆盖

- 新增设置 `overtimeRate`：**统一加班费倍率**，默认 `1.5`；取值 `0~5`，允许小数（`1` = 正常工资，`0` = 不计加班费）。
- 现有 `overtimeWeekdayRate / overtimeWeekendRate / overtimeHolidayRate` 改为**可选覆盖**：
  - 有值 → 用该日类型覆盖值；
  - 为空（未配置）→ 跟随 `overtimeRate`；
  - 兼容：已有保存值保留为覆盖值；未保存过的为空。
- 解析公式：`effectiveRate(dayType) = override(dayType) ?? 统一倍率`。
- 设置页「加班规则」：顶部一个「统一加班费倍率」，下方三个「可选覆盖（留空跟随统一倍率）」。

### 2. 补偿方式与倍率：员工 > 部门 > 全局

- 新增配置表 `OvertimeCompensationRule`：

| 字段 | 说明 |
| --- | --- |
| id | 主键 |
| scope | `department` / `employee` |
| targetId | 部门 id 或员工 id（`scope + targetId` 唯一） |
| compensationMode | `keep` / `auto_comp_time` / `auto_overtime_pay`，可空 = 跟随上级 |
| overtimeRate | 统一倍率覆盖，可空 = 跟随上级 |
| weekdayRate / weekendRate / holidayRate | 日类型覆盖，可空 = 跟随上级 |
| remark | 备注（如「离职结算强制转薪资」） |
| updatedBy / createdAt / updatedAt | 审计字段 |

- **继承规则**（字段级继承，不是整行覆盖）：
  1. 先查员工级规则，非空字段生效；
  2. 再查员工所属部门规则；多级部门沿 `parentId` 向上查找，取最近一个非空字段；
  3. 最后落到全局设置（考勤设置「加班规则」）。
- **生效时机**：
  - 加班申请未选补偿方式时：按申请创建时员工的有效策略兜底，结果写入申请单；
  - 算薪：按员工的有效倍率计算加班费（`PayrollService.createRun` 批量加载全局 + 部门 + 员工规则，逐人解析）；
  - 月报/保留待选超期结算：按员工的有效策略/超期动作执行。
- **稳定性**：规则变更不影响已创建的加班申请（申请单已落 `compensation`）；未决定的保留单在确定/超期结算时按当时有效规则。员工调岗后，已提交申请仍按提交时的部门解析结果。
- **接口与页面**：
  - `GET /attendance/overtime-rules`：全局设置 + 部门覆盖列表 + 员工覆盖列表（分页/搜索）
  - `PUT /attendance/overtime-rules/global`：更新全局
  - `PUT /attendance/overtime-rules/department/:id`、`PUT /attendance/overtime-rules/employee/:id`：新增/更新覆盖
  - `DELETE /attendance/overtime-rules/:scope/:targetId`：恢复跟随上级
  - 考勤设置页「加班规则」增加「部门/员工覆盖」区块；员工档案、部门页可快捷跳转配置。

### 3. 调休来源分账

- **来源枚举** `CompTimeSource`：
  - `overtime`：加班转调休（自动入账，可折现）
  - `manual`：人事手工发放/调整
  - `conversion`：年假/其他假期折算
  - `reward`：离职补偿/特殊奖励
  - `other`：其他
- **记账模型**：不新增独立余额表，复用 `VacationBalance` 总额 + 扩展 `VacationBalanceChange`：
  - 新增字段 `source String?`（入账来源）；
  - 新增字段 `sourceBreakdown Json?`（请假扣减时按来源拆分明细，如 `{ overtime: 0.5, manual: 0.25 }`）；
  - 调休分来源余额 = 按 `source` 聚合入账 − 扣减拆分明细。
- **手工发放/调整**：新增接口 `POST /attendance/comp-time/grant`（`attendance:manage`）：
  - 参数：`employeeId, days(可正可负), source(manual/conversion/reward/other), reason, effectiveDate(默认当天)`
  - 写入 `vacationBalance.totalDays` 与 `VacationBalanceChange`（`changeType=adjustment`，记录 source、reason、操作人）；扣减不允许低于该来源可用余额（不足时报错）。
- **请假扣减顺序**：默认 `overtime → conversion → reward → manual → other`（同来源按入账先后 FIFO），扣减结果写入 `sourceBreakdown`；审批驳回/撤回按原拆分明细退回。
- **余额展示**：调休余额接口返回 `totalDays/usedDays/balanceDays` + `bySource: [{ source, accruedDays, usedDays, balanceDays }]`；前端「我的假期/调休」展示分来源明细。
- **调休类型**：仍以 `countsAsCompTime=true` 的假期类型（`compensatory`）作为请假入口；来源是额度来源，不是假期类型。
- **有效期**：按已确认决策，调休额度**永久有效、不设过期清零**，按自然年入账。

### 4. 离职结算

- **触发**：员工离职审批通过 / 办理离职（`employee.status=resigned`，写入 `resignDate`）时，由离职流程调用结算；也支持 HR 手动触发 `POST /employees/:id/resign-settlement`（幂等）。
- **离职前未决事项**：
  1. 离职日期之后不允许新建/提交加班申请、调休申请；
  2. 离职日前已提交未审批的加班：须在结算前审批通过或作废；
  3. 已批但 `compensation=pending`（保留待选）的加班：结算时强制确定——按员工有效策略；若仍为 `keep`，默认**转加班费**（可通过 `resign_pending_action` 配置，默认 `overtime_pay`），进入离职月工资的加班费；
  4. 已批转调休加班：不再新折算调休，直接按加班费？——**不改变历史已折算额度**，按调休余额统一结算。
- **剩余调休处理（按来源区分）**：
  - 可折现来源：`overtime` 默认可折现；`conversion` 可配置；`manual` / `reward` / `other` 默认不可折现（来源级 `cashable` 配置）。
  - 折现公式：`折现金额 = 可折现来源剩余天数 × (月基本工资 ÷ 21.75) × 折现系数`，折现系数设置 `compTimeCashoutRate` 默认 `1.0`，定点到分。
  - 工资项：生成独立薪资项「调休折现」（code `comp_time_cashout`），不并入加班费。
  - 不可折现来源：清零（写 `deduction` 流水，reason「离职结算清零」），不允许离职后保留额度。
- **结算结果落库**：新增 `ResignSettlement` 表（`employeeId, resignDate, settledAt, overtimePayHours, cashoutDays, cashoutAmount, clearedDays, detail Json, settledBy`，`employeeId` 唯一保证幂等）；结算后锁定该员工后续申请，保留所有流水可追溯。
- **与月报/算薪衔接**：离职月月报按 `resignDate` 截止；算薪批次需纳入离职当月员工（不能只查在职）；已确认月报不可回改，漏项走工资调整项。
- **接口**：
  - `POST /employees/:id/resign-settlement`：执行结算（HR，幂等）
  - `GET /employees/:id/resign-settlement`：查询结算单与明细
  - 离职详情页展示「剩余加班/调休结算」卡片：各来源余额、可折现/清零天数、折现金额。

## 实施清单（确认后执行）

1. Prisma 迁移：新增 `OvertimeCompensationRule`、`ResignSettlement`；`VacationBalanceChange` 增加 `source`、`sourceBreakdown`。
2. 设置：新增 `overtimeRate`、`compTimeCashoutRate`、`resignPendingAction`、来源 `cashable` 配置；三项倍率改为可空覆盖。
3. 规则解析器：`resolveOvertimeRule(employeeId)`（员工 → 部门树 → 全局，字段级继承）+ 单测。
4. 申请/审批/月报/算薪接入有效规则；保留待选按有效策略兜底与结算。
5. 调休来源台账：`source` 写入、请假按来源拆分扣减/退回、手工发放接口、分来源余额展示。
6. 离职结算服务与接口、离职详情页卡片、算薪纳入离职员工与「调休折现」项。
7. 测试：规则优先级与字段继承、倍率统一/覆盖、调休来源聚合与扣减顺序、离职结算（保留单转薪资、可折现/不可折现、幂等、月报截止）及前端页面测试。

## 优化补充（2026-12-17）

1. **复职与重新结算**：`ResignSettlement` 增加 `voidedAt / voidedBy`，唯一键改为 `(employeeId, resignDate)` 以保留历史结算记录。员工复职（`restore`）时作废其未作废结算单；已作废结算单不再锁定加班/调休申请，算薪也不读取已作废结算单，避免重复折现。重新离职时按新的离职日期生成新结算单（同一离职日期则复用并刷新原结算单）。
2. **离职结算前未决加班**：结算前若存在 `status ∈ {pending, approving}` 且加班日期不晚于离职日期的加班申请，阻断结算并提示先审批通过或驳回；审批监听器在员工存在有效离职结算单时不再折算调休/加班费、不再扣减调休额度，防止结算后审批绕过结算。
3. **调休手工发放限制**：`POST /attendance/comp-time/grant` 拒绝已离职或存在有效离职结算单的员工；调休发放/扣减与请假扣减按员工维度加分布式锁，避免并发超额扣减。
4. **算薪覆盖校验**：在职员工口径仍为 `active + probation`，并额外纳入「离职日期落在计薪月内」的已离职员工，缺已确认月报同样阻断，避免离职当月漏发。
5. **折现基数**：离职调休折现使用离职月生效薪资（`salaryAdjustments` 中生效月 ≤ 离职月的最新一条，无调整回退员工当前薪资），与算薪基本工资口径一致。
6. **规则接口扩展**：新增 `GET /attendance/overtime-rules/employee-options?keyword=&page=&pageSize=` 供员工覆盖目标远程搜索分页；`GET /attendance/overtime-rules` 的员工选项仅返回受限首屏，不再全量加载员工。规则 upsert 并发首次创建命中 `P2002` 时回退更新重试。
7. **前端入口**：员工详情页提供「加班规则配置」快捷跳转，并提供调休手工发放/调整与调休流水展示入口。

# ADR-0042: 加班费与调休的补偿口径

- 状态：已接受（Accepted）
- 日期：2026-12-17
- 关联：`CONTEXT.md`、ADR-0030（加班补偿与调休余额）、ADR-0041（加班以已批申请为准）、`payroll/engine/payroll-engine.ts`、`attendance-approval.listener.ts`、`attendance-monthly.service.ts`

## 背景

ADR-0041 之后加班时长只认已批加班申请，但补偿侧仍有三处没闭环：

1. 加班申请没有「补偿方式」入口，`OvertimeRecord.compensation` 永远落到默认值 `comp_time`，加班费实际恒为 0；
2. 审批通过监听器 `handleOvertimeApproved` **无条件**把已批加班折算成调休额度，即使申请选的是 `overtime_pay`，会导致同一笔加班既发加班费又拿调休（双重补偿）；
3. 手工兑换接口 `convertOvertimeToCompensatory` 也不校验补偿方式，同样能把 `overtime_pay` 再换一次调休。

## 决策

### 1. 补偿方式在申请时确定

- 加班申请表单新增「补偿方式」单选，值域 `comp_time`（转调休，默认）｜`overtime_pay`（转加班费），落库 `OvertimeRecord.compensation`。
- 后端 `POST /overtime-records` 接收 `compensation`（缺省 `comp_time`，未知值按 `comp_time` 兜底）；审批通过后不再允许修改补偿方式。

### 2. 加班费：算薪引擎独立计算（只认 `overtime_pay`）

- 仅统计 **已批 + `compensation=overtime_pay`** 的加班申请，按申请日期 `resolveDayType` 的日类型归入月报 `overtimePayWeekday/Weekend/HolidayHours`。
- 算薪公式（[payroll-engine.ts](file:///Users/song/projects/LeiXiSystem/backend/src/payroll/engine/payroll-engine.ts) 已有实现，定点到分）：
  - 小时基数 = 基本工资 ÷ 21.75 ÷ 8
  - 加班费 = 平日小时 × 1.5 × 基数 + 休息日小时 × 2 × 基数 + 法定节假日小时 × 3 × 基数
- 加班费是算薪明细里的**独立薪资项** `overtime`（名称「加班费」），与基本工资/绩效/补贴分开列示，便于核对。
- 算薪只读已确认的考勤月报快照（`overtimePay*Hours`），不读实时申请；结账后发现漏申请走工资调整项，不回改月报（ADR-0011）。
- 转调休的加班**不发加班费**（避免重复补偿）；月报总加班 `overtimeHours` = 转调休 + 转加班费，仅用于统计展示。

### 3. 调休：转调休加班折算假期额度

- **产生**：仅 `comp_time` 的加班在审批通过时折算——按系统设置 `overtime_to_leave_hours`（默认 8 小时 = 1 天）计算 `days = hours ÷ hoursPerDay`（Decimal，禁浮点），写入员工 `vacationType.code='compensatory'` 的 `vacationBalance.totalDays`，并记 `vacationBalanceChange`（`changeType=conversion`，reason 带加班 id 与小时）。
  - 入账年月取加班业务日期 `overtimeDate` 所属年月：月假类型按加班月份，年额度 `month=0`。
  - 一次性令牌 `isCompensated: false → true` 保证审批回调与事件监听两条路径不会重复折算。
- **回滚**：加班被驳回/撤回且 `isCompensated=true` 时，按**同一比率**扣回 `totalDays`（下限 0），记 `deduction` 流水；重复投递不二次扣回。
- **消耗**：员工请 `countsAsCompTime=true` 的假期类型（调休）时，审批通过扣减 `vacationBalance.usedDays`（`days = 小时 ÷ 8`），驳回/撤回退回。
- **余额口径**：
  - 操作口径 = `vacationBalance(totalDays - usedDays)`（调休类型的额度行）；
  - 对账口径 = `compTimeBalance` 推导接口：Σ已批 `comp_time` 加班小时 − Σ已批 `countsAsCompTime` 请假小时（`days × 8`）；
  - 两者应一致；出现负余额照实返回交人事核对，不静默截断为 0。
- **手工兑换**：`convertOvertimeToCompensatory` 仅允许 `comp_time`（或历史空值）记录，`overtime_pay` 直接拒绝。
- **有效期**：暂不设过期/结转，按自然年入账；如后续需要「年底清零/跨年结转」另立 ADR。

## 后果

- 正向：加班费与调休互斥且可追溯，不会双重补偿；申请端可选择补偿方式；加班费在工资明细中独立成项、公式可核对。
- 正向：调休余额仍为纯推导对账，审批通过/驳回/撤回全链路幂等。
- 代价：`overtime_pay` 加班不再产生调休额度（符合业务预期，但历史已折算的数据需人工核对）。
- 代价：申请创建后不可修改补偿方式，填错需驳回后重提。

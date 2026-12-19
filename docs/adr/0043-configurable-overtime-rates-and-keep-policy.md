# ADR-0043: 加班费倍率可配置、补偿默认策略（保留待选）与调休规则

- 状态：已接受（Accepted）
- 日期：2026-12-17
- 关联：`CONTEXT.md`、ADR-0041、ADR-0042、`attendance/settings.service.ts`、`attendance/overtime-rates.ts`、`payroll/engine/payroll-engine.ts`、`attendance-monthly.service.ts`

## 背景

1. 加班费倍率写死在算薪引擎（平日 1.5 / 休息日 2 / 法定 3），无法按公司政策调整（例如统一按 1 倍正常工资计）。
2. 加班申请只能选「转调休」或「转加班费」，无法「先保留、之后再定」；实际场景里上月加班了几天，想等月报确认前再决定是否转薪资/调休。
3. 调休的产生、消耗、有效期缺少完整口径说明。

## 决策

### 1. 加班费倍率可配置（3 个设置参数）

- 新增考勤设置（`SystemSetting` group=`attendance`，设置页「加班规则」可编辑）：
  - `overtimeWeekdayRate` 平日倍率，默认 `1.5`
  - `overtimeWeekendRate` 休息日倍率，默认 `2`
  - `overtimeHolidayRate` 法定节假日倍率，默认 `3`
- 取值范围 `0 ~ 5`，允许小数（`1` = 正常工资，`0` = 不给加班费），非法值回退默认。
- 算薪公式不变：`小时基数 = 基本工资 ÷ 21.75 ÷ 8`，`加班费 = Σ(对应日类型加班小时 × 倍率 × 小时基数)`，作为独立薪资项 `overtime`。
- 读取时机：`PayrollService.createRun` 建批次时通过 `overtime-rates.ts#getOvertimeRates` 读取当时生效倍率，结果落到批次明细金额；已生成批次不随设置变更，修改倍率只影响后续新建批次。

### 2. 加班补偿默认策略：保留待选（`keep`）

- 新增设置 `overtimeCompensationMode`：`keep`（默认，保留待选）/ `auto_comp_time`（自动转调休）/ `auto_overtime_pay`（自动转加班费）。
- 加班申请补偿方式值域扩展为 `comp_time` / `overtime_pay` / `pending`（保留待选）；申请未选择或传非法值时，按系统策略兜底（`keep` → `pending`）。
- 审批通过监听器：`comp_time` 才折算调休；`overtime_pay` 与 `pending` 只标记通过，不折算调休（避免双重补偿）。
- 保留待选的确定：`POST /overtime-records/:id/compensation`，本人或人事在**该月月报确认前**选择：
  - 转调休：走兑换逻辑（写调休额度与流水，`compensation` 置为 `comp_time`）
  - 转加班费：`compensation` 置为 `overtime_pay`，月报 `overtimePay*Hours` 计入加班费
  - 月报已确认后拒绝再改（避免跨期改账）
- 保留到期（该月月报生成、确认前）仍未选择：按设置 `overtimeKeepExpireAction` 自动结算，默认 `comp_time`（自动转调休，写额度与流水）；可配为 `overtime_pay`（自动转加班费）。
- 月报口径：总加班 `overtime*Hours` = 转调休 + 转加班费 + 保留待选（保证总时长可见）；`compTime*` / `overtimePay*` 分桶只统计已确定方式的部分，算薪只读 `overtimePay*`。

### 3. 调休逻辑（ADR-0042 补充确认）

- **产生**：仅 `comp_time` 的已批加班折算，按 `overtime_to_leave_hours`（默认 8 小时 = 1 天）计算天数（Decimal 运算），按加班日期所属年月入账到 `compensatory` 调休假期类型额度，记 `conversion` 流水；驳回/撤回按同一比率扣回（下限 0）。
- **消耗**：员工请 `countsAsCompTime=true` 的假期类型（调休），审批通过扣减 `usedDays`（小时 ÷ 8），驳回/撤回退回。
- **余额**：操作口径 `vacationBalance(totalDays − usedDays)`；对账口径 `compTimeBalance`（Σ已批转调休加班小时 − Σ已批调休请假小时 × 8），两者应一致；负余额照实显示交人事核对。
- **有效期**：永久有效、不设过期清零；按自然年入账（月假类型按加班月份，年额度 `month=0`）。
- **互斥**：`overtime_pay` 不可再兑换调休；保留待选必须先确定为某一种方式。

## 后果

- 正向：公司可自定义加班费倍率（含 1 倍正常工资），无需改代码；加班可先保留，等月报确认前再决定，超期自动兜底。
- 正向：加班费/调休互斥且全程留痕，月报总加班仍完整可见。
- 代价：修改倍率不会追溯已生成算薪批次；历史 `overtime_pay` 若曾被错误折算调休需人工核对（修复前数据）。

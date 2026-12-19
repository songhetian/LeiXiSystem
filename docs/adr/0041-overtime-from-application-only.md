# ADR-0041: 加班口径改为仅以已批加班申请为准

- 状态：已接受（Accepted）
- 日期：2026-12-17
- 关联：`CONTEXT.md`（薪资/考勤业务规则）、ADR-0030（加班补偿与调休余额）、`attendance-daily.service.ts`、`attendance-monthly.service.ts`、`dashboard.service.ts`

## 背景

旧口径下加班时长 = `min(已批加班申请, 实际超出班次下班后的打卡时长)`：

- 日报重算时从打卡首末卡推算「实际超时」，再按已批申请封顶，写入 `attendance_daily.overtime_*_minutes`；
- 月报从日报加班分钟汇总 `overtime_*_hours`，同时另有一条来自已批申请的 `compTime*/overtimePay*` 分桶线；
- 休息日/法定无排班到岗时按首末卡跨度计加班。

实际业务里加班不再是「固定减少的打卡超时」，而是员工**先申请加班、填写开始/结束时间**，审批通过后按申请时长计薪。打卡时间受迟到、早退、忘打卡等噪声影响，继续用「实际超时」参与计算只会让加班时长失真、且与申请单对不上账。

## 决策

1. **日报不再推算加班**：`AttendanceDailyService.recalculate` 不再读取已批加班申请、不再调用 `capOvertimeByApproval` / `splitOvertimeMinutes`；日报 `overtime_minutes / overtime_weekday_minutes / overtime_weekend_minutes / overtime_holiday_minutes` 统一写 0（保留列以兼容历史数据与旧报表）。
2. **考勤规则引擎不再产出加班时长**：`buildDaily` / `buildRestDayDaily` 的返回值移除 `overtimeMinutes`；删除 `overtime-cap.ts` 与 `workday-calendar.ts#splitOvertimeMinutes`（无消费方即删除）。
3. **无排班日到岗仍生成日报**：休息日/法定节假日无排班但到岗，仍生成日报记录出勤事实（状态记 `weekend` / `holiday`），但不再在日报上计加班。
4. **月报加班单一来源 = 已批加班申请**：`AttendanceMonthlyService.generate` 已按 `overtimeRecord(status=approved, overtimeDate ∈ 月)` 查申请，并按 `resolveDayType` 分平日/休息日/法定三桶；`overtime_weekday/weekend/holiday_hours` 取 `compTime* + overtimePay*`（round2），`overtime_hours` = 三桶之和。`buildMonthly` 不再从日报分钟累加加班，改为接收申请侧加班小时（`MonthlyOptions.overtimeHours`）；逐日格视图 `dailyGrid` 的汇总同口径。
5. **工作台本月加班**改为 `overtimeRecord.aggregate({ status: 'approved', overtimeDate ∈ 北京当月 }, _sum.hours)`，换算小时保留 1 位小数。
6. **加班申请时长**继续由后端 `vacation.service#createOvertime` 按 `startTime/endTime` 差值计算（保留 1 位小数，支持跨天），忽略客户端传入的 `hours`。
7. **前端日报页移除加班列与导出列**；月报页保留加班时长与平/休/法定明细列（数据来源随口径切换为已批申请）。

## 后果

- 正向：加班时长与加班申请单一一对应，可对账、可解释；不再受打卡噪声（早退、补卡、休息日单卡）影响。
- 正向：日报重算少一次 `overtimeRecord.findMany` 查询，重算链路更简单。
- 代价：历史日报中已写入的 `overtime_*_minutes` 不再刷新为真实值（重算会清零），如需历史对账以月报快照 / 加班申请为准。
- 代价：`attendance_daily` 的四个加班列成为纯兼容列，后续可评估在下次 schema 清理中删除。

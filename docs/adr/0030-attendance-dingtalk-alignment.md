# ADR-0030 考勤口径对齐钉钉报表（迟到分级 / 缺卡方向 / 加班补偿 / 请假分桶 / 考勤组）

- 状态：已采纳
- 日期：2026-12-14
- 关联：ADR-0029（考勤计算规则）、S24/S25 ticket、`docs/tickets/`

## 背景

公司真实导出的钉钉《河北雷犀电子商务有限公司_考勤报表_2026-11-01~11-30》
（123 人，客服部）与系统的 `AttendanceMonthly` 逐列对比后，发现 6 处口径缺口：

| 钉钉报表列 | 本系统原状态 | 造成的问题 |
| --- | --- | --- |
| 迟到 / 严重迟到 / 旷工迟到（三列） | 只有一个迟到分钟数 | 算不出分档扣款，看不出「偶尔迟到」还是「长期旷工迟到」 |
| 上班缺卡 / 下班缺卡（两列） | 只有一个 `missing_punch` 异常 | 补卡审批与责任认定无法区分缺的是哪一头 |
| 休息天数、工作时长 | 无 | 月报无法与钉钉报表逐列对照 |
| 加班时长（转调休 / 转加班费）× 平日/休息日/法定 | 只有按日类型拆分 | 转调休的加班被算进加班费（或多发钱、或少发假） |
| 请假按类型分列（事假/调休/病假/年假…） | 只有一个 `leaveMinutes` 汇总 | 有薪假与无薪假在月报里不可区分；调休额度无从核销 |
| 考勤组 | 只有部门树 | 真实报表里「客服部」下并存 6 个考勤组，排班与统计都按组走 |

## 决策

### 1. 迟到分级：`AttendanceDaily.lateLevel`

`normal` / `serious` / `absent_late`，阈值来自考勤设置
`attendance.serious_late_minutes`（默认 30）与 `attendance.absent_late_minutes`（默认 60）。

- 分级**不参与**迟到判定本身：迟到次数仍只看宽限 `lateThreshold`。
- 严重/旷工迟到是「迟到」的**子集**，`lateCount` / `totalLateMinutes` 仍是全量，
  分项不叠加 —— 否则算薪迟到扣款会被重复计算。
- `exception-match.ts` 引入**互斥分组**：一次 90 分钟迟到同时满足迟到/严重/旷工三条规则时，
  只按最高档扣一次款。分组为 `[absent_late, serious_late, late]` 与
  `[missing_in, missing_out, missing_punch]`。

### 2. 缺卡方向：`AttendanceDaily.missingIn / missingOut`

只有「恰好一次打卡」才判定方向：卡在班次中点之前 → 缺下班卡，之后 → 缺上班卡。
0 次=缺勤（不是缺卡），≥2 次=首末卡齐全。用中点而非班次端点，是因为提前到岗与
延后离岗都常见，只有班次中段的唯一一张卡才能可靠指向缺的是哪一头。

### 3. 加班补偿方式：`OvertimeRecord.compensation` + 月报 6 个分桶字段

`comp_time`（转调休，默认）/ `overtime_pay`（转加班费），与日类型交叉出 6 个
`Decimal(6,2)` 字段。月报里同时保留两条线：

- `overtime*Hours`：来自日报事实的**实际加班**；
- `compTime*` / `overtimePay*`：来自已批加班申请的**申请口径**。

两者差额 = 有加班但没申请，页面可直接提示；不把两条线合并是刻意的。

### 4. 调休余额：纯推导，不建余额表

```
余额 = Σ已批「转调休」加班小时 − Σ已批「抵扣调休额度」的请假小时
```

「产生」与「消耗」都已有唯一数据源（`OvertimeRecord` / `LeaveRecord`）与完整审批留痕。
再建余额表就要同时维护「审批通过时加减」与「驳回/撤销时回滚」两套逻辑，
任何一次遗漏都会让余额永久漂移且无法自证。负余额照实返回，交人事核对。
扣减侧用 `VacationType.countsAsCompTime` 显式标记，而不是硬编码假期 code。

### 5. 请假按类型分桶：`AttendanceMonthlyLeaveDetail`

生成月报时按假期类型整表重写。`LeaveRecord.days` 恒为「天当量」（1 小时 = 1/8 天），
`VacationType.unit` 只决定**展示**成小时还是天 —— 否则同一条记录会因单位不同算出两种天数。
跨月请假用 `prorateLeaveDays` 按自然日占比裁剪到统计月。

### 6. 考勤组：`AttendanceGroup` + `Employee.attendanceGroupId`

与部门是两条正交维度（真实报表里两者并存）。组持有「默认班次」，排班支持
`POST /schedules/batch-by-group`（选组 + 区间 + 星期 → 整组批量排班），
内部按 500 条分块提交（单次上限 `MAX_SCHEDULE_BATCH_ITEMS`），块间不保证原子但逐条 upsert 幂等。

## 样本回放对账（关键结论）

`backend/prisma/samples/attendance-2026-11.json` 由该 Excel 解析而来（仅口径数据，无账号/薪酬）。
`backend/tests/attendance-sample-replay.unit.test.ts` 用它回放 `buildMonthly`，锁定一条**外部事实**：

> 钉钉「出勤天数」= 正常 + 上班缺卡 + 下班缺卡

即**只打了一次卡的那天仍算出勤**，只是另计一次缺卡。这与我们 `ATTENDED_STATUSES`
把单卡日按 `normal/late/early` 计入出勤的做法一致（对账结果：23 名「纯口径」员工零差异）。

这份样本的价值在于它**不是自证**：现有单测都是「按我们的规则造数据、断言我们的结果」，
而它是外部系统算出来的数，能发现「规则本身就与行业口径不一致」这类自证发现不了的问题。
后续凡改动 `buildMonthly` / `workday-calendar`，这条测试都会先亮红灯。

## 未纳入本次范围

- **出差 / 外出**（报表里有「出差时长」「外出时长」与逐日格标记）：需要独立的出差单据与
  审批流，不是考勤口径问题，另开 ticket。
- **未排班**：钉钉逐日格显式标「未排班」，我们以「没有日报行」表达，逐日格视图展示为「未排班」。
- **跨块原子性**：按组批量排班分块提交，极端失败下可能部分成功；逐条 upsert 幂等，重跑可收敛。

## 影响

- 迁移：`prisma/migrations/20261214090000_attendance_dingtalk_alignment`
- 纯函数模块：`engine/late-level.ts`、`engine/overtime-compensation.ts`、`engine/leave-bucket.ts`
  （均有同名 spec；`engine/monthly-engine.ts` 增加对应聚合字段）
- 接口新增：`GET /attendance/monthly/daily-grid`（逐日格）、
  `GET /attendance/monthly/comp-time-balance`（调休余额）、`/attendance/groups` CRUD、
  `POST /schedules/batch-by-group`
- 前端：月报页新增休息天数/工作时长/迟到分级/缺卡方向/请假明细列与「逐日明细」抽屉；
  新增「考勤组」页（排班分组下）

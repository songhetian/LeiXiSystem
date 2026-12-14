# S24 · 范围收敛六域 + 打卡地理围栏

> 目标：把人财物口径收敛到「人员 / 考勤 / 排班 / 考核 / 报销 / 系统」六域，并给 Web 打卡加物理隔离（必须位于公司附近）。
> 决策依据：ADR-0026（范围收敛）、ADR-0027（打卡定位判定）。

## 批次一 · 导航与入口收敛

- [x] 侧栏分组改为业务域：工作台 / 审批中心 / 人员 / 考勤 / 排班 / 考核 / 报销 / 系统
- [x] 审批中心提为独立入口；排班从考勤子树提为独立域
- [x] 摘掉知识库、工单客服、财务预算、OKR、公告（公开页）、我的通知、通知设置、报表中心的导航入口
- [x] 工作台快捷入口同步去掉知识库、工单客服
- [x] `GROUP_TONE` 按新分组名重建
- [ ] 阶段二（连根删）：确认无真实使用后再删页面 / 路由 / 表 / 权限点（见 ADR-0026 第 3 条）

## 批次二 · 打卡地理围栏（后端判定）

- [x] `AttendanceLocation` 增加 `networkCidrs`（内网网段兜底）
- [x] 员工增加 `punchPolicy`（`office` / `home` / `any`）
- [x] 打卡记录增加 `locationStatus` / `distanceMeters` / `accuracy` / `clientIp` / `userAgent` / `locationNote`
- [x] Haversine 三档判定：`d ≤ radius` 正常 / `≤ radius+200` 可疑待审 / 更远异常
- [x] 定位不可用（`accuracy > 300m` 或无坐标）：IP 命中公司网段即放行并标「网络校验」，否则允许打卡 + 强制填写原因落待审
- [x] 居家办公（`punchPolicy=home`）照常打卡，不做位置校验
- [x] `clock-in` / `clock-out` 入参全部可选，缺省走 IP 判定
- [x] `/today` 返回 `punchPolicy` 与启用中的打卡点，供打卡页决定是否请求 GPS

## 批次三 · 前端定位与降级提示

- [x] 打卡页接 `navigator.geolocation`，失败/拒绝/超时有明确文案与手动重试
- [x] `docker/nginx.local.conf` 放开 `geolocation=(self)`
- [x] 定位结果在页面上可见（距离、判定结论），不静默
- [x] 后端 2020（位置异常需说明）时弹窗收集原因并重试，不把员工挡在门外

## 批次四 · 定位异常审核

- [x] 定位异常列表页（认可 / 作废该次打卡 + 审计留痕）
- [x] 定位异常独立标记，**不进**迟到 / 扣款口径
- [x] 作废回滚当日日报首/末卡并按剩余打卡重算（月报已确认的月份禁止作废）

## 批次五 · 配色收敛

- [x] 主色 `#2E6F8E` 派生色阶，六域颜色收敛为「品牌 + 中性 + 警示」三档
- [x] 深色模式同区间压暗；同步 `design-tokens-a11y` 期望值
- [x] ADR-0028 记录配色决策

## 批次六 · 计算口径彻底优化（考勤 / 排班 / 考核 / 报销）

> 决策依据：ADR-0029。

- [x] 排班：跨天重叠校验（夜班压次日早班 → 409 2023），单条/批量/编辑共用
- [x] 排班：批量条数 500 / 日期跨度 366 天上限（2024），校验查询恒 2 次不随条数放大
- [x] 排班：批内同 (员工, 日期) 去重合并，与 upsert 覆盖语义一致
- [x] 考勤：迟到/早退宽限与打卡归位单点化（`engine/shift-thresholds.ts`），打卡与重算共用
- [x] 考勤：异常规则真正生效（命中即生成异常记录，幂等、只删 `[自动]` 且仍 pending 的过期行）
- [x] 考勤：扣款规则真正生效（月报只读 `GET /attendance/monthly/deductions`，整数分运算）
- [x] 考核：总分自动推导（自评 20% + 主管 80%）+ 等级分段映射 + 目标权重合计 ≤ 100
- [x] 考核：评估状态流转校验（单向推进，评分填写自动推进）
- [x] 报销：费用标准限额（`ExpenseStandard` 从「配了不生效」到真实拦截）
- [x] 报销：大额必传凭证（≥ 1000 元）+ 24 小时重复提交拦截
- [x] 演示数据：独立幂等脚本 `pnpm --filter @lei/backend seed:demo`（班次/排班/打卡/日报/月报/请假/补卡/加班/定位待审/报销/绩效/规则）
- [x] ADR-0029 + CONTEXT.md 口径同步

## 批次七 · 对齐钉钉考勤报表口径

> 决策依据：ADR-0030。样本：公司真实导出《河北雷犀电子商务有限公司_考勤报表_2026-11-01~11-30》（客服部 123 人）。

- [x] 迟到分级：`AttendanceDaily.lateLevel`（normal/serious/absent_late）+ 设置项 `serious_late_minutes`/`absent_late_minutes`
- [x] 迟到分级互斥：一次迟到只按最高档规则扣一次款（异常规则分组 `[absent_late, serious_late, late]`）
- [x] 缺卡方向：`missingIn`/`missingOut`（唯一一张卡按班次中点判方向）+ 规则类型 `missing_in`/`missing_out`
- [x] 月报补齐钉钉列：休息天数、工作时长（分钟）、严重/旷工迟到次数与时长、上班/下班缺卡次数
- [x] 加班补偿方式：`OvertimeRecord.compensation`（转调休/转加班费）× 平日/休息日/法定 = 月报 6 个分桶字段
- [x] 调休余额纯推导（`GET /attendance/monthly/comp-time-balance`），不建余额表；`VacationType.countsAsCompTime` 标记扣减侧
- [x] 请假按类型分桶：`AttendanceMonthlyLeaveDetail` + `VacationType.unit` + 跨月按自然日裁剪
- [x] 逐日格视图：`GET /attendance/monthly/daily-grid` + 月报页「逐日明细」抽屉（钉钉「考勤结果」列）
- [x] 考勤组：`AttendanceGroup` + `Employee.attendanceGroupId` + CRUD 接口 + 「考勤组」管理页 + 导航
- [x] 按组批量排班：`POST /schedules/batch-by-group`（组 + 区间 + 星期，500 条分块）
- [x] 外部样本回放对账：`prisma/samples/attendance-2026-11.json` + `tests/attendance-sample-replay.unit.test.ts`（锁定「出勤 = 正常 + 缺卡」）
- [x] 演示数据补齐：考勤组、转调休/转加班费加班各一条、调休请假、小时制假期、分档异常规则
- [x] ADR-0030 + CONTEXT.md 口径同步
- [ ] 出差 / 外出（报表有「出差时长/外出时长」与逐日格标记，需独立单据与审批流）— 另开 ticket

## 批次八 · 考勤计算与绩效排班再优化

> 决策依据：ADR-0031。

- [x] 月报补「应出勤天数 + 出勤率」（分母含请假/旷工；分母为 0 时取 0 而非 100）
- [x] 累计迟到折算旷工：设置项 `late_to_absent_count`（0=关闭），写入独立字段 `lateToAbsentDays`
- [x] 排班轮转：考勤组配 `rotationShiftIds` + `rotationCycleDays`，按周期逐日轮换，日序按自然日连续
- [x] 绩效等级分布校验：`GET /performance/cycles/:id/distribution`（只报告不改写，容差 1 人）
- [x] 演示数据：夜班组配轮转序列（早→夜，2 天周期）；月报同步新字段
- [x] ADR-0031 + CONTEXT.md 口径同步
- [ ] 弹性 / 自由班次（只校验工时、不判迟到早退）— 另开 ticket

## 批次九 · 测试数据方案

- [x] 考勤/绩效测试数据方案：`docs/testing/attendance-performance-test-data.md`
      （三层数据、人员画像矩阵、场景清单、幂等策略、覆盖缺口 G1~G8）
- [ ] 补 G1 全月旷工 / G2 跨月请假跨已确认月 / G3 确认后折算被拒 / G4 负调休+离职
- [ ] 补 G5 试用期与入职当天口径、G6 三角色数据权限矩阵
- [ ] 补 G7 周期内 10~20 条评估的等级分布样本、G8 绩效等级→奖金系数联动


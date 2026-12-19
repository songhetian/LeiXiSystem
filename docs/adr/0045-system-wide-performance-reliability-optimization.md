# ADR-0045: 系统级性能与可靠性优化（16 项审计问题治理）

- 状态：已接受（Accepted，2026-12-17 实施）
- 日期：2026-12-17
- 关联：`CONTEXT.md`、`schema.prisma`（新增 `EventOutbox`）、ADR-0037、ADR-0044

## 背景

对全系统（后端审批/考勤/薪资/通知/报表/绩效/知识库/工单/报销 + 前端数据获取与导出）做了一次性能与可靠性审计，发现 16 类问题：审批终态事件提交后进程内 emit 可能丢失、月报生成与算薪事务内逐员工查询/写入、通知批量发送忽略渠道状态、导出任务仅内存队列、报表整表加载到内存聚合、业务日列混用本地时区、绩效/知识库/工单/报销的无界查询与越权缺口、前端逐页全量导出与下拉全量拉取、页面内手写 loading 范式等。

## 决策

### 1. 审批事件可靠投递：事务性发件箱（Outbox）

- 新增 `EventOutbox` 表（`event_name / payload / status / attempts / next_attempt_at / last_error / created_at / processed_at`，索引 `(status, next_attempt_at)`）。
- `ApprovalService` 在 `handleApproval`（终态）、`withdraw`、`resubmit` 的**同一数据库事务**内写入待投递事件，提交后立即尝试投递；失败或进程崩溃由 `EventOutboxService` 定时轮询（10s 批 50 条）用 `emitAsync` 补偿，指数退避、最多 5 次后置 `failed`。
- 监听器保持幂等（状态 CAS 一次性令牌）；测试替身缺少 `eventOutbox` 时降级为原有直接 `emit`。
- `ApprovalReconcilerService` 仅补偿「发件箱中不存在对应事件」的终态实例，避免每 10 分钟重复重发最近 1 小时全部终态事件。

### 2. 月报生成批量化

- `AttendanceMonthlyService.generate`：聚合计算全部移到事务外；事务内一次查回已存在月报行，draft 行按 id 批量 `update`，缺失行单条 `createMany(skipDuplicates)`，请假明细整月 `deleteMany` + 单条 `createMany` 重写。已确认（confirmed）行仍跳过。

### 3. 算薪事务瘦身

- `PayrollService.createRun`：逐员工算薪与对账断言移到事务外；事务内只做批次创建 + 明细分块 `createMany`（每块 1000）+ 批次汇总更新。

### 4. 通知批量发送与渠道状态

- 站内信入库即视为送达（`in_app: sent`），不再逐用户调用空转的 in-app provider；
- 外部渠道（email/sms 等）并发限流发送（并发 5），发送结果回写到通知行 `channels`（未实现渠道标记 `failed`，未知渠道 `skipped`）；
- `send` 拉取目标用户改为游标分页（每批 1000），避免全员公告一次性全量加载。

### 5. 报表导出任务持久化

- 导出任务失败重排回 `pending` 并累加 `retryCount`，由定时派发器（30s）接手，不再依赖进程内 `setTimeout`；服务启动（`OnModuleInit`）恢复未完成的 `pending/processing` 任务，处理前用状态 CAS 抢占防多实例重复。
- 写文件改为 `fs/promises.writeFile`；`listTasks` 支持 `page/pageSize` 分页（默认 1/20，上限 100）；新增过期任务清理（默认保留 7 天，删除文件与任务记录）。

### 6. 报表与工作台数据库侧聚合

- `reports.attendanceMonthly`、`reports.laborCost` 薪资明细、`reports.hiringTrend`（按周期）改为 SQL `GROUP BY` 聚合；招聘/培训成本改 `groupBy`；`reports.employeeStructure` 改 `count/groupBy`（仅工龄分桶取 `hireDate` 单列）；`dashboard.getAttendanceTrend` 改 `groupBy(workDate, status)`。范围过滤与显式部门始终取交集，空可见范围 fail-closed。

### 7. 业务日时区统一

- 业务日列（`@db.Date`，UTC 午夜）一律用 UTC 工具读取/构造：`reports.dateOnly` 用 `getUTC*`，成本月区间用 `monthRangeUtc`，请假列表日期过滤按 UTC 解析；
- 审批提醒的「今天」按北京业务日边界 `[start, end)` 计算（`beijingNow` + `beijingDateRangeFilter`）。

### 8. 绩效查询有界化

- `listCycles` / `listReviews` 支持分页（返回 `{list,total,page,pageSize}`）；等级分布校验改 `groupBy(rating)`；按指定员工做范围校验时用 `count` 判定归属，不再全量拉取部门员工 id。

### 9. 知识库阅读统计与附件

- 阅读计数异步写入（不阻塞详情响应）：文章阅读量 +1，并按「用户/北京业务日」用 Redis 去重累计当日独立访客（Redis 不可用时退化为按次计独立访客）；
- `listAttachments` 支持 `page/pageSize` 分页（返回分页对象）；不传分页参数时保持数组返回并限制最多 200 条；
- 附件上传与通用文件上传改为流式落盘（`FilesService.saveStream` / `StorageDriver.saveStream`，本地磁盘带字节上限并在超限时清理半成品，OSS 用 `putStream`），不再整文件 `toBuffer`。

### 10. 前端导出统一

- 新增 `exportPagedExcel`（`lib/fetch-all.ts`）统一「翻页取全量 → 导出 Excel → 空数据/失败提示」；考勤日报、考勤审计、补卡申请、员工变动流水、员工列表、工单列表接入。
- 说明：这些列表暂无等价的服务端导出任务接口，保留前端导出但统一收口；后续如后端提供导出任务可平滑切换。

### 11. 下拉选项远程搜索

- 工单处理人、部门负责人、公告接收人员下拉改为「首屏 20 条 + 输入关键字远程搜索（300ms 防抖）」；部门负责人与公告接收人员不再 `fetchAllPages` 全量拉取。

### 12. 前端数据获取规约

- 请假（我的请假）、加班（我的加班）、异常记录/异常规则迁移到 `useCachedData`，移除手写 `setLoading + try/catch/finally`；相关页面测试 `beforeEach` 调用 `clearDataCache()`。
- `ShiftForm` / `SignaturePad` 的 `useEffect` 属于 UI 生命周期（非取数），`FilePreviewModal` 为 Blob 预览，不属于列表/详情取数范式。

### 13. 大页面拆分

- 排班日历：弹窗/横向滚动条/单元格抽到 `features/attendance/components/schedule-calendar-parts.tsx`；
- 审批设置：常量与校验函数抽到 `features/approval/lib/workflow-settings.tsx`（页面保留原导出兼容单测）；
- 员工列表：表单字段构造与改薪确认抽到 `features/employee/lib/employee-form.tsx`；
- 我的工资条：金额差分工具抽到 `features/payroll/lib/payslip-diff.tsx`；
- OKR：目标/关键结果表单弹窗抽到 `features/performance/components/okr-form-modals.tsx`。

### 14. 工单列表数据范围隔离

- `HelpdeskService.listTickets` 接入 `DataScopeService`（控制器传入当前用户 id）：全量范围不过滤；部门范围限定「可见部门成员（含本人）提交或被指派的工单」；仅本人范围限定「本人提交或被指派的工单」；无可见范围时 fail-closed 返回空集。

### 15. 报销部门子树展开

- `ReimbursementService.collectDepartmentSubtree` 改为一次查询全部部门（仅 `id/parentId`）后内存 BFS 展开，含成环保护。

### 16. 聚焦自动刷新节流

- `useCachedData` 新增 `focusThrottleMs`（默认 30s），节流窗口内多次 `focus/visibilitychange` 只刷新一次；报表页（考勤月报/人力成本/员工结构/导出任务）显式 `revalidateOnFocus: false`。

## 后果

- 审批事件不再因事务提交后进程异常或监听器抛错而永久丢失；事件重复投递由监听器幂等令牌兜底。
- 月报/算薪/导出/报表在数据量增长时的事务时长、内存占用与请求放大显著下降。
- 前端列表与导出行为统一，但报表页不再因切窗自动重跑重聚合查询（需手动刷新或切月）。
- 工单列表对非全量范围用户收窄可见性，属于业务规则变化，已在 `CONTEXT.md` 同步记录。

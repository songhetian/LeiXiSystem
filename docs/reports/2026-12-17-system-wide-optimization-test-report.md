# 系统级性能与可靠性优化测试报告（2026-12-17）

对应决策记录：[ADR-0045](../adr/0045-system-wide-performance-reliability-optimization.md)

## 范围

对审计发现的 16 项问题全部实施优化（后端审批/月报/算薪/通知/导出/报表/绩效/知识库/工单/报销 + 前端导出/下拉/缓存范式/页面拆分/聚焦刷新）。

## 数据库变更

- 新增 `event_outbox` 表：迁移 `backend/prisma/migrations/20261217150000_event_outbox/migration.sql`
- 已执行 `prisma generate` 与 `prisma migrate deploy`（本地库应用成功）

## 自动化验证

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 后端类型检查 | `npx tsc --noEmit` | 通过 |
| 后端单测/集成测试 | `npx jest --runInBand` | **169 suites / 2272 tests 全部通过** |
| 前端类型检查 | `npx tsc --noEmit` | 通过 |
| 前端单测 | `npx jest --runInBand` | **135 suites / 1343 tests 全部通过** |
| e2e 回归（上一轮基线） | `jest --config jest.e2e.config.js --runInBand tests/adr0044-migration.e2e.test.ts tests/resign-settlement-concurrency.e2e.test.ts` | **2 suites / 10 tests 全部通过** |

### 新增/调整测试要点

- `event-outbox.service.spec.ts`：发件箱入队、成功置 done、失败退避重排、超限置 failed、并发轮询去重、即时投递失败不抛出。
- `approval.service.spec.ts`：撤回事件与状态流转同事务写发件箱，提交后经 `dispatchById` 投递且不再直接 emit。
- `attendance-monthly.service.spec.ts`：改为断言批量 `createMany` / 按 id `update`、已确认行跳过、多员工一次批量新建。
- `notification.service.spec.ts`：站内信入库即 `sent`、外部渠道状态回写、目标用户游标分页拉取。
- `reports.service.spec.ts`：`$queryRaw` 范围/显式部门交集断言、`groupBy` 聚合、导出任务分页/恢复/失败重排/清理。
- `dashboard.service.spec.ts`：考勤趋势 `groupBy(workDate, status)`。
- `knowledge.service.spec.ts`：流式上传走 `saveStream`（带大小上限）、附件分页与数组兼容。
- `helpdesk.service.spec.ts`：工单数据范围（全量/部门/仅本人/fail-closed）。
- `reimbursement.service.spec.ts`：部门子树单次查询 + 多层展开 + 成环保护。
- 前端 `use-cached-data.test.tsx`：聚焦刷新节流、`revalidateOnFocus=false`。
- 前端请假/加班/异常规则测试：`beforeEach` 增加 `clearDataCache()`。

## 说明

- `tests/approval-events.e2e.test.ts` 等旧 e2e 直接 `inject` 写接口未携带 `X-CSRF-Token`，在 CSRF 守卫启用后返回 403（`CSRF token 缺失`），属于既有测试基建问题，与本次改动无关；本次未修改 CSRF 安全策略。
- 前端导出仍为客户端翻页收集（这些列表暂无等价服务端导出任务接口），已统一收口到 `exportPagedExcel`；后续后端补齐导出任务后可平滑切换。

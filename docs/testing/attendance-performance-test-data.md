# 考勤与绩效模块 · 测试数据方案

> 关联：ADR-0029（计算口径）、ADR-0030（钉钉报表对齐）、ADR-0031（应出勤/轮转/等级分布）
> 现有资产：`backend/prisma/seed-demo-attendance.ts`、`backend/src/**/engine/*.spec.ts`、
> `backend/tests/attendance-sample-replay.unit.test.ts`、`backend/prisma/samples/attendance-2026-11.json`

## 1. 目的

让「考勤计算」与「绩效」的每条业务规则都有**可复现的数据**与**明确的断言**，并且：

- 新规则上线时，改一处就能验证一处，不靠人工点页面；
- 出现回归时，能立刻定位是「数据变了」还是「规则变了」；
- 演示/验收用的数据与自动化测试用的数据同源，不出现「页面看着对、跑测试报错」。

## 2. 设计原则

| 原则 | 具体做法 | 原因 |
| --- | --- | --- |
| 精力放在纯函数 | 计算规则全部下沉到 `engine/*.ts`，用固定入参 + 固定出参断言 | 数据库夹具写 30 天日报只为验证一个迟到分级，成本高且脆弱 |
| 时间锚定「当月」 | 种子以运行当天为锚点取最近 12 个工作日 + 2 个周六 | 写死 2026-11 会让演示数据在次月变成「未来数据」，页面查不到 |
| 幂等可重跑 | 全部 upsert / `findFirst` 去重，`update` 同步重算结果 | 演示库可以反复执行而不产生重复行，也不留旧口径 |
| 外部事实优先 | 用公司真实钉钉报表解析出的样本回放聚合 | 自证型单测发现不了「规则本身和行业口径不一致」 |
| 负向数据与正向等量 | 非法权重、跨月请假、已确认重算、超用调休，都要有样本 | 只测正例的系统，第一次遇到脏数据就崩 |

## 3. 三层数据

| 层 | 载体 | 用途 | 执行 |
| --- | --- | --- | --- |
| L1 纯函数夹具 | `*.spec.ts` 内的工厂函数（如 `daily()`） | 秒级验证单条规则与边界 | `jest src/attendance/engine` |
| L2 业务种子 | `prisma/seed-demo-attendance.ts` | 页面可点、接口可调、跨表一致 | `pnpm --filter @lei/backend seed:demo` |
| L3 外部样本 | `prisma/samples/attendance-2026-11.json` | 与钉钉口径对账 | `pnpm --filter @lei/backend replay:attendance` |

## 4. 人员画像矩阵（L2 种子当前覆盖）

6 名演示员工，每人按 `(员工序号 + 日序号) % 6` 轮转经历 6 种打卡剧本，因此**每个人身上都会出现全部 6 类情形**，任意打开一个人都能看到完整分布：

| # | 画像 | 构造 | 关键断言 |
| --- | --- | --- | --- |
| P1 | 满勤型 | 08:52 / 18:06 | `workDays` 计满、`attendanceRate` 上升、`lateCount=0` |
| P2 | 普通迟到 | 09:18（迟到 18 分钟） | `lateCount+1`、`lateLevel='normal'`、`seriousLateCount` 不变 |
| P3 | 严重迟到 | 09:45（迟到 45 分钟） | `seriousLateCount+1`、命中「演示-严重迟到」规则扣 60 分钟 |
| P4 | 早退 | 08:50 / 17:36 | `earlyCount+1`、`totalEarlyMinutes>0` |
| P5 | 缺下班卡 | 08:55 / 无 | `missingOut=true`、`missingOutCount+1`、`workMinutes=0` |
| P6 | 加班 | 08:48 / 21:12 | 加班分钟按日类型入桶，且被已批加班申请封顶 |

另有画像（按员工序号固定分配，不轮转）：

| 画像 | 构造 | 断言点 |
| --- | --- | --- |
| 夜班/跨天 | 「演示-夜班组」用跨天班次，且配轮转序列 `[早班, 夜班]`、周期 2 天 | 跨天打卡归当天、提前到岗不错位次日、轮转按自然日连续 |
| 请假（有薪） | 年假 2 天（待审批） | 未批不计入月报请假 |
| 请假（无薪） | 事假 1 天（已通过） | `unpaidLeaveMinutes>0`、全勤奖被取消 |
| 调休 | 调休 0.5 天（已通过）+ 2.5h「转调休」加班 | `compTimeBalance = 2.5 − 4 = −1.5`（负余额照实显示） |
| 加班费 | 1.5h「转加班费」加班 | 不进调休额度，只进 `overtimePay*Hours` |
| 补卡 | 缺下班卡 + 1 条待审批补卡 | 补卡页与日报 `missingOut` 对得上 |
| 定位待审 | 围栏外打卡 + 强制填写原因 | 待审列表可认可/作废，作废后回滚当日首末卡 |
| 周六出勤 | 最近的 2 个周六排班 | 加班进 `overtimeWeekendHours`，`restDays` 相应减少 |

## 5. 考勤场景清单

| 场景 | 数据构造 | 预期结果 | 覆盖位置 |
| --- | --- | --- | --- |
| 迟到宽限 | 班次 `lateThreshold=30`，09:18 打卡 | 判定正常（宽限内免责），但**分级仍按实际分钟** | `shift-thresholds.spec` |
| 宽限外全额 | 迟到 35 分钟 | `lateMinutes=35`（不扣减宽限） | 同上 |
| 迟到分级边界 | 29 / 30 / 59 / 60 分钟 | normal / serious / serious / absent_late | `late-level.spec` |
| 分级阈值非法 | `serious=30, absent=10` | 归一为 30/30，不出现分级空档 | 同上 |
| 缺卡方向 | 唯一一张卡在班次中点前/后 | 缺下班卡 / 缺上班卡 | 同上 |
| 0 次打卡 | 无打卡记录 | 记缺勤，**不记缺卡** | 同上 |
| 跨天班次缺卡 | 夜班 22:00-06:00，只打 23:00 | 缺下班卡（按归位后分钟比较） | 同上 |
| 异常规则互斥 | 同时启用 late/serious_late/absent_late 三条 | 90 分钟迟到只命中 absent_late，只扣一次 | `exception-match.spec` |
| 缺卡方向优先 | 同时启用 missing_punch 与 missing_in | 只命中 missing_in | 同上 |
| 加班分桶 | 转调休/转加班费 × 平日/休息/法定 | 6 个字段分别累加，且两组合计 = 输入合计 | `overtime-compensation.spec` |
| 调休余额 | 已批转调休 8h，已批调休 1 天(8h) | 结余 0；用超时为负值 | 同上 + `attendance-monthly.service.spec` |
| 请假分桶 | 事假 1 天 + 事假 0.5 天 + 年假 2 天 | 合并成 2 行；无薪只计事假 720 分钟 | `leave-bucket.spec` |
| 跨月请假 | 10-30~11-02 共 4 天，统计 11 月 | 裁剪为 2 天 | 同上 |
| 应出勤/出勤率 | 正常+请假+旷工+休息+法定各 1 天 | `shouldWorkDays=3`、`attendanceRate=33.33` | `monthly-engine.spec` |
| 全月休息 | 只有 weekend/holiday | `attendanceRate=0`（不是 100） | 同上 |
| 迟到折算旷工 | 3 次迟到，`late_to_absent_count=2` | `lateToAbsentDays=1`，`absentDays` 不变 | 同上 |
| 折算出界 | 阈值 0 / 负数 | 不折算 | 同上 |
| 排班跨天重叠 | 夜班 22:00-06:00 后接当天 05:00 | 拒绝，错误码 2023；06:00 首尾相接允许 | `schedule-conflict.spec` |
| 批量上限 | 501 条 / 跨度 367 天 | 拒绝，错误码 2024 | `schedules.service.spec` |
| 轮转排班 | 序列 [11,22,33]、周期 3，排 3 天 | 班次依次 11/22/33；跳过周末不错位 | `rotation.spec` + `schedules.service.spec` |
| 按组排班容错 | 组无默认班次、组已停用、组内无在职成员 | 三种都明确报错，不静默排空 | `schedules.service.spec` |
| 月报确认锁定 | 已确认月报再次生成 | 拒绝（2004），draft 行可回写 | `attendance-monthly.service.spec` |
| 数据权限 | 自助用户查他人月报/调休余额 | 403（5003） | 同上 |
| 外部口径对账 | 123 人钉钉报表逐日格 | 出勤/休息/旷工/缺卡 零差异 | `attendance-sample-replay.unit.test.ts` |

## 6. 绩效场景清单

| 场景 | 数据构造 | 预期结果 | 覆盖位置 |
| --- | --- | --- | --- |
| 加权总分 | 自评 90 / 主管 95 | 94（20% + 80%） | `score.spec` |
| 单方评分 | 只有自评或只有主管 | 直接取该方，不加权 | 同上 |
| 无评分 | 两方皆空 | `null`，回退目标加权完成度 | 同上 |
| 等级映射 | 95 / 85 / 75 / 60 / 59 | S / A / B / C / D | 同上 |
| 目标权重合计 | 同一员工同一周期 40+30+20+10 | 合计 100 通过；超 100 拒绝（3111），单目标越界拒绝（3110） | 同上 + `performance.service.spec` |
| 编辑时剔除自身 | 把旧目标 40 改成 50 | 先把旧值从合计里减去再校验 | `performance.service.spec` |
| 状态流转 | pending → self_reviewed → manager_reviewed → finalized | 单向；跳级（如 pending → finalized）拒绝 | `score.spec` |
| 定级不可回退 | finalized 再提交评分 | 状态不变（`nextReviewStatus` 返回 null） | 同上 |
| 等级分布校验 | 3 人 1A2B，比例 A50/B50 | 目标 2/1，差 1 在容差内 → 通过 | `score.spec` |
| 分布超限 | 3 人 2D1B，比例 B100，容差 0 | 违规：「D 级实际 2 人，目标 0 人（超出 2 人）」 | 同上 |
| 比例未配置 | `distributionRatios={}` | 视为未启用，不报违规 | 同上 |
| 比例非 100 | S50 + B50（合计 100）与 S60/B60（合计 120） | 按总和归一，不误判全员超标 | 同上 |
| 未定级不计入 | `[A, null, undefined, 'X']` | `total=1` | 同上 |

## 7. 种子数据执行与幂等

```bash
cd backend
npx dotenv -e ../.env -- tsx prisma/seed-demo-attendance.ts   # 或 pnpm --filter @lei/backend seed:demo
```

- 所有写入走 `upsert` 或 `findFirst` 去重，**连续执行两次第二次新增 0 条**（请假/报销日志会明确显示 0）。
- 日报与月报的 `update` 分支会同步重算结果（迟到分级、缺卡方向、工作时长、应出勤、出勤率），
  因此**老库升级后重跑一次即可补齐新口径**，不需要手工改数据。
- 种子**不创建员工**：它取库中现有的在职员工（按工号升序前 6 名）来铺数据。
  若要清空演示痕迹，按 `employeeId in (这 6 人)` + 月份删除 `attendance_monthly` / `attendance_daily`，
  并删除 `device_no = 'DEMO-WEB'` 的打卡记录；不要删员工本身。

## 8. 现有覆盖 vs 缺口（重要）

已覆盖：上文两张清单里的全部场景。

**尚未有数据、需要补的（按优先级）**：

| # | 缺口 | 为什么必须补 | 建议构造 |
| --- | --- | --- | --- |
| G1 | 全月旷工 / 连续缺勤人员 | 缺勤扣款与「旷工解除」规则完全没被验证过 | 1 人整月无打卡、无排班外记录 |
| G2 | 跨月请假跨到已确认月报 | 月报锁定后请假变更的处理路径未验证 | 上月已确认 + 本月请假单覆盖上月 2 天 |
| G3 | 已确认月报 + 迟到折算 | 折算旷工是新增字段，确认后能否被覆盖写未验证 | 确认后改 `late_to_absent_count` 再生成，应被拒绝 |
| G4 | 调休余额为负 + 离职 | 负余额与离职结算的交互未验证 | 用超 3 天调休后离职 |
| G5 | 试用期 / 入职当天 | 入职当日无排班是否算旷工，规则未明确也未测 | `hireDate = 当月工作日`，且当天无排班 |
| G6 | 多角色数据权限矩阵 | 部门经理/本人/HR 三种视角只测了本人视角 | 3 个账号：HR、客服部经理、普通员工，同一月份对比可见范围 |
| G7 | 绩效分布真实样本 | 只有纯函数夹具，没有「周期内 20 人已定级」的库内样本 | 周期内造 10~20 条评估，等级按 1/2/5/1/1 分布 |
| G8 | 绩效与算薪联动 | 绩效等级影响奖金系数的链路完全没数据 | 定级 S/A/B 各 1 人，验证奖金系数取值 |

## 9. 扩展方式（怎么加一个画像）

1. **改剧本**：`seed-demo-attendance.ts` 的 `punchPlanOf(index, dayIndex)` 增加一个 `case`，
   并把取模基数从 `% 6` 改成新的分支数。
2. **改断言**：在 `monthly-engine.spec.ts` 或对应 `engine/*.spec.ts` 里加一条纯函数用例，
   **不要**为了验证一个字段去写一份完整日报夹具。
3. **验口径**：如果改动涉及 `buildMonthly` / `workday-calendar`，
   必须同时跑 `replay:attendance`，它会在口径漂移时先亮红灯。

## 10. 验收命令

```bash
# 后端全量（含引擎、服务、回放对账）
cd backend && npx jest --runInBand && npx tsc -p tsconfig.json --noEmit

# 只跑计算口径
npx jest src/attendance/engine src/performance/engine --runInBand

# 只跑外部口径对账
npm run replay:attendance

# 前端（月报列、逐日格抽屉、考勤组页）
cd frontend && npx jest --runInBand && npx tsc -p tsconfig.json --noEmit
```

**当前基线**：后端 156 套件 / 2052 例、前端 119 套件 / 1175 例全绿。

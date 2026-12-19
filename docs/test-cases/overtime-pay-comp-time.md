# 测试用例：加班费倍率与调休逻辑（ADR-0041 ~ ADR-0043）

- 版本：2026-12-17
- 范围：加班费倍率配置、加班补偿策略（保留待选）、月报口径、算薪加班费、调休产生/消耗/余额
- 基础数据：员工张三，基本工资 **8700 元/月** → 小时基数 = 8700 ÷ 21.75 ÷ 8 = **50 元/小时**；班次 09:00–18:00；日历：2026-12-16（周三，平日）、2026-12-19（周六，休息日）、2026-12-25（已登记 `holiday`，法定节假日）

## 一、加班费倍率设置

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-001 | P0 | 无任何考勤设置数据 | 进入「考勤设置」页 | 「加班规则」卡片展示默认值：平日 1.5、休息日 2、法定 3；补偿默认策略为「保留待选」；超期处理为「自动转调休」 |
| TC-OT-002 | P0 | 管理员登录 | 将平日倍率改为 1、休息日改为 1、法定改为 1，点击保存，刷新页面 | 保存成功；刷新后仍显示 1 / 1 / 1（`GET /attendance/settings` 返回对应值） |
| TC-OT-003 | P0 | 管理员登录 | 依次尝试填写 -0.1、5.1、abc 并保存 | 前端 InputNumber 限制在 0~5；直接调接口传非法值返回参数校验错误（`PARAM_INVALID`）；数据库存非法值时算薪回退默认 1.5/2/3 |
| TC-OT-004 | P1 | 管理员登录 | 将平日倍率改为 1.25、休息日 1.8、法定 2.5 并保存 | 保存成功，允许两位小数 |
| TC-OT-005 | P2 | 普通员工无 `attendance:manage` 权限 | 调用 `PUT /attendance/settings` | 返回无权限；设置值不变 |
| TC-OT-006 | P1 | 管理员登录 | 将补偿默认策略改为「自动转加班费」并保存 | 保存成功，刷新后仍为「自动转加班费」 |

## 二、算薪加班费计算（独立薪资项）

> 仅统计 `status=approved` 且 `compensation=overtime_pay` 的加班申请；转调休与保留待选不计加班费。

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-010 | P0 | 倍率默认 1.5/2/3；已确认月报：平日 8h、休息日 4h、法定 2h 均转加班费 | 创建算薪批次 | 明细含独立项「加班费」（code=`overtime`）= 8×50×1.5 + 4×50×2 + 2×50×3 = 600+400+300 = **1300 元**；总额定点累加与明细一致 |
| TC-OT-011 | P0 | 倍率全部改为 1；月报平日 8h 转加班费 | 创建算薪批次 | 加班费 = 8×50×1 = **400 元**（等于正常工资的小时工资） |
| TC-OT-012 | P0 | 倍率全部改为 0；月报平日 8h、休息日 4h、法定 2h 转加班费 | 创建算薪批次 | **不产生**「加班费」薪资项 |
| TC-OT-013 | P1 | 倍率 1.25/1.8/2.5；月报平日 8h、休息日 4h、法定 2h 转加班费 | 创建算薪批次 | 加班费 = 500 + 360 + 250 = **1110 元** |
| TC-OT-014 | P0 | 倍率默认；月报中加班全部为转调休或保留待选 | 创建算薪批次 | 不产生「加班费」项（`overtimePay*Hours` 全为 0） |
| TC-OT-015 | P1 | 月报含转调休 8h + 转加班费 8h（平日），倍率 1.5 | 创建算薪批次 | 仅按转加班费 8h 计薪 = 8×50×1.5 = **600 元**，转调休部分不计加班费 |
| TC-OT-016 | P1 | 已用倍率 1.5 生成算薪批次 A | 将平日倍率改为 1，再次查询批次 A；新建批次 B（同月数据） | 批次 A 加班费金额不变；批次 B 按新倍率 1 计算（改设置不追溯已生成批次） |
| TC-OT-017 | P1 | 月报未确认 | 调用 `POST /payroll/runs` | 返回「该月份考勤月报尚未确认」，不产生加班费 |

## 三、加班补偿策略（申请时）

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-020 | P0 | 默认策略 `keep`（保留待选） | 员工提交加班申请：2026-12-16 18:00–21:00（3h），不选补偿方式 | 创建成功，`hours=3`，`compensation=pending`（保留待选），状态 `pending` |
| TC-OT-021 | P0 | 默认策略 `keep` | 申请时显式选择「转调休」 | `compensation=comp_time` |
| TC-OT-022 | P0 | 默认策略 `keep` | 申请时显式选择「转加班费」 | `compensation=overtime_pay` |
| TC-OT-023 | P1 | 策略改为 `auto_comp_time` | 不选补偿方式提交申请 | `compensation=comp_time`（按系统策略兜底） |
| TC-OT-024 | P1 | 策略改为 `auto_overtime_pay` | 不选补偿方式提交申请 | `compensation=overtime_pay` |
| TC-OT-025 | P0 | 任意策略 | 申请跨天加班：2026-12-16 22:00 – 2026-12-17 02:30 | `hours=4.5`（按起止差值，保留 1 位小数），`overtimeDate=2026-12-16` |
| TC-OT-026 | P1 | 任意策略 | 提交结束时间早于开始时间 / 时长为 0 | 前端提示「结束时间需晚于开始时间」；直接调接口返回参数错误 |
| TC-OT-027 | P1 | 任意策略 | 客户端伪造 `hours=99`，起止时间 18:00–20:00 | 后端忽略客户端 `hours`，按起止时间计算 `hours=2` |
| TC-OT-028 | P2 | 申请单已提交/审批中 | 尝试修改补偿方式 | 无修改入口；直接调 `POST /:id/compensation` 返回「加班未审批通过」 |

## 四、审批通过与保留待选流转

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-030 | P0 | 申请 `comp_time` 3h（平日）已提交 | 审批通过 | 调休额度增加 3÷8 = **0.375 天**；生成 `conversion` 流水；`isCompensated=true`；不产生加班费 |
| TC-OT-031 | P0 | 申请 `overtime_pay` 3h 已提交 | 审批通过 | 只把状态置为 `approved`；**不写调休额度、不写流水**；`isCompensated=false`；后续月报 `overtimePayWeekdayHours=3` |
| TC-OT-032 | P0 | 申请 `pending`（保留待选）3h 已提交 | 审批通过 | 状态 `approved`；补偿方式仍为 `pending`；不写调休额度、不计加班费 |
| TC-OT-033 | P0 | 保留待选 3h 已通过；该月月报未确认 | 本人在列表点击「转调休」 | 补偿方式变为 `comp_time`；调休额度 +0.375 天；写 `conversion` 流水；`isCompensated=true` |
| TC-OT-034 | P0 | 保留待选 3h 已通过；该月月报未确认 | 本人在列表点击「转加班费」 | 补偿方式变为 `overtime_pay`；不写调休额度；月报 `overtimePayWeekdayHours` 计入 3h（需重新生成月报/确认前生成） |
| TC-OT-035 | P0 | 保留待选记录已选择过（comp_time 或 overtime_pay） | 再次调用 `POST /:id/compensation` | 返回「该加班已确定补偿方式，不可重复选择」；调休额度不重复增加 |
| TC-OT-036 | P0 | 保留待选记录所在月月报已确认 | 调用 `POST /:id/compensation` | 返回「该月月报已确认，无法再选择补偿方式」；记录与额度均不变 |
| TC-OT-037 | P1 | 保留待选记录属于其他部门员工；当前用户仅本部门权限 | 调用 `POST /:id/compensation` | 返回无数据权限（`DATA_NO_PERMISSION`） |
| TC-OT-038 | P1 | 保留待选 3h 已通过；该月月报未生成 | 生成该月月报（`POST /attendance/monthly/generate`） | 月报生成时自动把保留单结算为 `comp_time`：调休额度 +0.375 天、写流水、`isCompensated=true`；月报 `overtimeWeekdayHours=3`、`compTimeWeekdayHours=3` |
| TC-OT-039 | P1 | 同上，但系统设置 `overtimeKeepExpireAction=overtime_pay` | 生成该月月报 | 自动把保留单结算为 `overtime_pay`；不写调休；月报 `overtimePayWeekdayHours=3` |
| TC-OT-040 | P2 | 保留待选记录已结算后再重复触发生成月报 | 重复生成该月月报 | 不重复折算调休（幂等）；流水不重复 |

## 五、月报口径

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-050 | P0 | 同一员工同月：转调休 2h（平日）、转加班费 3h（休息日）、保留待选 4h（平日） | 生成该月月报（保留单自动转调休后） | 若保留单超期自动转调休：`overtimeHours=9`、`overtimeWeekdayHours=6`、`overtimeWeekendHours=3`；`compTimeWeekdayHours=6`、`overtimePayWeekendHours=3` |
| TC-OT-051 | P1 | 保留单尚未结算（如手工构造月报生成前数据） | 查看月报分桶 | 总加班 `overtimeHours` 包含保留待选小时；`compTime*` 与 `overtimePay*` 不包含保留待选 |
| TC-OT-052 | P0 | 已批加班 8h 落在 2026-12-25（法定） | 生成 12 月月报 | 归入 `overtimeHolidayHours=8`，而非平日/休息日桶 |
| TC-OT-053 | P1 | 已批加班 8h 落在 2026-12-19（周六） | 生成 12 月月报 | 归入 `overtimeWeekendHours=8` |
| TC-OT-054 | P0 | 日报上存在历史 `overtimeMinutes=999`，但无加班申请 | 生成月报 | 月报加班小时为 **0**（日报不再参与加班统计） |
| TC-OT-055 | P1 | 加班申请状态为 `pending` / `approving` / `rejected` | 生成月报 | 不计入任何加班桶 |
| TC-OT-056 | P1 | 工作日无排班到岗（休息日/法定） | 重算日报 | 生成日报记录出勤事实，但日报加班字段全为 0；月报加班只认申请 |

## 六、调休逻辑

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-060 | P0 | `overtime_to_leave_hours` 默认 8；转调休加班 8h（2026-12-16） | 审批通过 | 调休额度（compensatory，2026 年 12 月）`totalDays +1`；流水 `changeType=conversion`、`amount=1`、`balanceBefore/After` 正确；`reason` 含加班小时 |
| TC-OT-061 | P1 | 设置 `overtime_to_leave_hours=10`；转调休加班 10h | 审批通过 | 调休额度 +1 天（按新比率折算） |
| TC-OT-062 | P0 | 转调休加班 10h（2026-11-20，年假型/年额度 month=0） | 审批通过 | 入账到 2026 年、`month=0` 的额度行（按加班日期所属年月） |
| TC-OT-063 | P0 | 已折算调休的加班 10h（1 天） | 审批驳回 / 撤回 | 按同一比率扣回 1 天（额度不低于 0）；写 `deduction` 流水；`isCompensated=false` |
| TC-OT-064 | P1 | 同一加班重复投递审批通过事件 | 重复触发事件 | 只入账一次（`isCompensated` 一次性令牌生效），不产生第二条流水 |
| TC-OT-065 | P0 | 员工调休额度 1 天；提交调休请假 4 小时（0.5 天，假期类型 `countsAsCompTime=true`） | 审批通过 | 调休额度 `usedDays +0.5`；余额 `totalDays − usedDays` 正确；请假驳回/撤回则 `usedDays −0.5` |
| TC-OT-066 | P0 | 已批转调休加班共 16h；已批调休请假共 4h | 查询调休余额接口 | 推导口径 `accruedHours=16`、`usedHours=4`、`balanceHours=12`；与 `vacationBalance` 操作口径（2 天 − 0.5 天 = 1.5 天）一致 |
| TC-OT-067 | P1 | 员工尚无转调休加班，已批调休请假 8h | 查询调休余额 | `balanceHours=-8`（负余额照实返回，不截断为 0），页面提示交人事核对 |
| TC-OT-068 | P0 | 2026-12 入账的调休 1 天 | 2027 年 1 月查询余额 | 调休额度仍存在（永久有效、不设过期清零） |
| TC-OT-069 | P0 | 加班申请 `overtime_pay` 8h 已通过 | 调用兑换调休接口 `convertOvertimeToCompensatory` | 返回「该加班已选择转加班费，不可再兑换调休」；不写额度 |
| TC-OT-070 | P1 | 加班申请 `pending` 8h 已通过 | 调用兑换调休接口 | 兑换成功，同时补偿方式落为 `comp_time`、`isCompensated=true` |
| TC-OT-071 | P1 | 已兑换过调休的加班 | 再次调用兑换接口 | 返回「加班已兑换调休」（`OVERTIME_ALREADY_COMPENSATED`） |
| TC-OT-072 | P1 | 加班 8h，兑换接口传 hours=10 | 调用兑换接口 | 返回「兑换小时数超出加班时长」 |
| TC-OT-073 | P2 | 无调休假期类型配置（`compensatory` 缺失） | 审批通过 `comp_time` 加班 / 保留单月报超期结算 | 不写额度（保留待选不结算），记录日志；月报中保留单仍计入总加班 |
| TC-OT-074 | P1 | 已批转调休加班 8h 已入账，后员工离职 | 查看调休余额与流水 | 额度与流水保留可追溯，不被删除 |

## 七、权限与数据范围

| 编号 | 优先级 | 前置条件 | 操作步骤 | 预期结果 |
| --- | --- | --- | --- | --- |
| TC-OT-080 | P1 | 普通员工 | 访问加班申请列表 | 仅看到自己的加班记录；不能为他人申请加班（后端校验数据范围） |
| TC-OT-081 | P1 | 普通员工 | 调用 `POST /overtime-records/:id/compensation` 操作他人记录 | 返回无权限（`DATA_NO_PERMISSION`） |
| TC-OT-082 | P2 | 人事（`attendance:manage`） | 为数据范围内员工选择补偿方式 | 成功；越权部门被拒绝 |

## 八、关键边界与回归

| 编号 | 优先级 | 场景 | 预期结果 |
| --- | --- | --- | --- |
| TC-OT-090 | P1 | 加班 0.5h，8 小时=1 天 | 调休天数 = 0.0625 天（Decimal 精确，无浮点误差） |
| TC-OT-091 | P1 | 保留待选申请审批被驳回 | 不折算调休、不计加班费，状态 `rejected` |
| TC-OT-092 | P1 | 月报已确认后补提交加班申请并审批通过 | 不回写已确认月报；加班费走后续工资调整项（或次月处理） |
| TC-OT-093 | P2 | 倍率设置为 5（上限） | 允许保存，算薪按 5 倍计算 |
| TC-OT-094 | P2 | 倍率设置为 0.5 | 允许保存，算薪按 0.5 倍计算 |
| TC-OT-095 | P1 | 日报重算 | 日报 `overtime*Minutes` 全为 0，不读取加班申请 |
| TC-OT-096 | P1 | 单次打卡 09:00（班次 09:00–18:00） | 迟到 0、早退 0，缺下班卡标记，不再出现早退 540 分钟 |
| TC-OT-097 | P1 | 导入 Excel 打卡时间只有日期 `2026-12-16` | 该行报错「缺少时分」，不补 00:00:00 入库，其他有效行正常导入 |

## 九、自动化测试覆盖对照

| 模块 | 已有自动化用例文件 |
| --- | --- |
| 倍率读取与解析 | `backend/src/attendance/overtime-rates.ts`（由算薪/设置用例间接覆盖） |
| 设置默认值/读写 | `backend/src/attendance/settings.service.spec.ts` |
| 算薪倍率公式 | `backend/src/payroll/engine/payroll-engine.spec.ts`（含 1 倍、0 倍、自定义倍率） |
| 加班补偿分桶 | `backend/src/attendance/engine/overtime-compensation.spec.ts`（含 pending 分桶） |
| 申请创建补偿方式 | `backend/src/attendance/vacation.service.spec.ts`（默认 pending、显式覆盖、策略兜底） |
| 保留待选选择 | `backend/src/attendance/vacation.service.spec.ts`（转调休/转加班费/月报已确认/重复选择） |
| 审批监听 | `backend/src/attendance/attendance-approval.listener.spec.ts`（comp_time 折算、overtime_pay/pending 不折算、重复事件幂等） |
| 月报口径与超期结算 | `backend/src/attendance/attendance-monthly.service.spec.ts`（含保留单自动转调休） |
| 算薪批次读取倍率 | `backend/src/payroll/payroll.service.spec.ts` |
| 前端设置页/加班申请页 | `frontend/src/app/(dashboard)/attendance/settings/__tests__/page.test.tsx`、`frontend/src/features/attendance/__tests__/vacation-overtime.test.tsx` |

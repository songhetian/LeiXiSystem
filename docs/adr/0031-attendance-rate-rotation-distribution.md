# ADR-0031 考勤计算补齐应出勤/出勤率/迟到折算，排班支持轮转，绩效等级分布校验

- 状态：已采纳
- 日期：2026-12-14
- 关联：ADR-0029（计算口径）、ADR-0030（钉钉报表对齐）、S24 批次八

## 背景

ADR-0030 把月报字段补齐到能与钉钉报表逐列对照后，还剩三处「算了但算不全」和一处「能配但不生效」：

1. **月报只有出勤天数（分子），没有应出勤天数（分母）**。全勤奖、部门横向对比、月度趋势都缺基数；
   请假多的人出勤天数低，但没有分母就无法判断「是真低还是假少」。
2. **钉钉「累计迟到」规则没落地**：迟到 N 次可以折算旷工天，本系统只有迟到次数，没有折算。
3. **排班只能整组排同一个班次**：三班倒的门店/客服线要么逐人排上千条，要么根本不排。
4. **绩效等级比例只能写在制度里**：校准会没有数据支撑，「末位」多少人不清楚。

## 决策

### 1. 月报：`shouldWorkDays` + `attendanceRate`

- `shouldWorkDays` = 当月**排班的非休息日**天数（含请假、旷工），不含 `weekend` / `holiday`。
- `attendanceRate` = `workDays / shouldWorkDays × 100`，两位小数；分母为 0 时取 **0 而不是 100**
  —— 全月休息的人不该显示「出勤率 100%」这种误导性满分。
- 口径理由：若把请假排除在应出勤之外，「请假越多出勤率越高」，指标立刻失去意义。

### 2. 迟到累计折算旷工：`lateToAbsentDays`

- 配置项 `attendance.late_to_absent_count`（每 N 次迟到折 1 天旷工，**默认 0 = 关闭**）。
- 向下取整：不满一档不折算，避免「3 次迟到扣 1 天」被理解成「1 次也算一部分」。
- **独立字段，不并入 `absentDays`**：真实旷工（人没来）与折算旷工（人来得太晚）的追责与扣款
  规则不同，混在一起就无法区分，也没法单独申诉。
- 月报生成时直接读 KV 配置，不注入 `AttendanceSettingsService`
  —— 避免 settings ← daily ← monthly 的构造期依赖环。

### 3. 排班轮转：`AttendanceGroup.rotationShiftIds` + `rotationCycleDays`

- 考勤组可配班次序列（如 `[早, 中, 晚]`）与周期天数，按周期逐日轮换。
- 班次优先级：**请求显式指定 > 轮转序列 > 组默认班次**；三者都没有则报错，不猜。
- 周期天数 > 序列长度时，超出的天数**沿用最后一个班次**（`[早,晚]` 配 3 天 = 早、晚、晚），
  而不是回到第一个 —— 回到第一个无法表达「周末固定晚班」。
- 轮转日序按**自然日**连续计算（含被 `weekdays` 跳过的周末），保证同一区间重跑结果一致，
  不会因为跳过周末而错位。

### 4. 绩效等级分布：只校验、不强制改写

- `PerformanceCycle.distributionEnabled` + `distributionRatios`（百分比 JSON）。
- `GET /performance/cycles/:id/distribution` 返回实际/目标人数与偏差说明，供校准会使用。
- **不做强制改写**：强制分布是否必须刷掉「末位」是管理决策。让算法直接踩人改等级，
  比例配错或人数太少就会把稳定输出的人批量打成 D。算法只负责把事实摆出来。
- 容差默认 1 人：小数人数四舍五入必然产生 ±1 偏差，不容错会让小部门永远「不合格」。
- 比例合计不是 100 时按实际总和归一，避免配成 120% 就全员超标。

## 影响

- 迁移：`prisma/migrations/20261214100000_attendance_rate_and_rotation`
- 纯函数：`attendance/engine/rotation.ts`、`monthly-engine.ts`（新增 3 个字段与 options）、
  `performance/engine/score.ts#checkRatingDistribution`（均有 spec）
- 接口：`POST /schedules/batch-by-group` 支持轮转；`/attendance/groups` 支持轮转字段；
  `GET /performance/cycles/:id/distribution` 新增
- 前端：月报页新增「应出勤」「出勤率」列；考勤组弹窗新增「轮转班次」「轮转周期」

## 未纳入

- 弹性/自由班次（只校验工时、不判迟到早退）：需要班次类型区分与打卡判定分支，另开 ticket。
- 出差 / 外出（ADR-0030 已记录）。

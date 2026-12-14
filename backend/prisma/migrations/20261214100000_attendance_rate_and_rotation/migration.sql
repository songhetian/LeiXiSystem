-- 考勤月报「应出勤/出勤率/迟到折算旷工」+ 排班轮转 + 绩效等级分布（ADR-0031）
--
-- 1) 月报：钉钉月报有「应出勤天数」与出勤率，算薪/全勤奖需要分母；
--    另有「累计迟到折算旷工」规则，每 N 次迟到折 1 天旷工（N 为 0 时关闭）。
--    折算结果单独一列，不并入 absent_days：真实旷工与折算旷工的追责不同。
-- 2) 排班：考勤组增加轮转班次序列与周期天数，一键生成整月三班倒排班。
-- 3) 绩效：考核周期可开启等级强制分布（只校验/报告，不自动改写等级）。

ALTER TABLE `attendance_monthly`
    ADD COLUMN `should_work_days` DECIMAL(5, 1) NOT NULL DEFAULT 0,
    ADD COLUMN `attendance_rate` DECIMAL(5, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `late_to_absent_days` DECIMAL(5, 1) NOT NULL DEFAULT 0;

ALTER TABLE `attendance_groups`
    ADD COLUMN `rotation_shift_ids` JSON NULL,
    ADD COLUMN `rotation_cycle_days` INTEGER NOT NULL DEFAULT 1;

ALTER TABLE `performance_cycles`
    ADD COLUMN `distribution_enabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `distribution_ratios` JSON NULL;

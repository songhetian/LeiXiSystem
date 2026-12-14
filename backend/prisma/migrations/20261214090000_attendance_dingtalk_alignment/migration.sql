-- 考勤口径对齐钉钉报表（ADR-0030）
--
-- 依据公司真实导出的钉钉《考勤报表 2026-11》差异补齐：
--   1) 迟到分级：严重迟到 / 旷工迟到（钉钉分三列统计）
--   2) 缺卡分方向：上班缺卡 / 下班缺卡（原实现只有一个 missing_punch 异常类型）
--   3) 休息天数、工作时长（钉钉月报同名字段）
--   4) 加班按「补偿方式 × 日类型」交叉分桶（转调休 / 转加班费）
--   5) 请假按假期类型分桶（事假/调休/病假/年假…各列小时与天）
--   6) 考勤组实体（钉钉式「一组共享默认班次的人」，与部门两条正交维度）
--
-- 口径约定（与既有字段的关系，避免算薪被改动）：
--   - late_count 仍是「全部迟到天数」，serious/absent_late 是其子集，不叠加计数；
--   - total_late_minutes 仍是全部迟到分钟，serious_late_minutes 是其中子集；
--   - overtime_*_hours 是「实际加班」口径（来自日报），
--     comp_time_*/overtime_pay_* 是「已批申请」口径（来自加班记录），两者差异即漏申请。

-- 1) 考勤组
CREATE TABLE `attendance_groups` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `code` VARCHAR(50) NOT NULL,
    `name` VARCHAR(50) NOT NULL,
    `department_id` INTEGER NULL,
    `shift_id` INTEGER NULL,
    `leader_id` INTEGER NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'active',
    `description` VARCHAR(200) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `attendance_groups_code_key`(`code`),
    INDEX `attendance_groups_department_id_idx`(`department_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `attendance_groups`
    ADD CONSTRAINT `attendance_groups_department_id_fkey` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT `attendance_groups_shift_id_fkey` FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `employees`
    ADD COLUMN `attendance_group_id` INTEGER NULL,
    ADD INDEX `employees_attendance_group_id_idx`(`attendance_group_id`),
    ADD CONSTRAINT `employees_attendance_group_id_fkey` FOREIGN KEY (`attendance_group_id`) REFERENCES `attendance_groups`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- 2) 假期类型：计量单位 + 是否抵扣调休额度
ALTER TABLE `vacation_types`
    ADD COLUMN `unit` VARCHAR(10) NOT NULL DEFAULT 'day',
    ADD COLUMN `counts_as_comp_time` BOOLEAN NOT NULL DEFAULT false;

-- 3) 加班记录：补偿方式
ALTER TABLE `overtime_records`
    ADD COLUMN `compensation` VARCHAR(20) NOT NULL DEFAULT 'comp_time';

-- 4) 考勤日报：迟到分级 / 缺卡方向 / 工作时长
ALTER TABLE `attendance_daily`
    ADD COLUMN `late_level` VARCHAR(20) NOT NULL DEFAULT 'normal',
    ADD COLUMN `missing_in` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `missing_out` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `work_minutes` INTEGER NOT NULL DEFAULT 0;

-- 5) 考勤月报：休息天数 / 工作时长 / 迟到分级 / 缺卡方向 / 加班补偿分桶
ALTER TABLE `attendance_monthly`
    ADD COLUMN `rest_days` DECIMAL(5, 1) NOT NULL DEFAULT 0,
    ADD COLUMN `work_minutes` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `serious_late_count` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `serious_late_minutes` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `absent_late_count` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `missing_in_count` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `missing_out_count` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `comp_time_weekday_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `comp_time_weekend_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `comp_time_holiday_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `overtime_pay_weekday_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `overtime_pay_weekend_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `overtime_pay_holiday_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0;

-- 6) 月报请假明细（按假期类型分桶，生成月报时整表重写）
CREATE TABLE `attendance_monthly_leave_details` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `employee_id` INTEGER NOT NULL,
    `monthly_id` INTEGER NOT NULL,
    `month` CHAR(7) NOT NULL,
    `vacation_type_id` INTEGER NULL,
    `vacation_type_code` VARCHAR(50) NOT NULL,
    `vacation_type_name` VARCHAR(100) NOT NULL,
    `minutes` INTEGER NOT NULL DEFAULT 0,
    `days` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    `unit` VARCHAR(10) NOT NULL DEFAULT 'day',
    `unpaid_minutes` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `amld_emp_month_type_key`(`employee_id`, `month`, `vacation_type_code`),
    INDEX `attendance_monthly_leave_details_monthly_id_idx`(`monthly_id`),
    INDEX `attendance_monthly_leave_details_month_idx`(`month`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `attendance_monthly_leave_details`
    ADD CONSTRAINT `attendance_monthly_leave_details_employee_id_fkey` FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT `attendance_monthly_leave_details_monthly_id_fkey` FOREIGN KEY (`monthly_id`) REFERENCES `attendance_monthly`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

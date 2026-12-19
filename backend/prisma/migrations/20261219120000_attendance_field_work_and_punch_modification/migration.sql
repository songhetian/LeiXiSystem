-- 考勤：外出/出差申请、管理员改卡审计、外勤打卡与报表字段
--
-- 1. attendance_field_work：外出/出差申请（审批通过后作为外勤打卡依据，并汇总进日报/月报）
-- 2. attendance_punch_modification：管理员改卡审计记录
-- 3. attendance_daily / attendance_monthly 增加外出、出差时长汇总字段
-- 4. punch_logs 增加地址/经纬度/外勤类型/结果文案字段，source 枚举增加 makeup

ALTER TABLE `attendance_daily`
    ADD COLUMN `outing_minutes` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `trip_minutes` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `attendance_monthly`
    ADD COLUMN `outing_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `trip_hours` DECIMAL(6, 2) NOT NULL DEFAULT 0;

ALTER TABLE `punch_logs`
    ADD COLUMN `address` VARCHAR(255) NULL,
    ADD COLUMN `latitude` DECIMAL(10, 6) NULL,
    ADD COLUMN `longitude` DECIMAL(10, 6) NULL,
    ADD COLUMN `field_work_type` VARCHAR(20) NULL,
    ADD COLUMN `result_label` VARCHAR(100) NULL,
    MODIFY `source` ENUM('import', 'db', 'api', 'manual', 'makeup') NOT NULL DEFAULT 'import';

CREATE TABLE `attendance_field_work` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `employee_id` INTEGER NOT NULL,
    `type` VARCHAR(20) NOT NULL,
    `start_time` DATETIME NOT NULL,
    `end_time` DATETIME NOT NULL,
    `days` DECIMAL(6, 2) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `approval_instance_id` INTEGER NULL,
    `approver_id` INTEGER NULL,
    `approved_at` DATETIME(3) NULL,
    `approval_note` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `attendance_field_work_employee_id_start_time_end_time_idx`(`employee_id`, `start_time`, `end_time`),
    INDEX `attendance_field_work_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `attendance_punch_modification` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `employee_id` INTEGER NOT NULL,
    `work_date` DATE NOT NULL,
    `punch_type` VARCHAR(10) NOT NULL,
    `original_punch_time` DATETIME NULL,
    `new_punch_time` DATETIME NOT NULL,
    `result` VARCHAR(20) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `note` VARCHAR(500) NULL,
    `images` JSON NULL,
    `operator_id` INTEGER NOT NULL,
    `operator_name` VARCHAR(50) NOT NULL,
    `operator_employee_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `attendance_punch_modification_employee_id_work_date_idx`(`employee_id`, `work_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `attendance_field_work`
    ADD CONSTRAINT `attendance_field_work_employee_id_fkey` FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

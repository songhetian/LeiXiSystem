-- ADR-0044：加班补偿三级配置 + 调休来源分账 + 离职结算

-- 1. 调休流水扩展来源与扣减拆分明细
ALTER TABLE `vacation_balance_changes`
    ADD COLUMN `source` VARCHAR(20) NULL,
    ADD COLUMN `source_breakdown` JSON NULL;

-- 2. 加班补偿规则（部门 / 员工覆盖，字段级继承）
CREATE TABLE `overtime_compensation_rules` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `scope` VARCHAR(20) NOT NULL,
    `target_id` INTEGER NOT NULL,
    `compensation_mode` VARCHAR(20) NULL,
    `overtime_rate` DECIMAL(5, 2) NULL,
    `weekday_rate` DECIMAL(5, 2) NULL,
    `weekend_rate` DECIMAL(5, 2) NULL,
    `holiday_rate` DECIMAL(5, 2) NULL,
    `remark` VARCHAR(255) NULL,
    `updated_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `overtime_compensation_rules_scope_target_id_key`(`scope`, `target_id`),
    INDEX `overtime_compensation_rules_scope_idx`(`scope`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 3. 离职结算单（employeeId 唯一保证幂等）
CREATE TABLE `resign_settlements` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `employee_id` INTEGER NOT NULL,
    `resign_date` DATE NOT NULL,
    `settled_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `overtime_pay_hours` DECIMAL(8, 2) NOT NULL DEFAULT 0,
    `cashout_days` DECIMAL(8, 2) NOT NULL DEFAULT 0,
    `cashout_amount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `cleared_days` DECIMAL(8, 2) NOT NULL DEFAULT 0,
    `detail` JSON NULL,
    `settled_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `resign_settlements_employee_id_key`(`employee_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 社保公积金参保方案 / 参保员工 + 工资条签字
--
-- 参考钉钉「智能薪酬 → 社保公积金 / 工资条」设计：
--   参保方案：按城市建方案，配置五险 + 公积金的单位/个人比例、基数上下限；
--   参保员工：员工挂方案并申报缴费基数、起缴月、投保方式，逐月落各险种金额；
--   工资条签字：基础版点击确认（click）/ 专业版手写签名（handwriting）两档凭证。
-- 口径：工伤、生育个人不缴费（个人侧 0），只有单位承担 —— 与工资条个人扣款项一致。

-- 1) 参保方案
CREATE TABLE `social_insurance_plans` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `code` VARCHAR(30) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `city` VARCHAR(50) NOT NULL,
    `rates` JSON NOT NULL,
    `base_min` DECIMAL(10, 2) NOT NULL,
    `base_max` DECIMAL(10, 2) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'active',
    `description` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `social_insurance_plans_code_key`(`code`),
    INDEX `social_insurance_plans_city_idx`(`city`),
    INDEX `social_insurance_plans_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 2) 参保员工（逐月申报）
CREATE TABLE `social_insurance_enrollments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `employee_id` INTEGER NOT NULL,
    `plan_id` INTEGER NOT NULL,
    `base_amount` DECIMAL(10, 2) NOT NULL,
    `start_month` CHAR(7) NOT NULL,
    `payment_method` VARCHAR(20) NOT NULL DEFAULT 'self',
    `status` VARCHAR(20) NOT NULL DEFAULT 'insured',
    `amounts` JSON NULL,
    `month` CHAR(7) NULL,
    `remark` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `social_insurance_enrollments_employee_id_month_key`(`employee_id`, `month`),
    INDEX `social_insurance_enrollments_plan_id_idx`(`plan_id`),
    INDEX `social_insurance_enrollments_status_idx`(`status`),
    INDEX `social_insurance_enrollments_month_idx`(`month`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `social_insurance_enrollments`
    ADD CONSTRAINT `social_insurance_enrollments_employee_id_fkey` FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT `social_insurance_enrollments_plan_id_fkey` FOREIGN KEY (`plan_id`) REFERENCES `social_insurance_plans`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3) 工资条签字
CREATE TABLE `payslip_signatures` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `payslip_id` INTEGER NOT NULL,
    `employee_id` INTEGER NOT NULL,
    `method` VARCHAR(20) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `signature_image` VARCHAR(255) NULL,
    `signed_at` DATETIME(3) NULL,
    `client_ip` VARCHAR(64) NULL,
    `remark` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `payslip_signatures_payslip_id_key`(`payslip_id`),
    INDEX `payslip_signatures_employee_id_idx`(`employee_id`),
    INDEX `payslip_signatures_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `payslip_signatures`
    ADD CONSTRAINT `payslip_signatures_payslip_id_fkey` FOREIGN KEY (`payslip_id`) REFERENCES `payslips`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT `payslip_signatures_employee_id_fkey` FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

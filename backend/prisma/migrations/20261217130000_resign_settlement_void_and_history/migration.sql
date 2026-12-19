-- ADR-0044 优化：离职结算单支持作废（复职重聘保留历史）与按离职日期唯一
ALTER TABLE `resign_settlements`
    ADD COLUMN `voided_at` DATETIME(3) NULL,
    ADD COLUMN `voided_by` INTEGER NULL,
    DROP INDEX `resign_settlements_employee_id_key`,
    ADD INDEX `resign_settlements_employee_id_idx`(`employee_id`),
    ADD UNIQUE INDEX `resign_settlements_employee_id_resign_date_key`(`employee_id`, `resign_date`);

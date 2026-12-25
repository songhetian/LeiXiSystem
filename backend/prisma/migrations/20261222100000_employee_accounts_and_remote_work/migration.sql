-- 员工账号首次登录强制改密
ALTER TABLE `users` ADD COLUMN `must_change_password` TINYINT(1) NOT NULL DEFAULT 0;

-- 居家/异地办公授权（按员工或部门设置生效时间段）
CREATE TABLE `attendance_remote_works` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `scope_type` VARCHAR(20) NOT NULL,
  `employee_id` INT NULL,
  `department_id` INT NULL,
  `type` VARCHAR(20) NOT NULL,
  `start_time` DATETIME(3) NOT NULL,
  `end_time` DATETIME(3) NOT NULL,
  `city` VARCHAR(100) NULL,
  `address` VARCHAR(255) NULL,
  `note` VARCHAR(255) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  `created_by` INT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `attendance_remote_works_employee_id_idx` (`employee_id`),
  KEY `attendance_remote_works_department_id_idx` (`department_id`),
  KEY `attendance_remote_works_start_time_end_time_idx` (`start_time`, `end_time`),
  CONSTRAINT `attendance_remote_works_employee_id_fkey` FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `attendance_remote_works_department_id_fkey` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

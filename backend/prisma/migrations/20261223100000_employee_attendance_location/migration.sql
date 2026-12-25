-- 员工归属主打卡点：用于按打卡点统计人数与人员明细
ALTER TABLE `employees` ADD COLUMN `attendance_location_id` INTEGER NULL;

CREATE INDEX `employees_attendance_location_id_idx` ON `employees`(`attendance_location_id`);

ALTER TABLE `employees` ADD CONSTRAINT `employees_attendance_location_id_fkey`
  FOREIGN KEY (`attendance_location_id`) REFERENCES `attendance_locations`(`id`)
  ON DELETE SET NULL ON UPDATE CASCADE;

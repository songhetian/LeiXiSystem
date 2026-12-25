-- 居家/异地办公生效授权查询与定位异常待审查询的复合索引
CREATE INDEX `attendance_remote_works_status_start_time_end_time_idx` ON `attendance_remote_works`(`status`, `start_time`, `end_time`);

CREATE INDEX `attendance_remote_works_employee_id_status_start_time_end_ti_idx` ON `attendance_remote_works`(`employee_id`, `status`, `start_time`, `end_time`);

CREATE INDEX `attendance_remote_works_department_id_status_start_time_end__idx` ON `attendance_remote_works`(`department_id`, `status`, `start_time`, `end_time`);

CREATE INDEX `punch_logs_location_review_status_punch_time_idx` ON `punch_logs`(`location_review_status`, `punch_time`);

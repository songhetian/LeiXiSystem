-- 考勤异常记录：把幂等键 (employee_id, work_date, type) 固化为唯一索引
--
-- 此前 syncAutoExceptions 只在内存里按 (employeeId, workDate, type) 去重，
-- 并发重算（02:00 全量重算 vs 排班写入触发的重算）在内存快照与落库的时间差里
-- 仍会产生重复行，且重复行永远不会被 stale 清理逻辑删除，越积越多。
--
-- 业务侧配套：
--   - 自动重算 create 撞键 → 静默跳过（按「另一进程刚写入、口径相同」处理）；
--   - 手工补录撞键 → 409 EXCEPTION_RECORD_CONFLICT（2025）。
--
-- 注意：先清历史重复再建索引，否则索引创建直接失败；只删同键重复、保留最早一条，
-- 不触碰 updated_at（不影响 ApprovalReconciler 的「最近 1 小时终态单」窗口）。

DELETE FROM `attendance_exceptions`
WHERE `id` NOT IN (
    SELECT `keep_id` FROM (
        SELECT MIN(`id`) AS `keep_id`
        FROM `attendance_exceptions`
        GROUP BY `employee_id`, `work_date`, `type`
    ) AS `keep_rows`
);

CREATE UNIQUE INDEX `aexc_emp_date_type_key` ON `attendance_exceptions`(`employee_id`, `work_date`, `type`);

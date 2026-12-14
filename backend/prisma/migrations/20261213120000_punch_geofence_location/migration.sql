-- 打卡电子围栏（ADR-0027）：GPS 定位为主判据、内网 IP 兜底、居家人员免检
--
-- 1. employees.punch_policy：人员级位置策略。用人员字段而不是新建「考勤组」实体，
--    是为了让「固定居家办公的几个人」这类少数例外不引入一整套分组模型；
--    默认 office（需在公司围栏内），存量员工行为不变。
-- 2. attendance_locations.network_cidrs：公司内网网段（逗号分隔 IPv4 CIDR）。
--    浏览器拒绝/拿不到定位时用它判定「是否在公司网络内」。
-- 3. punch_logs 位置取证字段：只留证（坐标换算出的距离、精度、IP、UA）与
--    待审标记，**不参与迟到/早退/扣款口径** —— 定位异常是独立标记，
--    由人事在审核页面「认可 / 作废该次打卡」。
ALTER TABLE `employees`
    ADD COLUMN `punch_policy` VARCHAR(20) NOT NULL DEFAULT 'office';

ALTER TABLE `attendance_locations`
    ADD COLUMN `network_cidrs` VARCHAR(500) NULL;

ALTER TABLE `punch_logs`
    ADD COLUMN `location_status` VARCHAR(20) NULL,
    ADD COLUMN `distance_meters` INTEGER NULL,
    ADD COLUMN `accuracy` INTEGER NULL,
    ADD COLUMN `client_ip` VARCHAR(64) NULL,
    ADD COLUMN `user_agent` VARCHAR(255) NULL,
    ADD COLUMN `location_note` VARCHAR(200) NULL,
    ADD INDEX `punch_logs_location_status_idx` (`location_status`);

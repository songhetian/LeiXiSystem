-- 定位异常审核（ADR-0027 批次四）
--
-- 打卡时若位置结论为 suspicious / outside / unavailable，PunchLog 落
-- location_review_status='pending' 进入待审队列；人事在「定位异常审核」页
-- 认可（approved）或作废（voided）该次打卡。
--
-- 口径：审核结论只是取证复核结论，**不改迟到/早退/扣款口径**；
-- 作废时同步把 punch_logs.status 置为 ignored 并回滚当日日报的首/末卡后重算。
ALTER TABLE `punch_logs`
    ADD COLUMN `location_review_status` VARCHAR(20) NULL,
    ADD COLUMN `location_reviewed_by` INTEGER NULL,
    ADD COLUMN `location_reviewed_at` DATETIME(3) NULL,
    ADD COLUMN `location_review_note` VARCHAR(200) NULL,
    ADD INDEX `punch_logs_location_review_status_idx` (`location_review_status`);

-- 审批事件可靠投递：事务性事件发件箱（outbox）
CREATE TABLE `event_outbox` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_name` VARCHAR(80) NOT NULL,
    `payload` JSON NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `next_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_error` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processed_at` DATETIME(3) NULL,

    INDEX `event_outbox_status_next_attempt_at_idx`(`status`, `next_attempt_at`),
    INDEX `event_outbox_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 绩效评分模式（自动 / 手动 / 混合）
--
-- 每个考核周期可自选评分来源口径：
--   hybrid（默认）：人工分优先，无人工分回退目标完成度（历史行为，兼容老周期）
--   manual：只认自评/主管人工分，不回退目标进度
--   auto：只认目标加权完成度，忽略人工分
-- 口径集中在 performance/engine/score.ts#resolveScore。
-- 默认值 hybrid 保证存量周期行为不变，无需回填。

ALTER TABLE `performance_cycles`
  ADD COLUMN `score_mode` VARCHAR(20) NOT NULL DEFAULT 'hybrid' COMMENT '评分模式: hybrid/manual/auto' AFTER `distribution_ratios`;

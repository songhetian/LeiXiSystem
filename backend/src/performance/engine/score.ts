// S25 · 绩效评分与状态流转（domain 纯函数，零框架依赖）
//
// 背景：绩效评估的 finalScore / rating 此前完全由人工手填 —— 同一份评估单可以出现
// 「自评 90 / 主管 95 / 总分 60 / 等级 S」这种自相矛盾的数据，绩效奖金按等级发放时无法追溯；
// 目标权重也不校验合计，10 个目标各 20% 也能存进去，按权重摊分奖金直接算错。
// 参考钉钉/飞书绩效口径：总分 = 自评 20% + 主管 80%，等级按分段映射；
// 评估状态按 待自评 → 已自评 → 已评分 → 已定级 单向流转。
// 口径集中在此，服务层只负责读写库与抛业务错误。

export type Rating = 'S' | 'A' | 'B' | 'C' | 'D';

export const RATINGS: readonly Rating[] = ['S', 'A', 'B', 'C', 'D'];

/** 自评权重（钉钉默认口径） */
export const SELF_REVIEW_WEIGHT = 0.2;
/** 主管评分权重 */
export const MANAGER_REVIEW_WEIGHT = 0.8;

/** 单个员工在单周期内的目标权重合计上限（百分比） */
export const GOAL_WEIGHT_TOTAL_LIMIT = 100;

export const MIN_SCORE = 0;
export const MAX_SCORE = 100;

/** 等级分段：分数 ≥ 阈值即落入该等级 */
export const RATING_MIN_SCORE: Record<Rating, number> = {
  S: 95,
  A: 85,
  B: 75,
  C: 60,
  D: 0,
};

/** 评估状态流转：正式评估可跳过自评直接由主管打分（如试用期转正评估） */
export const REVIEW_STATUSES = ['pending', 'self_reviewed', 'manager_reviewed', 'finalized'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const REVIEW_STATUS_FLOW: Record<ReviewStatus, readonly ReviewStatus[]> = {
  pending: ['self_reviewed', 'manager_reviewed'],
  self_reviewed: ['manager_reviewed'],
  manager_reviewed: ['finalized'],
  finalized: [],
};

/** Prisma Decimal / 数字 / 字符串统一转数字，非法返回 null */
function numeric(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || Array.isArray(value)) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(n) ? n : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 评分是否合法（0~100 的有限数） */
export function isValidScore(value: unknown): boolean {
  const n = numeric(value);
  return n !== null && n >= MIN_SCORE && n <= MAX_SCORE;
}

/** 权重是否合法（0~100 的有限数） */
export function isValidWeight(value: unknown): boolean {
  const n = numeric(value);
  return n !== null && n >= 0 && n <= GOAL_WEIGHT_TOTAL_LIMIT;
}

/** 加权合计是否越界（others 为同周期同员工的其它目标权重之和） */
export function exceedsWeightTotal(
  otherWeights: number,
  incoming: number,
  limit = GOAL_WEIGHT_TOTAL_LIMIT,
): boolean {
  if (!Number.isFinite(otherWeights) || !Number.isFinite(incoming)) return false;
  // 浮点保护：0.1 + 0.2 之类的权重连加会得到 100.00000000000001
  return otherWeights + incoming > limit + 1e-9;
}

/**
 * 汇总目标权重之和（Decimal 安全）。
 * 目标权重是 Decimal(5,2)，Prisma 返回 Decimal 对象，直接相加会拼成字符串。
 */
export function sumWeights(goals: ReadonlyArray<{ weight?: unknown }>): number {
  let total = 0;
  for (const goal of goals) {
    const weight = numeric(goal.weight);
    if (weight !== null && weight > 0) total += weight;
  }
  return round2(total);
}

/**
 * 目标加权完成度（0~100）。
 *
 * 只统计权重 > 0 的目标，并按「已配置权重之和」归一：
 * 目标权重合计只配到 80% 时也能得到 0~100 的完成度，而不是被虚高的分母拉低。
 * 全部目标权重为 0（成立但未配权重）时返回 null，由调用方回退到人工评分。
 */
export function weightedGoalScore(
  goals: ReadonlyArray<{ weight?: unknown; progress?: unknown }>,
): number | null {
  let weightSum = 0;
  let scoreSum = 0;
  for (const goal of goals) {
    const weight = numeric(goal.weight);
    const progress = numeric(goal.progress);
    if (weight === null || weight <= 0 || progress === null) continue;
    const clamped = Math.min(MAX_SCORE, Math.max(MIN_SCORE, progress));
    weightSum += weight;
    scoreSum += weight * clamped;
  }
  if (!Number.isFinite(weightSum) || weightSum <= 0) return null;
  const result = round2(scoreSum / weightSum);
  return Number.isFinite(result) ? result : null;
}

/**
 * 总分 = 自评 × 20% + 主管 × 80%。
 *
 * 只有一方有分时取该方（不做 0 分补齐）：自评缺失（如主管直接评定）时若按
 * 加权把总分压到 80% 是不合理的；两方都没有返回 null，由调用方决定回退口径。
 */
export function computeFinalScore(input: {
  selfScore?: unknown;
  managerScore?: unknown;
  selfWeight?: number;
  managerWeight?: number;
}): number | null {
  const self = isValidScore(input.selfScore) ? numeric(input.selfScore) : null;
  const manager = isValidScore(input.managerScore) ? numeric(input.managerScore) : null;
  if (self === null && manager === null) return null;
  if (self !== null && manager !== null) {
    const selfWeight = Number.isFinite(input.selfWeight) ? (input.selfWeight as number) : SELF_REVIEW_WEIGHT;
    const managerWeight = Number.isFinite(input.managerWeight)
      ? (input.managerWeight as number)
      : MANAGER_REVIEW_WEIGHT;
    return round2(self * selfWeight + manager * managerWeight);
  }
  return round2((self ?? manager) as number);
}

// ===== 评分模式（自动 / 手动 / 混合）=====
// 背景：过去「总分口径」写死在 service 里（人工分优先、无分回退目标进度），
// 让所有周期被迫用同一口径。钉钉/飞书允许每个考核周期自选评分来源：
// 有的周期希望纯看目标达成（auto），有的希望主管全权定性（manual），
// 默认 hybrid 保留历史行为。口径集中在此纯函数，service 只负责读库取数与落库。

/** 评分来源模式：hybrid=人工优先回退目标 / manual=只认人工分 / auto=只认目标完成度 */
export const SCORE_MODES = ['hybrid', 'manual', 'auto'] as const;
export type ScoreMode = (typeof SCORE_MODES)[number];
/** 历史周期没有该字段时统一按 hybrid，保证行为不变 */
export const DEFAULT_SCORE_MODE: ScoreMode = 'hybrid';

export function isValidScoreMode(value: unknown): value is ScoreMode {
  return typeof value === 'string' && (SCORE_MODES as readonly string[]).includes(value);
}

export interface ResolveScoreInput {
  /** 评分模式，非法或缺失按 hybrid（兼容历史周期） */
  mode?: unknown;
  selfScore?: unknown;
  managerScore?: unknown;
  /** 目标加权完成度，由 service 层用 weightedGoalScore 算好后传入（纯函数不碰库） */
  goalScore?: number | null;
}

/**
 * 按评分模式推导最终总分（null 表示「不自动填分」，由调用方决定如何处理）：
 * - manual：只认人工评分。两方都无分 → null（绝不回退目标进度，避免「没打分却自动出分」）
 * - auto：只认目标加权完成度，忽略人工填的分（即使主管填了分也不采纳）
 * - hybrid（默认）：人工分优先，两方都无分才回退目标完成度 —— 历史口径
 */
export function resolveScore(input: ResolveScoreInput): number | null {
  const mode = isValidScoreMode(input.mode) ? input.mode : DEFAULT_SCORE_MODE;
  const manual = computeFinalScore({
    selfScore: input.selfScore,
    managerScore: input.managerScore,
  });
  // 目标完成度同样做有限性防护：NaN / Infinity 按缺失处理，不能透传给上层
  const goal = Number.isFinite(input.goalScore) ? (input.goalScore as number) : null;
  if (mode === 'manual') return manual;
  if (mode === 'auto') return goal;
  // hybrid：人工优先，无人工分回退目标
  return manual ?? goal;
}

/** 分数 → 等级（null / 非法分数返回 null） */
export function mapRating(score: unknown): Rating | null {
  const n = numeric(score);
  if (n === null) return null;
  if (n >= RATING_MIN_SCORE.S) return 'S';
  if (n >= RATING_MIN_SCORE.A) return 'A';
  if (n >= RATING_MIN_SCORE.B) return 'B';
  if (n >= RATING_MIN_SCORE.C) return 'C';
  return 'D';
}

/** 是否为合法的评估状态值 */
export function isReviewStatus(value: unknown): value is ReviewStatus {
  return typeof value === 'string' && (REVIEW_STATUSES as readonly string[]).includes(value);
}

/** 状态流转是否被允许（相同状态视为幂等更新，允许） */
export function canTransitionReview(from: unknown, to: unknown): boolean {
  if (!isReviewStatus(to)) return false;
  if (!isReviewStatus(from)) return false;
  if (from === to) return true;
  return REVIEW_STATUS_FLOW[from].includes(to);
}

/**
 * 根据「已填写的评分」推导应处于的状态（未显式改状态时由服务层自动推进）。
 *
 * - 填了主管评分 → manager_reviewed
 * - 只填了自评分 → self_reviewed
 * - 已定级 / 非法状态 → null（不自动变更，定级后由人工显式操作）
 */
export function nextReviewStatus(
  current: unknown,
  scores: { selfScore?: unknown; managerScore?: unknown },
): ReviewStatus | null {
  if (!isReviewStatus(current) || current === 'finalized') return null;
  if (isValidScore(scores.managerScore)) return 'manager_reviewed';
  if (current === 'pending' && isValidScore(scores.selfScore)) return 'self_reviewed';
  return null;
}

/** 等级比例配置（百分比，未出现的等级按 0） */
export type RatingRatios = Partial<Record<Rating, number>>;

export interface DistributionCheck {
  /** 参与统计的已定级人数 */
  total: number;
  /** 实际各等级人数 */
  actual: Record<Rating, number>;
  /** 按比例算出的目标人数 */
  target: Record<Rating, number>;
  /** 超出容差的偏差说明（中文，可直接展示） */
  violations: string[];
  ok: boolean;
}

/**
 * 绩效等级强制分布校验（钉钉「等级比例」/ 校准会口径）。
 *
 * 为什么只做「校验 + 报告」而不做「强制改写等级」：
 * 强制分布的本质争议是「末位」是否必须存在。让算法直接踩人改等级，
 * 一旦比例配错或人数太少，就会把稳定输出的员工批量打成 D。
 * 因此这里只算偏差、给报告，由校准会决定是否调整。
 *
 * 容差 `tolerance` 默认 1 人：小数人数四舍五入必然产生 ±1 的天然偏差，
 * 不容错会让人数少的部门永远「不合格」。
 */
export function checkRatingDistribution(
  ratings: ReadonlyArray<string | null | undefined>,
  ratios: RatingRatios,
  tolerance = 1,
): DistributionCheck {
  const actual: Record<Rating, number> = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  let total = 0;
  for (const rating of ratings) {
    if (typeof rating === 'string' && (RATINGS as readonly string[]).includes(rating)) {
      actual[rating as Rating] += 1;
      total += 1;
    }
  }

  const target: Record<Rating, number> = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  const violations: string[] = [];

  // 比例统一做有限性过滤：Infinity / NaN / 负数都按 0（忽略），避免目标人数算成 NaN
  const ratioOf = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  // 比例合计必须为正，否则无法分配目标人数（配置缺失按「未启用」处理，不算违规）
  const ratioSum = RATINGS.reduce((sum, r) => sum + ratioOf(ratios[r]), 0);
  if (ratioSum <= 0) {
    return { total, actual, target, violations, ok: true };
  }

  for (const rating of RATINGS) {
    const ratio = ratioOf(ratios[rating]);
    // 按比例折算目标人数；比例总和不是 100 时按实际总和归一，避免配置成 120% 就全员超标
    target[rating] = Math.round((total * ratio) / ratioSum);
  }

  const toleranceNum = Number(tolerance);
  const allowed = Number.isFinite(toleranceNum) && toleranceNum > 0 ? Math.floor(toleranceNum) : 0;
  for (const rating of RATINGS) {
    const diff = actual[rating] - target[rating];
    if (Math.abs(diff) > allowed) {
      violations.push(
        `${rating} 级实际 ${actual[rating]} 人，目标 ${target[rating]} 人（${diff > 0 ? '超出' : '不足'} ${Math.abs(diff)} 人）`,
      );
    }
  }

  return { total, actual, target, violations, ok: violations.length === 0 };
}

import {
  canTransitionReview,
  checkRatingDistribution,
  computeFinalScore,
  exceedsWeightTotal,
  isValidScore,
  isValidScoreMode,
  isValidWeight,
  mapRating,
  nextReviewStatus,
  resolveScore,
  sumWeights,
  weightedGoalScore,
} from './score';

describe('computeFinalScore（自评 20% + 主管 80%）', () => {
  it('两方都有分时按 20/80 加权并四舍五入到两位', () => {
    expect(computeFinalScore({ selfScore: 90, managerScore: 95 })).toBe(94);
    expect(computeFinalScore({ selfScore: 80, managerScore: 100 })).toBe(96);
  });

  it('小数结果保留两位（不产生 93.60000000000001）', () => {
    expect(computeFinalScore({ selfScore: 88, managerScore: 95 })).toBe(93.6);
    expect(computeFinalScore({ selfScore: 87.5, managerScore: 91.25 })).toBe(90.5);
  });

  it('只有主管分时直接取主管分（不按 80% 打折）', () => {
    expect(computeFinalScore({ selfScore: null, managerScore: 92 })).toBe(92);
    expect(computeFinalScore({ managerScore: 92 })).toBe(92);
  });

  it('只有自评分时直接取自评分', () => {
    expect(computeFinalScore({ selfScore: 76 })).toBe(76);
  });

  it('两方都没有（或越界）时返回 null，由调用方回退口径', () => {
    expect(computeFinalScore({})).toBeNull();
    expect(computeFinalScore({ selfScore: 120, managerScore: -1 })).toBeNull();
  });

  it('权重可覆盖（例如部门自定义 30/70）', () => {
    expect(computeFinalScore({ selfScore: 90, managerScore: 100, selfWeight: 0.3, managerWeight: 0.7 })).toBe(97);
  });
});

describe('mapRating（S≥95 / A≥85 / B≥75 / C≥60 / D）', () => {
  it('按分段映射等级，边界值归入更高一档', () => {
    expect(mapRating(95)).toBe('S');
    expect(mapRating(100)).toBe('S');
    expect(mapRating(85)).toBe('A');
    expect(mapRating(94.99)).toBe('A');
    expect(mapRating(75)).toBe('B');
    expect(mapRating(60)).toBe('C');
    expect(mapRating(59.99)).toBe('D');
    expect(mapRating(0)).toBe('D');
  });

  it('null / 非法分数返回 null（不默认成 D，避免把「未评分」判成最低档）', () => {
    expect(mapRating(null)).toBeNull();
    expect(mapRating(undefined)).toBeNull();
    expect(mapRating(Number.NaN)).toBeNull();
  });
});

describe('isValidScore / isValidWeight', () => {
  it('评分必须在 0~100 之间', () => {
    expect(isValidScore(0)).toBe(true);
    expect(isValidScore(100)).toBe(true);
    expect(isValidScore(100.01)).toBe(false);
    expect(isValidScore(-1)).toBe(false);
    expect(isValidScore(null)).toBe(false);
    // Prisma Decimal 走 toString
    expect(isValidScore({ toString: () => '88.5' })).toBe(true);
  });

  it('权重必须在 0~100 之间', () => {
    expect(isValidWeight(0)).toBe(true);
    expect(isValidWeight(100)).toBe(true);
    expect(isValidWeight(101)).toBe(false);
    expect(isValidWeight(-5)).toBe(false);
  });
});

describe('exceedsWeightTotal / sumWeights（目标权重合计 ≤ 100）', () => {
  it('合计正好 100 不算越界（含浮点连加误差）', () => {
    expect(exceedsWeightTotal(60, 40)).toBe(false);
    expect(exceedsWeightTotal(33.33, 66.67)).toBe(false);
    expect(exceedsWeightTotal(99.99, 0.01)).toBe(false);
  });

  it('合计超过 100 视为越界', () => {
    expect(exceedsWeightTotal(60, 41)).toBe(true);
    expect(exceedsWeightTotal(100, 0.01)).toBe(true);
  });

  it('Decimal 权重求和按数值相加（不拼字符串）', () => {
    expect(
      sumWeights([
        { weight: 30 },
        { weight: { toString: () => '45.5' } },
        { weight: null },
        { weight: 0 },
      ]),
    ).toBe(75.5);
  });
});

describe('weightedGoalScore（目标加权完成度）', () => {
  it('按权重归一计算，权重合计不足 100 也不会被拉低', () => {
    expect(
      weightedGoalScore([
        { weight: 40, progress: 100 },
        { weight: 40, progress: 50 },
      ]),
    ).toBe(75);
  });

  it('权重为 0 的目标不参与计算', () => {
    expect(
      weightedGoalScore([
        { weight: 0, progress: 100 },
        { weight: 50, progress: 80 },
      ]),
    ).toBe(80);
  });

  it('全部目标权重为 0 时返回 null（回退人工评分）', () => {
    expect(weightedGoalScore([{ weight: 0, progress: 100 }])).toBeNull();
    expect(weightedGoalScore([])).toBeNull();
  });

  it('完成度越界时按 0~100 截断', () => {
    expect(
      weightedGoalScore([
        { weight: 50, progress: 130 },
        { weight: 50, progress: -20 },
      ]),
    ).toBe(50);
  });
});

describe('canTransitionReview（评估状态流转）', () => {
  it('允许单向推进：pending → self_reviewed → manager_reviewed → finalized', () => {
    expect(canTransitionReview('pending', 'self_reviewed')).toBe(true);
    expect(canTransitionReview('self_reviewed', 'manager_reviewed')).toBe(true);
    expect(canTransitionReview('manager_reviewed', 'finalized')).toBe(true);
  });

  it('允许跳过自评直接主管评分（试用期转正等场景）', () => {
    expect(canTransitionReview('pending', 'manager_reviewed')).toBe(true);
  });

  it('已定级后不可再回退或改状态', () => {
    expect(canTransitionReview('finalized', 'manager_reviewed')).toBe(false);
    expect(canTransitionReview('finalized', 'pending')).toBe(false);
  });

  it('不能跳过主管评分直接定级', () => {
    expect(canTransitionReview('pending', 'finalized')).toBe(false);
    expect(canTransitionReview('self_reviewed', 'finalized')).toBe(false);
  });

  it('同状态视为幂等更新，允许', () => {
    expect(canTransitionReview('pending', 'pending')).toBe(true);
    expect(canTransitionReview('finalized', 'finalized')).toBe(true);
  });

  it('非法状态值一律拒绝', () => {
    expect(canTransitionReview('pending', 'done')).toBe(false);
    expect(canTransitionReview(undefined, 'pending')).toBe(false);
  });
});

describe('nextReviewStatus（按评分自动推进状态）', () => {
  it('只填自评分：pending → self_reviewed', () => {
    expect(nextReviewStatus('pending', { selfScore: 85 })).toBe('self_reviewed');
  });

  it('填了主管评分：直接推进到 manager_reviewed（可跳过自评）', () => {
    expect(nextReviewStatus('pending', { managerScore: 90 })).toBe('manager_reviewed');
    expect(nextReviewStatus('self_reviewed', { selfScore: 80, managerScore: 90 })).toBe(
      'manager_reviewed',
    );
  });

  it('已定级后不再自动变更', () => {
    expect(nextReviewStatus('finalized', { managerScore: 90 })).toBeNull();
  });

  it('没有任何有效评分时返回 null', () => {
    expect(nextReviewStatus('pending', {})).toBeNull();
    expect(nextReviewStatus('pending', { selfScore: 200 })).toBeNull();
  });
});

describe('等级强制分布 checkRatingDistribution', () => {
  it('比例未配置时视为未启用，不算违规', () => {
    const result = checkRatingDistribution(['S', 'A', 'B'], {});
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.total).toBe(3);
  });

  it('实际分布与目标一致时通过', () => {
    // 10 人，S 20% = 2、B 80% = 8
    const ratings = ['S', 'S', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B'];
    const result = checkRatingDistribution(ratings, { S: 20, B: 80 });
    expect(result.target.S).toBe(2);
    expect(result.target.B).toBe(8);
    expect(result.ok).toBe(true);
  });

  it('超出容差时给出中文偏差说明', () => {
    const result = checkRatingDistribution(['D', 'D', 'B'], { B: 100 }, 0);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain('D 级实际 2 人，目标 0 人（超出 2 人）');
  });

  it('容差内（小数四舍五入造成的 ±1）不报违规', () => {
    // 3 人按 50% 配 → 目标 2，实际 1，差 1 在默认容差 1 内
    expect(checkRatingDistribution(['A', 'B', 'B'], { A: 50, B: 50 }).ok).toBe(true);
  });

  it('比例合计不是 100 时按总和归一，不误判全员超标', () => {
    const result = checkRatingDistribution(['S', 'B'], { S: 50, B: 50 });
    expect(result.target.S).toBe(1);
    expect(result.target.B).toBe(1);
    expect(result.ok).toBe(true);
  });

  it('忽略未定级（null）与非法等级值', () => {
    const result = checkRatingDistribution(['A', null, undefined, 'X'], { A: 100 });
    expect(result.total).toBe(1);
    expect(result.actual.A).toBe(1);
  });

  it('空名单不产生违规', () => {
    expect(checkRatingDistribution([], { S: 10, B: 90 }).ok).toBe(true);
  });
});

describe('isValidScoreMode（评分模式取值校验）', () => {
  it('仅 hybrid / manual / auto 合法', () => {
    expect(isValidScoreMode('hybrid')).toBe(true);
    expect(isValidScoreMode('manual')).toBe(true);
    expect(isValidScoreMode('auto')).toBe(true);
    expect(isValidScoreMode('')).toBe(false);
    expect(isValidScoreMode('AUTO')).toBe(false);
    expect(isValidScoreMode(null)).toBe(false);
    expect(isValidScoreMode(1)).toBe(false);
  });
});

describe('resolveScore（自动/手动/混合三种评分模式）', () => {
  const scores = { selfScore: 80, managerScore: 90 }; // 人工加权 = 88
  const goal = 72; // 目标加权完成度

  it('hybrid（默认）：人工分优先，无人工分回退目标完成度', () => {
    expect(resolveScore({ ...scores, goalScore: goal })).toBe(88);
    expect(resolveScore({ mode: 'hybrid', goalScore: goal })).toBe(72);
    // 模式缺省按 hybrid 处理（历史数据无此字段）
    expect(resolveScore({ goalScore: goal })).toBe(72);
  });

  it('manual：只认人工分，无任何人工分返回 null（不自动填、不回退目标）', () => {
    expect(resolveScore({ mode: 'manual', ...scores, goalScore: goal })).toBe(88);
    expect(resolveScore({ mode: 'manual', goalScore: goal })).toBeNull();
    expect(resolveScore({ mode: 'manual', managerScore: 95, goalScore: goal })).toBe(95);
  });

  it('auto：只认目标完成度，人工分被忽略', () => {
    expect(resolveScore({ mode: 'auto', ...scores, goalScore: goal })).toBe(72);
    // 目标完成度算不出（null）时即使有人工分也为 null
    expect(resolveScore({ mode: 'auto', ...scores, goalScore: null })).toBeNull();
  });

  it('auto 模式下目标完成度为 0 分是有效值（不被当成缺失）', () => {
    expect(resolveScore({ mode: 'auto', goalScore: 0 })).toBe(0);
  });

  it('非法模式回落 hybrid，不抛错（容忍历史脏数据）', () => {
    expect(resolveScore({ mode: 'unknown' as any, goalScore: goal })).toBe(72);
    expect(resolveScore({ mode: 'unknown' as any, ...scores, goalScore: goal })).toBe(88);
  });

  it('auto / hybrid 下非有限目标完成度（NaN / Infinity）按缺失处理返回 null', () => {
    expect(resolveScore({ mode: 'auto', goalScore: Number.NaN })).toBeNull();
    expect(resolveScore({ mode: 'auto', goalScore: Number.POSITIVE_INFINITY })).toBeNull();
    expect(resolveScore({ mode: 'hybrid', goalScore: Number.NaN })).toBeNull();
    expect(resolveScore({ mode: 'hybrid', goalScore: Number.NEGATIVE_INFINITY })).toBeNull();
  });
});

describe('score 引擎补充边界 — 非数字/空白/非有限权重/分布比例', () => {
  it('空白字符串与布尔值不是合法分数/权重', () => {
    expect(isValidScore('')).toBe(false);
    expect(isValidScore('   ')).toBe(false);
    expect(isValidScore(true)).toBe(false);
    expect(isValidScore(false)).toBe(false);
    expect(isValidScore([])).toBe(false);
    expect(isValidScore({})).toBe(false);
    expect(isValidWeight('')).toBe(false);
    expect(isValidWeight(' ')).toBe(false);
    expect(isValidWeight(true)).toBe(false);
    expect(mapRating('')).toBeNull();
    expect(mapRating('   ')).toBeNull();
    expect(mapRating(true)).toBeNull();
  });

  it('字符串数字与 Decimal 对象仍可正常识别', () => {
    expect(isValidScore('88.5')).toBe(true);
    expect(isValidScore({ toString: () => '100' })).toBe(true);
    expect(mapRating('95')).toBe('S');
    expect(mapRating({ toString: () => '85' })).toBe('A');
  });

  it('exceedsWeightTotal 对非有限值保守返回 false；边界 100 不越界、100.0001 越界', () => {
    expect(exceedsWeightTotal(Number.NaN, 50)).toBe(false);
    expect(exceedsWeightTotal(50, Number.POSITIVE_INFINITY)).toBe(false);
    expect(exceedsWeightTotal(0, 100)).toBe(false);
    expect(exceedsWeightTotal(100, 0.0001)).toBe(true);
    expect(exceedsWeightTotal(0, 101)).toBe(true);
  });

  it('sumWeights 忽略负数 / NaN / Infinity；weightedGoalScore 跳过非有限进度并夹紧到 0~100', () => {
    expect(sumWeights([{ weight: -10 }, { weight: Number.NaN }, { weight: Number.POSITIVE_INFINITY }, { weight: 50 }])).toBe(50);
    expect(
      weightedGoalScore([
        { weight: 50, progress: Number.NaN },
        { weight: Number.POSITIVE_INFINITY, progress: 100 },
        { weight: 50, progress: 120 },
      ]),
    ).toBe(100);
    expect(weightedGoalScore([{ weight: 50, progress: -10 }])).toBe(0);
    expect(weightedGoalScore([])).toBeNull();
  });

  it('computeFinalScore 自定义权重为 NaN / Infinity 时回落默认 20/80，不产生 NaN', () => {
    expect(
      computeFinalScore({
        selfScore: 80,
        managerScore: 100,
        selfWeight: Number.NaN,
        managerWeight: Number.POSITIVE_INFINITY,
      }),
    ).toBe(96);
    expect(computeFinalScore({ selfScore: 90, managerScore: 95, selfWeight: -1, managerWeight: 2 })).toBe(100);
  });

  it('等级分布：比例全 0 / 负数视为未启用，不报违规', () => {
    const result = checkRatingDistribution(['S', 'A'], { S: 0, A: -10 });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.target).toEqual({ S: 0, A: 0, B: 0, C: 0, D: 0 });
  });

  it('等级分布：比例总和非 100 时按实际总和归一', () => {
    const result = checkRatingDistribution(['S', 'A', 'S', 'A'], { S: 20, A: 20 }, 0);
    expect(result.target).toEqual({ S: 2, A: 2, B: 0, C: 0, D: 0 });
    expect(result.ok).toBe(true);
  });

  it('等级分布：单人 / 空集 / 未知等级不抛错', () => {
    expect(checkRatingDistribution([], { S: 100 }, 0)).toMatchObject({ total: 0, ok: true });
    expect(checkRatingDistribution(['S'], { S: 100 }, 0)).toMatchObject({ total: 1, ok: true });
    expect(checkRatingDistribution([null, undefined, 'X' as any], { S: 100 }, 0)).toMatchObject({
      total: 0,
      ok: true,
    });
  });

  it('等级分布：Infinity 比例不产生 NaN 目标人数（按忽略处理）', () => {
    const result = checkRatingDistribution(['S', 'A'], { S: Number.POSITIVE_INFINITY, A: 100 }, 0);
    expect(result.target.S).toBe(0);
    expect(result.target.A).toBe(2);
    for (const rating of ['S', 'A', 'B', 'C', 'D'] as const) {
      expect(Number.isFinite(result.target[rating])).toBe(true);
    }
    expect(result.ok).toBe(false);
    expect(result.violations.length).toBe(2);
  });

  it('等级分布：容差 NaN / 负数 / Infinity 收敛为 0（严格校验）', () => {
    for (const tolerance of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      const result = checkRatingDistribution(['S', 'A'], { S: 100 }, tolerance);
      expect(result.violations.length).toBeGreaterThan(0);
      expect(result.ok).toBe(false);
    }
  });
});
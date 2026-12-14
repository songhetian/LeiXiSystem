import {
  ATTACHMENT_REQUIRED_AMOUNT,
  DUPLICATE_WINDOW_HOURS,
  duplicateWindowStart,
  findStandardViolations,
  matchStandard,
  requiresAttachment,
  sameAmount,
  type ExpenseStandardLike,
} from './reimbursement-rules';

const standard = (partial: Partial<ExpenseStandardLike>): ExpenseStandardLike => ({
  id: 1,
  name: '市内交通',
  category: '交通',
  amount: 100,
  status: 'enabled',
  ...partial,
});

describe('matchStandard（明细 ↔ 费用标准）', () => {
  it('明细名与标准名完全一致时命中', () => {
    const matched = matchStandard({ itemType: '市内交通', amount: 80 }, [standard({})]);
    expect(matched?.name).toBe('市内交通');
  });

  it('明细名包含类别时命中（市内交通 → 交通类标准）', () => {
    const matched = matchStandard({ itemType: '市内交通', amount: 80 }, [
      standard({ id: 2, name: '交通费', category: '交通' }),
    ]);
    expect(matched?.id).toBe(2);
  });

  it('停用标准不参与匹配', () => {
    const matched = matchStandard({ itemType: '市内交通', amount: 80 }, [
      standard({ status: 'disabled' }),
    ]);
    expect(matched).toBeNull();
  });

  it('明细为空或无关时返回 null（不误套第一条标准）', () => {
    expect(matchStandard({ itemType: '', amount: 80 }, [standard({})])).toBeNull();
    expect(matchStandard({ itemType: '培训费', amount: 80 }, [standard({})])).toBeNull();
  });

  it('精确匹配优先于模糊包含', () => {
    const standards = [
      standard({ id: 1, name: '交通', category: '交通' }),
      standard({ id: 2, name: '市内交通', category: '交通' }),
    ];
    expect(matchStandard({ itemType: '市内交通', amount: 80 }, standards)?.id).toBe(2);
  });
});

describe('findStandardViolations（超限校验）', () => {
  it('明细金额超限时返回违规项（按分比较）', () => {
    const violations = findStandardViolations([{ itemType: '市内交通', amount: 120 }], [
      standard({ amount: 100 }),
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toEqual({
      itemName: '市内交通',
      standardName: '市内交通',
      limit: 100,
      amount: 120,
    });
  });

  it('正好等于限额不违规；1 分超出即违规', () => {
    expect(findStandardViolations([{ itemType: '市内交通', amount: 100 }], [standard({})])).toEqual(
      [],
    );
    expect(findStandardViolations([{ itemType: '市内交通', amount: 100.01 }], [standard({})])).toHaveLength(1);
  });

  it('限额为 0 视为未设限额，不拦截', () => {
    expect(findStandardViolations([{ itemType: '市内交通', amount: 500 }], [standard({ amount: 0 })])).toEqual(
      [],
    );
  });

  it('Decimal 字符串限额同样按数值比较', () => {
    const violations = findStandardViolations([{ itemType: '市内交通', amount: 90 }], [
      standard({ amount: { toString: () => '88.50' } }),
    ]);
    expect(violations[0].limit).toBe(88.5);
  });

  it('无匹配标准的明细不参与校验', () => {
    expect(findStandardViolations([{ itemType: '培训费', amount: 9999 }], [standard({})])).toEqual([]);
  });
});

describe('requiresAttachment（大额必须上传凭证）', () => {
  it(`金额达到 ${ATTACHMENT_REQUIRED_AMOUNT} 元且无附件时必须上传`, () => {
    expect(requiresAttachment(ATTACHMENT_REQUIRED_AMOUNT, 0)).toBe(true);
    expect(requiresAttachment(2500, 0)).toBe(true);
  });

  it('已上传附件（单据附件或明细凭证）时放行', () => {
    expect(requiresAttachment(2500, 1)).toBe(false);
  });

  it('未达阈值时即便没有附件也放行', () => {
    expect(requiresAttachment(999.99, 0)).toBe(false);
  });
});

describe('duplicateWindowStart / sameAmount（重复提交）', () => {
  it(`窗口为 ${DUPLICATE_WINDOW_HOURS} 小时`, () => {
    const now = new Date('2026-09-01T12:00:00.000Z');
    expect(duplicateWindowStart(now).toISOString()).toBe('2026-08-31T12:00:00.000Z');
  });

  it('金额按分比较：100 与 100.001 视为相同', () => {
    expect(sameAmount(100, 100.001)).toBe(true);
    expect(sameAmount(100, 100.01)).toBe(false);
    expect(sameAmount({ toString: () => '100.00' }, 100)).toBe(true);
  });
});

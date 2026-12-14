import { AUTO_EXCEPTION_PREFIX, exceptionKey, matchExceptions, type ExceptionRuleLike } from './exception-match';

function rule(overrides: Partial<ExceptionRuleLike>): ExceptionRuleLike {
  return {
    id: 1,
    name: '迟到超过10分钟',
    type: 'late',
    departmentId: null,
    threshold: 10,
    thresholdMax: null,
    autoResolve: false,
    autoResolveType: null,
    deductMinutes: 30,
    status: 'enabled',
    sortOrder: 0,
    ...overrides,
  };
}

function fact(overrides: Record<string, unknown> = {}) {
  return {
    employeeId: 1,
    departmentId: 10,
    workDate: '2026-08-10',
    status: 'late',
    lateMinutes: 25,
    earlyMinutes: 0,
    punchCount: 2,
    ...overrides,
  };
}

describe('matchExceptions', () => {
  it('迟到分钟落在阈值区间 → 生成迟到异常，带自动标记与扣款分钟', () => {
    const [hit] = matchExceptions(fact(), [rule({})]);
    expect(hit.type).toBe('late');
    expect(hit.deductMinutes).toBe(30);
    expect(hit.status).toBe('pending');
    expect(hit.description.startsWith(AUTO_EXCEPTION_PREFIX)).toBe(true);
    expect(hit.description).toContain('25 分钟');
  });

  it('未达阈值下限 → 不生成', () => {
    expect(matchExceptions(fact({ lateMinutes: 5 }), [rule({ threshold: 10 })])).toHaveLength(0);
  });

  it('超过阈值上限 → 交给更高一档规则，本规则不命中', () => {
    const rules = [
      rule({ id: 1, threshold: 1, thresholdMax: 10, deductMinutes: 10 }),
      rule({ id: 2, threshold: 11, thresholdMax: 60, deductMinutes: 60, name: '迟到11-60分钟' }),
    ];
    const hits = matchExceptions(fact({ lateMinutes: 25 }), rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].deductMinutes).toBe(60);
  });

  it('同一类型多条规则重叠时只取 sortOrder 最小的一条（防重复扣款）', () => {
    const rules = [
      rule({ id: 1, name: '宽松', threshold: 1, deductMinutes: 10, sortOrder: 5 }),
      rule({ id: 2, name: '优先', threshold: 1, deductMinutes: 99, sortOrder: 1 }),
    ];
    const hits = matchExceptions(fact(), rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].deductMinutes).toBe(99);
  });

  it('停用规则不命中', () => {
    expect(matchExceptions(fact(), [rule({ status: 'disabled' })])).toHaveLength(0);
  });

  it('部门规则只对同部门员工生效', () => {
    const scoped = [rule({ departmentId: 99 })];
    expect(matchExceptions(fact({ departmentId: 10 }), scoped)).toHaveLength(0);
    expect(matchExceptions(fact({ departmentId: 99 }), scoped)).toHaveLength(1);
  });

  it('autoResolve 规则生成即视为已处理，并写入解决方式', () => {
    const [hit] = matchExceptions(fact(), [rule({ autoResolve: true, autoResolveType: 'excuse' })]);
    expect(hit.status).toBe('resolved');
    expect(hit.resolveType).toBe('excuse');
  });

  it('缺勤与缺卡按状态/打卡次数命中', () => {
    const rules = [
      rule({ type: 'absent', threshold: 0, name: '缺勤' }),
      rule({ id: 2, type: 'missing_punch', threshold: 0, name: '缺卡' }),
    ];
    const absent = matchExceptions(fact({ status: 'absent', lateMinutes: 0, punchCount: 0 }), rules);
    expect(absent.map((h) => h.type)).toEqual(['absent']);

    const missing = matchExceptions(fact({ status: 'early', lateMinutes: 0, punchCount: 1 }), rules);
    expect(missing.map((h) => h.type)).toEqual(['missing_punch']);
  });

  it('未知类型规则被忽略（不让脏配置写进异常表）', () => {
    expect(matchExceptions(fact(), [rule({ type: 'unknown_type' })])).toHaveLength(0);
  });

  it('exceptionKey 由员工 + 业务日 + 类型构成，保证重算幂等', () => {
    expect(exceptionKey(3, '2026-08-10', 'late')).toBe('3:2026-08-10:late');
  });

  it('缺卡可按方向命中：上班缺卡 / 下班缺卡', () => {
    const rules = [
      rule({ id: 1, type: 'missing_in', threshold: 0, name: '上班缺卡' }),
      rule({ id: 2, type: 'missing_out', threshold: 0, name: '下班缺卡' }),
    ];
    expect(
      matchExceptions(fact({ status: 'abnormal', lateMinutes: 0, punchCount: 1, missingIn: true }), rules).map(
        (h) => h.type,
      ),
    ).toEqual(['missing_in']);
    expect(
      matchExceptions(
        fact({ status: 'abnormal', lateMinutes: 0, punchCount: 1, missingOut: true }),
        rules,
      ).map((h) => h.type),
    ).toEqual(['missing_out']);
  });

  it('缺卡方向优先于通用缺卡，同一件事不重复落库', () => {
    const rules = [
      rule({ id: 1, type: 'missing_punch', threshold: 0, name: '缺卡' }),
      rule({ id: 2, type: 'missing_in', threshold: 0, name: '上班缺卡' }),
    ];
    const hits = matchExceptions(fact({ status: 'abnormal', lateMinutes: 0, punchCount: 1, missingIn: true }), rules);
    expect(hits.map((h) => h.type)).toEqual(['missing_in']);
  });

  it('迟到分级互斥：一次旷工迟到只按最高档规则扣一次款', () => {
    const rules = [
      rule({ id: 1, type: 'late', threshold: 1, name: '迟到', deductMinutes: 10 }),
      rule({ id: 2, type: 'serious_late', threshold: 30, name: '严重迟到', deductMinutes: 50 }),
      rule({ id: 3, type: 'absent_late', threshold: 60, name: '旷工迟到', deductMinutes: 200 }),
    ];
    const hits = matchExceptions(fact({ lateMinutes: 90, lateLevel: 'absent_late' }), rules);
    expect(hits.map((h) => h.type)).toEqual(['absent_late']);
    expect(hits[0].deductMinutes).toBe(200);
    expect(hits[0].description).toContain('旷工迟到');
  });

  it('严重迟到但未达旷工阈值 → 命中严重迟到规则', () => {
    const rules = [
      rule({ id: 1, type: 'late', threshold: 1, name: '迟到' }),
      rule({ id: 2, type: 'serious_late', threshold: 30, name: '严重迟到' }),
      rule({ id: 3, type: 'absent_late', threshold: 60, name: '旷工迟到' }),
    ];
    const hits = matchExceptions(fact({ lateMinutes: 35, lateLevel: 'serious' }), rules);
    expect(hits.map((h) => h.type)).toEqual(['serious_late']);
  });

  it('只配了普通迟到规则时，严重迟到仍按普通迟到命中（不漏扣）', () => {
    const hits = matchExceptions(fact({ lateMinutes: 90, lateLevel: 'absent_late' }), [
      rule({ type: 'late', threshold: 1, deductMinutes: 10 }),
    ]);
    expect(hits.map((h) => h.type)).toEqual(['late']);
  });
});

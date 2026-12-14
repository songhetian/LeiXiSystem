import { buildShiftLabels, shortShiftName, MAX_SHIFT_LABEL } from '../shift-label';

/**
 * 线上真实班次（2026-12 种子库，10 条）：8 个共享「演示-」前缀。
 * 旧实现 slice(0,2) 会把这 8 个全部渲染成「演示」。
 */
const REAL_SHIFTS = [
  { id: 14, name: '早班' },
  { id: 15, name: '行政班' },
  { id: 16, name: '演示-标准班' },
  { id: 17, name: '演示-夜班' },
  { id: 18, name: '演示-休息' },
  { id: 19, name: '演示-早班' },
  { id: 20, name: '演示-中班' },
  { id: 21, name: '演示-晚班' },
  { id: 22, name: '演示-夜班B' },
  { id: 23, name: '演示-弹性班' },
];

describe('buildShiftLabels — 日历格里的班次短名', () => {
  it('共享前缀被剥掉，10 个班次得到 10 个互不相同的短名', () => {
    const labels = buildShiftLabels(REAL_SHIFTS);
    const values = Array.from(labels.values());

    expect(values).toHaveLength(REAL_SHIFTS.length);
    expect(new Set(values).size).toBe(REAL_SHIFTS.length);
    // 旧实现的产物「演示」不能再出现
    expect(values).not.toContain('演示');
  });

  it('语义直取最后一段（演示-夜班 → 夜班）', () => {
    const labels = buildShiftLabels(REAL_SHIFTS);
    expect(labels.get(17)).toBe('夜班');
    expect(labels.get(16)).toBe('标准班');
    expect(labels.get(18)).toBe('休息');
    expect(labels.get(20)).toBe('中班');
    expect(labels.get(22)).toBe('夜班B');
  });

  it('独立「早班」与「演示-早班」撞名时，带前缀的那个补首字区分', () => {
    const labels = buildShiftLabels(REAL_SHIFTS);
    expect(labels.get(14)).toBe('早班');
    expect(labels.get(19)).toBe('演早班');
    expect(labels.get(14)).not.toBe(labels.get(19));
  });

  it('无前缀的班次按原名显示（不超过 4 字）', () => {
    const labels = buildShiftLabels(REAL_SHIFTS);
    expect(labels.get(15)).toBe('行政班');
  });

  it('任何短名都不超过日历格宽（4 字）', () => {
    for (const label of buildShiftLabels(REAL_SHIFTS).values()) {
      expect(label.length).toBeLessThanOrEqual(MAX_SHIFT_LABEL);
    }
  });

  it('连原名都重名时退化为「名#id」，仍然可区分', () => {
    const labels = buildShiftLabels([
      { id: 1, name: 'A班' },
      { id: 2, name: 'A班' },
    ]);
    expect(labels.get(1)).not.toBe(labels.get(2));
    expect(labels.get(1)?.startsWith('A班')).toBe(true);
  });

  it('空名给占位符，避免格子里一片空白（看着像没渲染）', () => {
    const labels = buildShiftLabels([{ id: 9, name: '  ' }]);
    expect(labels.get(9)).toBe('-');
  });

  it('单个班次也要走完整流程（不依赖"同批有冲突"才生效）', () => {
    const labels = buildShiftLabels([{ id: 5, name: '演示-晚班' }]);
    expect(labels.get(5)).toBe('晚班');
  });
});

describe('shortShiftName — 无同批上下文时的兜底', () => {
  it('取最后一段', () => {
    expect(shortShiftName('演示-标准班')).toBe('标准班');
    expect(shortShiftName('早班')).toBe('早班');
  });

  it('空值与空白回落占位符', () => {
    expect(shortShiftName('')).toBe('-');
    expect(shortShiftName('   ')).toBe('-');
  });

  it('超长名截断到 4 字，不撑破格子', () => {
    expect(shortShiftName('这是一个非常长的班次名字').length).toBe(MAX_SHIFT_LABEL);
  });
});

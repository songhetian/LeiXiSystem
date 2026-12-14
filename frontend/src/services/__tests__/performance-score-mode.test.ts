import { SCORE_MODE_OPTIONS, type ScoreMode } from '@/services/performance';

/**
 * 评分模式下拉取值必须与后端 cycleSchema.scoreMode（z.enum）一致，
 * 否则前端选了后端 400。此处锁定三值与顺序。
 */
describe('绩效评分模式选项', () => {
  it('恰好提供 hybrid / manual / auto 三种，且 hybrid 为默认首选', () => {
    const values = SCORE_MODE_OPTIONS.map((o) => o.value);
    expect(values).toEqual(['hybrid', 'manual', 'auto']);
  });

  it('每项都有中文标签与说明（表单可直接展示）', () => {
    for (const opt of SCORE_MODE_OPTIONS) {
      expect(opt.label.length).toBeGreaterThan(0);
      expect(opt.description.length).toBeGreaterThan(0);
      const mode: ScoreMode = opt.value;
      expect(['hybrid', 'manual', 'auto']).toContain(mode);
    }
  });
});

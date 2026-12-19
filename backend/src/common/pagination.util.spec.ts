import { parsePagination } from './pagination.util';

describe('parsePagination', () => {
  it('默认 page=1, pageSize=20', () => {
    const result = parsePagination({});
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
  });

  it('正常解析合法参数', () => {
    const result = parsePagination({ page: '3', pageSize: '50' });
    expect(result.page).toBe(3);
    expect(result.pageSize).toBe(50);
  });

  it('pageSize 超过上限时限制为 100', () => {
    const result = parsePagination({ page: '1', pageSize: '9999' });
    expect(result.pageSize).toBe(100);
  });

  it('pageSize 为 0 或负数时使用默认值', () => {
    expect(parsePagination({ pageSize: '0' }).pageSize).toBe(20);
    expect(parsePagination({ pageSize: '-5' }).pageSize).toBe(20);
  });

  it('page 小于 1 时重置为 1', () => {
    expect(parsePagination({ page: '0' }).page).toBe(1);
    expect(parsePagination({ page: '-1' }).page).toBe(1);
  });

  it('非数字参数使用默认值', () => {
    const result = parsePagination({ page: 'abc', pageSize: 'xyz' });
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
  });

  it('支持自定义上限', () => {
    const result = parsePagination({ pageSize: '500' }, { maxPageSize: 200 });
    expect(result.pageSize).toBe(200);
  });

  it('支持自定义默认值', () => {
    const result = parsePagination({}, { defaultPageSize: 50 });
    expect(result.pageSize).toBe(50);
  });

  it('参数为 number 类型也支持', () => {
    const result = parsePagination({ page: 5, pageSize: 30 });
    expect(result.page).toBe(5);
    expect(result.pageSize).toBe(30);
  });

  it('参数为 undefined 时使用默认值', () => {
    const result = parsePagination({ page: undefined, pageSize: undefined });
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
  });

  it('Infinity / NaN 极端值收敛为默认值，不把 Infinity 传给数据库', () => {
    expect(parsePagination({ page: Number.POSITIVE_INFINITY, pageSize: Number.POSITIVE_INFINITY })).toEqual({
      page: 1,
      pageSize: 20,
    });
    expect(parsePagination({ page: Number.NaN, pageSize: Number.NaN })).toEqual({ page: 1, pageSize: 20 });
    expect(parsePagination({ page: Number.NEGATIVE_INFINITY, pageSize: Number.NEGATIVE_INFINITY })).toEqual({
      page: 1,
      pageSize: 20,
    });
    expect(parsePagination({ page: 'Infinity', pageSize: 'Infinity' })).toEqual({ page: 1, pageSize: 20 });
  });

  it('number 类型小数向下取整，字符串小数按 parseInt 截断', () => {
    expect(parsePagination({ page: 2.9, pageSize: 10.7 })).toEqual({ page: 2, pageSize: 10 });
    expect(parsePagination({ page: 1.9, pageSize: 2.5 })).toEqual({ page: 1, pageSize: 2 });
    expect(parsePagination({ page: '3.9', pageSize: '50.9' })).toEqual({ page: 3, pageSize: 50 });
  });

  it('小数超上限同样夹紧到 maxPageSize；0 / 负数回退默认', () => {
    expect(parsePagination({ page: '1', pageSize: 100.9 })).toEqual({ page: 1, pageSize: 100 });
    expect(parsePagination({ page: '1', pageSize: 101.1 })).toEqual({ page: 1, pageSize: 100 });
    expect(parsePagination({ page: 0, pageSize: 0 })).toEqual({ page: 1, pageSize: 20 });
    expect(parsePagination({ page: -5, pageSize: -10 })).toEqual({ page: 1, pageSize: 20 });
  });

  it('自定义上限与默认值同样对非有限值生效', () => {
    expect(
      parsePagination(
        { page: Number.POSITIVE_INFINITY, pageSize: Number.POSITIVE_INFINITY },
        { maxPageSize: 50, defaultPageSize: 10 },
      ),
    ).toEqual({ page: 1, pageSize: 10 });
  });
});

import '@testing-library/jest-dom';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useUrlFilters } from '@/hooks/use-url-filters';

function Demo({ numberKeys }: { numberKeys?: string[] }) {
  const [filters, setFilters] = useUrlFilters<Record<string, any>>(
    { departmentId: '', keyword: '' },
    { numberKeys },
  );
  return (
    <div>
      <span data-testid="keyword">{String(filters.keyword ?? '')}</span>
      <span data-testid="department">{String(filters.departmentId ?? '')}</span>
      <button type="button" onClick={() => setFilters({ keyword: '张三', departmentId: 2 })}>
        查询
      </button>
      <button type="button" onClick={() => setFilters({})}>
        重置
      </button>
    </div>
  );
}

describe('useUrlFilters', () => {
  it('首次挂载从 URL 读取筛选值（刷新/分享不丢条件）', () => {
    window.history.replaceState({}, '', '/employees?keyword=%E5%BC%A0%E4%B8%89&departmentId=2&tab=todo');
    render(<Demo numberKeys={['departmentId']} />);
    expect(screen.getByTestId('keyword')).toHaveTextContent('张三');
    // numberKeys 指定字段按数字还原
    expect(screen.getByTestId('department')).toHaveTextContent('2');
  });

  it('筛选变化回写 URL，重置后移除参数，且保留无关参数', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/employees?tab=todo');
    render(<Demo />);

    await user.click(screen.getByText('查询'));
    await waitFor(() => {
      const sp = new URLSearchParams(window.location.search);
      expect(sp.get('keyword')).toBe('张三');
      expect(sp.get('departmentId')).toBe('2');
    });
    // 合并页的 tab 参数不被筛选覆盖
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('todo');

    await user.click(screen.getByText('重置'));
    await waitFor(() => {
      const sp = new URLSearchParams(window.location.search);
      expect(sp.has('keyword')).toBe(false);
      expect(sp.has('departmentId')).toBe(false);
    });
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('todo');
  });
});

describe('useUrlFilters — 非法参数 / 特殊字符 / 超长值', () => {
  function TypedDemo() {
    const [filters, setFilters] = useUrlFilters<{
      page: number;
      onlyMine: boolean;
      keyword: string;
    }>({ page: 1, onlyMine: false, keyword: '' });
    return (
      <div>
        <span data-testid="page">{String(filters.page)}</span>
        <span data-testid="onlyMine">{String(filters.onlyMine)}</span>
        <span data-testid="keyword">{String(filters.keyword)}</span>
        <button
          type="button"
          onClick={() =>
            setFilters({ page: 3, onlyMine: true, keyword: 'a&b=c#d%20 <script> 中文' })
          }
        >
          设置
        </button>
      </div>
    );
  }

  beforeEach(() => {
    window.history.replaceState({}, '', '/list');
  });

  it('非法数字参数回落默认值，不产生 NaN', () => {
    window.history.replaceState({}, '', '/list?page=abc');
    render(<TypedDemo />);
    expect(screen.getByTestId('page')).toHaveTextContent('1');

    cleanup();
    window.history.replaceState({}, '', '/list?page=1e999');
    render(<TypedDemo />);
    expect(screen.getByTestId('page')).toHaveTextContent('1');

    cleanup();
    window.history.replaceState({}, '', '/list?page=0');
    render(<TypedDemo />);
    expect(screen.getByTestId('page')).toHaveTextContent('0');
  });

  it('布尔参数仅 true/1 为真，其余按 false', () => {
    window.history.replaceState({}, '', '/list?onlyMine=1');
    const first = render(<TypedDemo />);
    expect(screen.getByTestId('onlyMine')).toHaveTextContent('true');
    first.unmount();

    window.history.replaceState({}, '', '/list?onlyMine=yes');
    render(<TypedDemo />);
    expect(screen.getByTestId('onlyMine')).toHaveTextContent('false');
  });

  it('重复 query 参数取最后一个值，空值参数被忽略', () => {
    window.history.replaceState({}, '', '/list?keyword=first&keyword=second&page=');
    render(<TypedDemo />);
    expect(screen.getByTestId('keyword')).toHaveTextContent('second');
    expect(screen.getByTestId('page')).toHaveTextContent('1');
  });

  it('特殊字符与超长文本可安全回写 URL 并正确编码还原', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/list');
    render(<TypedDemo />);

    await user.click(screen.getByText('设置'));
    await waitFor(() => {
      const sp = new URLSearchParams(window.location.search);
      expect(sp.get('keyword')).toBe('a&b=c#d%20 <script> 中文');
      expect(sp.get('page')).toBe('3');
      expect(sp.get('onlyMine')).toBe('true');
    });
    // 原始 href 中的 & = # 必须被编码，不能破坏 query 结构
    expect(window.location.search).not.toContain('<script>');
    expect(window.location.search.split('&').length).toBe(3);
  });

  it('超长关键词（2000 字符）往返不截断', async () => {
    const longText = '长'.repeat(2000);
    window.history.replaceState({}, '', `/list?keyword=${encodeURIComponent(longText)}`);
    render(<TypedDemo />);
    expect(screen.getByTestId('keyword').textContent).toHaveLength(2000);
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('keyword')).toBe(longText);
    });
  });
});

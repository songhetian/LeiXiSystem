import '@testing-library/jest-dom';
import { useState } from 'react';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { useCachedData, clearDataCache, invalidateDataCache } from '@/hooks/use-cached-data';
import { KeepAliveActiveContext } from '@/components/keep-alive-context';

// ========== 探针组件（把 Hook 输出暴露到 DOM，便于断言） ==========
function Probe({ cacheKey, fetcher, label, ...options }: any) {
  const { data, loading, isValidating, error, revalidate } = useCachedData(cacheKey, fetcher, options);
  return (
    <div>
      <span data-testid={`${label}-data`}>{data ? JSON.stringify(data) : 'null'}</span>
      <span data-testid={`${label}-loading`}>{String(loading)}</span>
      <span data-testid={`${label}-validating`}>{String(isValidating)}</span>
      <span data-testid={`${label}-error`}>{error || ''}</span>
      <button data-testid={`${label}-rv`} onClick={() => revalidate()}>revalidate</button>
    </div>
  );
}

const fetcher = jest.fn();

describe('useCachedData（SWR 语义：共享缓存 / 去重 / 失效）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetcher.mockReset();
    clearDataCache();
  });

  it('挂载后发起一次请求并暴露 data', async () => {
    fetcher.mockResolvedValue({ list: [1, 2, 3] });
    render(<Probe cacheKey="k1" fetcher={fetcher} label="a" />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('{"list":[1,2,3]}');
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('同 key 多实例共享缓存：只发一次请求', async () => {
    fetcher.mockResolvedValue('shared');
    render(
      <>
        <Probe cacheKey="same" fetcher={fetcher} label="a" />
        <Probe cacheKey="same" fetcher={fetcher} label="b" />
      </>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"shared"');
      expect(screen.getByTestId('b-data')).toHaveTextContent('"shared"');
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('staleTime 内重新挂载不再请求（命中缓存）', async () => {
    fetcher.mockResolvedValue('fresh-data');
    const { unmount } = render(<Probe cacheKey="k2" fetcher={fetcher} label="a" staleTime={5000} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"fresh-data"');
    });
    expect(fetcher).toHaveBeenCalledTimes(1);

    unmount();
    fetcher.mockClear(); // 新挂载后不应再有请求
    render(<Probe cacheKey="k2" fetcher={fetcher} label="b" staleTime={5000} />);
    await waitFor(() => {
      expect(screen.getByTestId('b-data')).toHaveTextContent('"fresh-data"');
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('超过 staleTime 后重新挂载会重新请求', async () => {
    fetcher.mockResolvedValue('old');
    const { unmount } = render(<Probe cacheKey="k3" fetcher={fetcher} label="a" staleTime={0} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"old"');
    });
    unmount();

    fetcher.mockResolvedValue('new');
    render(<Probe cacheKey="k3" fetcher={fetcher} label="b" staleTime={0} />);
    await waitFor(() => {
      expect(screen.getByTestId('b-data')).toHaveTextContent('"new"');
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('revalidate() 强制重新请求并更新数据', async () => {
    fetcher.mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
    render(<Probe cacheKey="k4" fetcher={fetcher} label="a" staleTime={5000} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v1"');
    });

    fireEvent.click(screen.getByTestId('a-rv'));
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v2"');
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('请求失败时保留已有数据并暴露 error', async () => {
    fetcher.mockResolvedValueOnce('ok-data');
    render(<Probe cacheKey="k5" fetcher={fetcher} label="a" staleTime={5000} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"ok-data"');
    });

    // 手动强制重新请求并让其失败
    fetcher.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(screen.getByTestId('a-rv'));
    await waitFor(() => {
      expect(screen.getByTestId('a-error')).toHaveTextContent('boom');
    });
    // 已有数据仍然保留
    expect(screen.getByTestId('a-data')).toHaveTextContent('"ok-data"');
  });

  it('异步更新均在 act 内完成，避免脏状态泄漏', async () => {
    fetcher.mockResolvedValue('done');
    await act(async () => {
      render(<Probe cacheKey="k6" fetcher={fetcher} label="a" />);
    });
    expect(screen.getByTestId('a-data')).toHaveTextContent('"done"');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('revalidate() 不被在途请求吞掉：迟到返回的旧结果不覆盖新数据', async () => {
    // 首次请求由测试手动控制 resolve 时机，使其长时间处于在途状态
    let resolveFirst: (v: unknown) => void = () => {};
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    fetcher.mockReturnValueOnce(firstPromise).mockResolvedValueOnce('new-data');

    render(<Probe cacheKey="k7" fetcher={fetcher} label="a" staleTime={5000} />);

    // 首次请求仍在途时手动刷新，必须发起第二次请求（不能复用旧的在途请求）
    await act(async () => {
      fireEvent.click(screen.getByTestId('a-rv'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"new-data"');
    });
    expect(fetcher).toHaveBeenCalledTimes(2);

    // 旧请求迟到返回，不得覆盖已展示的新数据
    await act(async () => {
      resolveFirst('old-data');
    });
    expect(screen.getByTestId('a-data')).toHaveTextContent('"new-data"');
  });

  it('切换 cacheKey 后，旧请求后返回不会覆盖新 key 的数据', async () => {
    // 旧 key 的请求由测试手动控制 resolve 时机
    let resolveOld: (v: unknown) => void = () => {};
    const oldPromise = new Promise((resolve) => {
      resolveOld = resolve;
    });
    const switchFetcher = jest.fn((key: string) =>
      key === 'old' ? oldPromise : Promise.resolve('new-data'),
    );

    function Wrapper() {
      const [key, setKey] = useState('old');
      const { data } = useCachedData(key, () => switchFetcher(key), { staleTime: 0 });
      return (
        <div>
          <span data-testid="switch-data">{data ? JSON.stringify(data) : 'null'}</span>
          <button data-testid="switch-key" onClick={() => setKey('new')}>switch</button>
        </div>
      );
    }

    render(<Wrapper />);

    // 切到 new key，等新数据渲染出来
    await act(async () => {
      fireEvent.click(screen.getByTestId('switch-key'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('switch-data')).toHaveTextContent('"new-data"');
    });

    // 此时旧请求才返回，不应覆盖已展示的新数据
    await act(async () => {
      resolveOld('old-data');
    });
    expect(screen.getByTestId('switch-data')).toHaveTextContent('"new-data"');
    expect(switchFetcher).toHaveBeenCalledWith('old');
    expect(switchFetcher).toHaveBeenCalledWith('new');
  });

  it('页面切到后台（visibilitychange → hidden）不触发重新请求', async () => {
    fetcher.mockResolvedValue('data-x');
    render(<Probe cacheKey="k8" fetcher={fetcher} label="a" staleTime={5000} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"data-x"');
    });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 模拟文档变为隐藏（切走页签）：visibilitychange 事件不应触发刷新
    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: original?.get ? original.get() : 'visible',
    });

    // 等一拍确认没有多余请求
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('页面回到前台（visibilitychange → visible）触发重新请求', async () => {
    fetcher.mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
    render(<Probe cacheKey="k9" fetcher={fetcher} label="a" staleTime={0} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v1"');
    });

    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });
    if (original?.get) {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: original.get,
      });
    }

    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v2"');
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('聚焦刷新带节流：短时间连续 focus 只触发一次请求', async () => {
    fetcher.mockResolvedValue('v');
    render(<Probe cacheKey="k-throttle" fetcher={fetcher} label="a" staleTime={0} focusThrottleMs={30_000} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v"');
    });
    const initialCalls = fetcher.mock.calls.length;

    await act(async () => {
      fireEvent(window, new Event('focus'));
      fireEvent(window, new Event('focus'));
      fireEvent(window, new Event('focus'));
    });

    // 节流窗口内多次聚焦合并为一次刷新
    expect(fetcher.mock.calls.length).toBe(initialCalls + 1);
  });

  it('revalidateOnFocus=false 时聚焦不触发请求', async () => {
    fetcher.mockResolvedValue('v');
    render(<Probe cacheKey="k-no-focus" fetcher={fetcher} label="a" staleTime={0} revalidateOnFocus={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v"');
    });
    const initialCalls = fetcher.mock.calls.length;

    await act(async () => {
      fireEvent(window, new Event('focus'));
    });

    expect(fetcher.mock.calls.length).toBe(initialCalls);
  });

  it('unmount 后迟到的响应不再写入组件状态（不产生跨用例 act 告警）', async () => {    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let resolveIt!: (v: unknown) => void;
    fetcher.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveIt = resolve;
      }),
    );
    const { unmount } = render(<Probe cacheKey="k10" fetcher={fetcher} label="a" />);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 在途即卸载（用户切页），随后响应才迟到返回
    unmount();
    await act(async () => {
      resolveIt('late-data');
    });

    const actErrors = consoleSpy.mock.calls.filter((c) =>
      String(c[0]).includes('act(') || String(c[0]).includes('not wrapped'),
    );
    expect(actErrors).toHaveLength(0);
    consoleSpy.mockRestore();
  });

  // 回归背景：无缓存时首帧返回 loading=false + data=null，页面会先渲染「暂无数据」，
  // 下一拍才切骨架屏，用户看到的是一片文字闪一下（甘特/统计页尤其明显）。
  it('无缓存时首帧就是 loading，不先闪一下「暂无数据」', () => {
    const frames: string[] = [];
    function FirstFrameProbe() {
      const { data, loading } = useCachedData('k-first-frame', () => new Promise(() => {}));
      frames.push(`${data === null ? 'null' : 'data'}/${loading}`);
      return null;
    }

    render(<FirstFrameProbe />);
    expect(frames[0]).toBe('null/true');
  });

  it('已有新鲜缓存时首帧直接出数据，不再闪骨架屏', async () => {
    fetcher.mockResolvedValue('cached-value');
    const first = render(<Probe cacheKey="k-first-cached" fetcher={fetcher} label="a" staleTime={5000} />);
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"cached-value"');
    });
    first.unmount();

    const frames: string[] = [];
    function FirstFrameProbe() {
      const { data, loading } = useCachedData('k-first-cached', () => Promise.resolve('x'), {
        staleTime: 5000,
      });
      frames.push(`${data === null ? 'null' : 'data'}/${loading}`);
      return null;
    }

    render(<FirstFrameProbe />);
    expect(frames[0]).toBe('data/false');
  });

  // 回归背景：cacheKey 变化后首帧仍沿用上一个 key 的 state.data，
  // 分页/筛选切换时会短暂展示上一页结果（C4）。
  it('切换 cacheKey 且新 key 无缓存时，首帧返回空数据 + loading=true（C4）', async () => {
    const frames: string[] = [];
    function Wrapper() {
      const [key, setKey] = useState('c4-old');
      const { data, loading } = useCachedData(
        key,
        () => (key === 'c4-old' ? Promise.resolve('old-data') : new Promise(() => {})),
        { staleTime: 5000 },
      );
      frames.push(`${key}:${data === undefined ? 'undefined' : data === null ? 'null' : 'data'}/${loading}`);
      return (
        <div>
          <span data-testid="c4-data">
            {data === undefined ? 'undefined' : data === null ? 'null' : JSON.stringify(data)}
          </span>
          <span data-testid="c4-loading">{String(loading)}</span>
          <button data-testid="c4-switch" onClick={() => setKey('c4-new')}>switch</button>
        </div>
      );
    }

    render(<Wrapper />);
    await waitFor(() => expect(screen.getByTestId('c4-data')).toHaveTextContent('"old-data"'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('c4-switch'));
    });

    // 切 key 后的首帧必须是 undefined/loading，而不是渲染旧 key 的数据
    expect(frames).toContain('c4-new:undefined/true');
    expect(screen.getByTestId('c4-data')).not.toHaveTextContent('"old-data"');
    expect(screen.getByTestId('c4-loading')).toHaveTextContent('true');
    expect(screen.getByTestId('c4-data')).toHaveTextContent('null');
  });

  // 回归背景：EmployeeSelect 把搜索词编进 cacheKey，长会话下 moduleCache 无界增长（C3）。
  it('缓存条目超过容量上限时淘汰最久未使用的 key，并重新请求（C3）', async () => {
    // 一次性挂载 201 个 key，超过 200 条上限；按挂载顺序写入，最早写入的最先被淘汰
    const batch = render(
      <>
        {Array.from({ length: 201 }, (_, i) => (
          <Probe
            key={i}
            cacheKey={`lru-${i}`}
            fetcher={() => Promise.resolve(`lru-${i}`)}
            label={`l${i}`}
            staleTime={5000}
          />
        ))}
      </>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('l200-data')).toHaveTextContent('"lru-200"'),
    );
    batch.unmount();

    // 最早写入的 lru-0 已被 LRU 淘汰，重新订阅必须重新请求
    const firstFetcher = jest.fn().mockResolvedValue('refetched');
    render(<Probe cacheKey="lru-0" fetcher={firstFetcher} label="a" staleTime={5000} />);
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('"refetched"'));
    expect(firstFetcher).toHaveBeenCalledTimes(1);

    // 最近写入的 key 仍在缓存，重新订阅不应请求
    const latestFetcher = jest.fn().mockResolvedValue('unexpected');
    render(<Probe cacheKey="lru-200" fetcher={latestFetcher} label="b" staleTime={5000} />);
    await waitFor(() => expect(screen.getByTestId('b-data')).toHaveTextContent('"lru-200"'));
    expect(latestFetcher).not.toHaveBeenCalled();
  });

  it('后台刷新旧数据时 loading 保持 false、isValidating 为 true（不闪骨架屏）', async () => {
    let resolveRefresh: (v: unknown) => void = () => {};
    fetcher.mockResolvedValueOnce('old');
    const { unmount } = render(<Probe cacheKey="k-validating" fetcher={fetcher} label="a" staleTime={0} />);
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('"old"'));
    unmount();

    fetcher.mockReturnValueOnce(new Promise((resolve) => { resolveRefresh = resolve; }));
    render(<Probe cacheKey="k-validating" fetcher={fetcher} label="b" staleTime={0} />);
    // 有旧缓存：首帧不进入骨架屏 loading，而是后台 validating
    await waitFor(() => {
      expect(screen.getByTestId('b-validating')).toHaveTextContent('true');
    });
    expect(screen.getByTestId('b-loading')).toHaveTextContent('false');
    expect(screen.getByTestId('b-data')).toHaveTextContent('"old"');

    await act(async () => {
      resolveRefresh('new');
    });
    await waitFor(() => {
      expect(screen.getByTestId('b-data')).toHaveTextContent('"new"');
    });
    expect(screen.getByTestId('b-validating')).toHaveTextContent('false');
  });

  it('invalidateDataCache 按前缀失效，不影响其他 key', async () => {
    fetcher.mockResolvedValue('v');
    render(
      <>
        <Probe cacheKey="prefix:a" fetcher={fetcher} label="a" staleTime={5000} />
        <Probe cacheKey="other:b" fetcher={fetcher} label="b" staleTime={5000} />
      </>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('a-data')).toHaveTextContent('"v"');
      expect(screen.getByTestId('b-data')).toHaveTextContent('"v"');
    });
    fetcher.mockClear();

    invalidateDataCache('prefix:');

    const refetchA = jest.fn().mockResolvedValue('new-a');
    const refetchB = jest.fn().mockResolvedValue('unexpected');
    render(
      <>
        <Probe cacheKey="prefix:a" fetcher={refetchA} label="c" staleTime={5000} />
        <Probe cacheKey="other:b" fetcher={refetchB} label="d" staleTime={5000} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('c-data')).toHaveTextContent('"new-a"'));
    expect(refetchA).toHaveBeenCalledTimes(1);
    expect(refetchB).not.toHaveBeenCalled();
  });

  it('KeepAlive 隐藏页签暂停聚焦刷新', async () => {
    fetcher.mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
    render(
      <KeepAliveActiveContext.Provider value={false}>
        <Probe cacheKey="k-hidden-tab" fetcher={fetcher} label="a" staleTime={0} />
      </KeepAliveActiveContext.Provider>,
    );
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('"v1"'));
    const calls = fetcher.mock.calls.length;

    await act(async () => {
      fireEvent(window, new Event('focus'));
    });
    expect(fetcher.mock.calls.length).toBe(calls);
  });

  it('enabled=false 时不发起请求，打开后按需加载', async () => {
    fetcher.mockResolvedValue('lazy');
    const { rerender } = render(
      <Probe cacheKey="k-enabled" fetcher={fetcher} label="a" enabled={false} />,
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByTestId('a-loading')).toHaveTextContent('false');

    rerender(<Probe cacheKey="k-enabled" fetcher={fetcher} label="a" enabled={true} />);
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('"lazy"'));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('同一 key 多实例：A 强制 revalidate 后，旧在途请求被丢弃时 B 也能对齐最新数据', async () => {
    let resolveOld!: (v: string) => void;
    const oldPromise = new Promise<string>((r) => { resolveOld = r; });
    fetcher.mockReturnValueOnce(oldPromise).mockResolvedValueOnce('v2');

    render(
      <>
        <Probe cacheKey="k-multi-rv" fetcher={fetcher} label="a" staleTime={5000} />
        <Probe cacheKey="k-multi-rv" fetcher={fetcher} label="b" staleTime={5000} />
      </>,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);

    // A 强制刷新发起新请求并拿到 v2
    await act(async () => {
      fireEvent.click(screen.getByTestId('a-rv'));
    });
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('"v2"'));
    expect(fetcher).toHaveBeenCalledTimes(2);

    // 旧请求迟到返回：B 不能永远停在 loading，应重新对齐并展示 v2
    await act(async () => {
      resolveOld('old');
    });
    await waitFor(() => {
      expect(screen.getByTestId('b-data')).toHaveTextContent('"v2"');
      expect(screen.getByTestId('b-loading')).toHaveTextContent('false');
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('切换 key 后新 key 请求失败：展示 error 且不沿用旧 key 数据', async () => {
    const switchFetcher = jest.fn((key: string) =>
      key === 'fail-old'
        ? Promise.resolve('old-data')
        : Promise.reject(new Error('新列表加载失败')),
    );
    function Wrapper() {
      const [key, setKey] = useState('fail-old');
      const { data, error, loading } = useCachedData(key, () => switchFetcher(key), { staleTime: 0 });
      return (
        <div>
          <span data-testid="k-data">{data === undefined ? 'undefined' : data === null ? 'null' : JSON.stringify(data)}</span>
          <span data-testid="k-error">{error ?? ''}</span>
          <span data-testid="k-loading">{String(loading)}</span>
          <button data-testid="k-switch" onClick={() => setKey('fail-new')}>switch</button>
        </div>
      );
    }
    render(<Wrapper />);
    await waitFor(() => expect(screen.getByTestId('k-data')).toHaveTextContent('"old-data"'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('k-switch'));
    });
    await waitFor(() => expect(screen.getByTestId('k-error')).toHaveTextContent('新列表加载失败'));
    expect(screen.getByTestId('k-data')).toHaveTextContent('null');
    expect(screen.getByTestId('k-data')).not.toHaveTextContent('old-data');
    expect(screen.getByTestId('k-loading')).toHaveTextContent('false');
  });

  it('快速连续切换 key：只保留最后一个 key 的数据，中间 key 的迟到响应被丢弃', async () => {
    let resolveMid!: (v: string) => void;
    const fetcherByKey = jest.fn((key: string) => {
      if (key === 'k-first') return Promise.resolve('first');
      if (key === 'k-mid') return new Promise<string>((r) => { resolveMid = r; });
      return Promise.resolve('last');
    });
    function Wrapper() {
      const [key, setKey] = useState('k-first');
      const { data } = useCachedData(key, () => fetcherByKey(key), { staleTime: 5000 });
      return (
        <div>
          <span data-testid="fast-data">{data ? JSON.stringify(data) : 'null'}</span>
          <button data-testid="to-mid" onClick={() => setKey('k-mid')}>mid</button>
          <button data-testid="to-last" onClick={() => setKey('k-last')}>last</button>
        </div>
      );
    }
    render(<Wrapper />);
    await waitFor(() => expect(screen.getByTestId('fast-data')).toHaveTextContent('"first"'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('to-mid'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('to-last'));
    });
    await waitFor(() => expect(screen.getByTestId('fast-data')).toHaveTextContent('"last"'));

    await act(async () => {
      resolveMid('mid-data');
    });
    expect(screen.getByTestId('fast-data')).toHaveTextContent('"last"');
  });

  it('在途期间前缀失效：旧响应不写缓存，重新订阅会重新请求', async () => {
    let resolveOld!: (v: string) => void;
    const first = jest.fn(() => new Promise<string>((r) => { resolveOld = r; }));
    const view = render(<Probe cacheKey="pref:inflight" fetcher={first} label="a" staleTime={5000} />);
    expect(first).toHaveBeenCalledTimes(1);

    invalidateDataCache('pref:');
    await act(async () => {
      resolveOld('stale');
    });
    view.unmount();

    const second = jest.fn().mockResolvedValue('fresh');
    render(<Probe cacheKey="pref:inflight" fetcher={second} label="b" staleTime={5000} />);
    await waitFor(() => expect(screen.getByTestId('b-data')).toHaveTextContent('"fresh"'));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('enabled 从 false 切到 true 时首帧进入 loading，避免闪现空数据', async () => {
    let resolveLazy: (v: unknown) => void = () => {};
    fetcher.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLazy = resolve;
      }),
    );
    const { rerender } = render(
      <Probe cacheKey="k-lazy" fetcher={fetcher} label="a" enabled={false} />,
    );
    expect(fetcher).not.toHaveBeenCalled();

    rerender(<Probe cacheKey="k-lazy" fetcher={fetcher} label="a" enabled={true} />);
    expect(screen.getByTestId('a-loading')).toHaveTextContent('true');

    await act(async () => {
      resolveLazy('ready');
    });
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('"ready"'));
  });
});

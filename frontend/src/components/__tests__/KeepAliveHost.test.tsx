import { useState } from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import KeepAliveHost from '@/components/KeepAliveHost';

/** 有内部状态的计数器，用于验证页签切换时组件实例未被卸载/重建 */
function Counter() {
  const [n, setN] = useState(0);
  return (
    <button data-testid="counter" onClick={() => setN(n + 1)}>
      {n}
    </button>
  );
}

describe('KeepAliveHost', () => {
  it('切换活跃路径时，旧子页保持挂载（缓存），仅新页可见', () => {
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );

    // 初始活跃页可见
    expect(screen.getByTestId('p-a').parentElement).not.toHaveAttribute('hidden');

    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );

    // 切到 /b 后，/a 仍在文档中（保持挂载），但被隐藏；/b 可见
    expect(screen.getByTestId('p-a')).toBeInTheDocument();
    expect(screen.getByTestId('p-a').parentElement).toHaveAttribute('hidden');
    expect(screen.getByTestId('p-b')).toBeInTheDocument();
    expect(screen.getByTestId('p-b').parentElement).not.toHaveAttribute('hidden');
  });

  it('在缓存页之间切换，组件实例状态得以保留', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <Counter />
      </KeepAliveHost>,
    );

    // 将计数器累加到 1
    await user.click(screen.getByTestId('counter'));
    expect(screen.getByTestId('counter')).toHaveTextContent('1');

    // 切到 /b
    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );

    // 切回 /a，传入全新的同类型子树，但实例应保留（仍为 1，而非重置为 0）
    rerender(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <Counter />
      </KeepAliveHost>,
    );
    expect(screen.getByTestId('counter')).toHaveTextContent('1');
  });

  it('入场动画只在首次打开时播放，切回已打开页签不再重播', () => {
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );

    const paneA = screen.getByTestId('p-a').parentElement as HTMLElement;
    expect(paneA).toHaveClass('page-enter');

    // 模拟入场动画播放结束（jsdom 不跑 CSS 动画，手动派发 animationend）
    fireEvent.animationEnd(paneA);

    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    rerender(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );

    // 切回后应原地显示，不再出现第二次淡入/位移
    expect(screen.getByTestId('p-a').parentElement).not.toHaveClass('page-enter');
    expect(screen.getByTestId('p-a').parentElement).not.toHaveAttribute('hidden');
  });

  it('从 alivePaths 移除（关闭页签）后，对应缓存子树被卸载', () => {
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );

    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    expect(screen.getByTestId('p-a')).toBeInTheDocument();

    // 关闭 /a 页签（从 alivePaths 移除）
    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    expect(screen.queryByTestId('p-a')).not.toBeInTheDocument();
    expect(screen.getByTestId('p-b')).toBeInTheDocument();
  });

  it('收到 lx-keep-alive-refresh 事件时，目标路径的实例被重建（状态重置）', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a']}>
        <Counter />
      </KeepAliveHost>,
    );
    await user.click(screen.getByTestId('counter'));
    expect(screen.getByTestId('counter')).toHaveTextContent('1');

    // 其余路径不受影响：对 /b 派发刷新，/a 实例仍保留
    await act(async () => {
      window.dispatchEvent(new CustomEvent('lx-keep-alive-refresh', { detail: { path: '/b' } }));
    });
    expect(screen.getByTestId('counter')).toHaveTextContent('1');

    // 对 /a 派发刷新 → 实例重建，计数器归零
    await act(async () => {
      window.dispatchEvent(new CustomEvent('lx-keep-alive-refresh', { detail: { path: '/a' } }));
    });
    expect(screen.getByTestId('counter')).toHaveTextContent('0');
  });

  it('多页签同时保活：只有当前页可见，其余隐藏且状态保留', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b', '/c']}>
        <Counter />
      </KeepAliveHost>,
    );
    await user.click(screen.getByTestId('counter'));
    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b', '/c']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    rerender(
      <KeepAliveHost activePath="/c" alivePaths={['/a', '/b', '/c']}>
        <div data-testid="p-c">Page C</div>
      </KeepAliveHost>,
    );

    expect(screen.getByTestId('p-b').parentElement).toHaveAttribute('hidden');
    expect(screen.getByTestId('p-c').parentElement).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('counter').parentElement).toHaveAttribute('hidden');
    expect(screen.getByTestId('counter')).toHaveTextContent('1');
  });

  it('刷新非当前页签：切回该页签时实例重建（状态归零）', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <Counter />
      </KeepAliveHost>,
    );
    await user.click(screen.getByTestId('counter'));
    expect(screen.getByTestId('counter')).toHaveTextContent('1');

    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    await act(async () => {
      window.dispatchEvent(new CustomEvent('lx-keep-alive-refresh', { detail: { path: '/a' } }));
    });
    rerender(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <Counter />
      </KeepAliveHost>,
    );
    expect(screen.getByTestId('counter')).toHaveTextContent('0');
  });

  it('关闭页签后重新打开，入场动画重新播放（清掉 entered 记录）', () => {
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );
    fireEvent.animationEnd(screen.getByTestId('p-a').parentElement as HTMLElement);
    // 触发一次重渲染后入场 class 消失（记录已写入 enteredRef）
    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    expect(screen.getByTestId('p-a').parentElement).not.toHaveClass('page-enter');

    // 关闭 /a（alivePaths 移除）后重新打开
    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/b']}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    expect(screen.queryByTestId('p-a')).not.toBeInTheDocument();
    rerender(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b']}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );
    expect(screen.getByTestId('p-a').parentElement).toHaveClass('page-enter');
  });

  it('卸载后移除刷新事件监听，再派发事件不报错', () => {
    const { unmount } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a']}>
        <div>Page A</div>
      </KeepAliveHost>,
    );
    unmount();
    expect(() => {
      window.dispatchEvent(new CustomEvent('lx-keep-alive-refresh', { detail: { path: '/a' } }));
    }).not.toThrow();
  });
  it('保活页签超过 maxAlive 时按 LRU 淘汰最久未用的隐藏页，当前页不受影响', () => {
    const { rerender } = render(
      <KeepAliveHost activePath="/a" alivePaths={['/a', '/b', '/c']} maxAlive={2}>
        <div data-testid="p-a">Page A</div>
      </KeepAliveHost>,
    );
    rerender(
      <KeepAliveHost activePath="/b" alivePaths={['/a', '/b', '/c']} maxAlive={2}>
        <div data-testid="p-b">Page B</div>
      </KeepAliveHost>,
    );
    rerender(
      <KeepAliveHost activePath="/c" alivePaths={['/a', '/b', '/c']} maxAlive={2}>
        <div data-testid="p-c">Page C</div>
      </KeepAliveHost>,
    );

    expect(screen.queryByTestId('p-a')).not.toBeInTheDocument();
    expect(screen.getByTestId('p-b')).toBeInTheDocument();
    expect(screen.getByTestId('p-c')).toBeInTheDocument();
  });

});
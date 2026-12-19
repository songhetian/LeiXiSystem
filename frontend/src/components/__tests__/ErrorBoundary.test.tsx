import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import ErrorBoundary from '@/components/ErrorBoundary';

/** 可控抛错组件：shouldThrow 由外部开关控制，用于验证「重试后恢复」 */
function Bomb({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error('子组件渲染崩溃');
  return <div data-testid="recovered">已恢复</div>;
}

describe('ErrorBoundary（渲染异常兜底与重置恢复）', () => {
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    // React 会把捕获到的错误打到 console.error，测试里静默避免噪声
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it('子组件正常渲染时原样输出 children', () => {
    render(
      <ErrorBoundary>
        <div data-testid="ok">正常内容</div>
      </ErrorBoundary>,
    );
    expect(screen.getByTestId('ok')).toBeInTheDocument();
    expect(screen.queryByText('页面出错了')).not.toBeInTheDocument();
  });

  it('子组件抛错时展示兜底 UI（标题 + 错误信息 + 重试/刷新按钮）', () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByText('页面出错了')).toBeInTheDocument();
    expect(screen.getByText('子组件渲染崩溃')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
  });

  it('错误无 message 时展示未知错误兜底文案', () => {
    function EmptyError(): JSX.Element {
      throw new Error('');
    }
    render(
      <ErrorBoundary>
        <EmptyError />
      </ErrorBoundary>,
    );
    expect(screen.getByText('发生了未知错误')).toBeInTheDocument();
  });

  it('点击「重试」重置错误态，子组件恢复后重新渲染内容', () => {
    const { rerender } = render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByText('页面出错了')).toBeInTheDocument();

    // 修复外部条件后点击重试（React 错误边界重置会重新渲染子树）
    rerender(
      <ErrorBoundary>
        <Bomb shouldThrow={false} />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(screen.queryByText('页面出错了')).not.toBeInTheDocument();
    expect(screen.getByTestId('recovered')).toBeInTheDocument();
  });

  it('子组件持续抛错时点击重试仍停留在兜底 UI（不会白屏）', () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(screen.getByText('页面出错了')).toBeInTheDocument();
  });

  it('传入自定义 fallback 时优先展示 fallback', () => {
    render(
      <ErrorBoundary fallback={<div data-testid="custom-fallback">自定义兜底</div>}>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId('custom-fallback')).toBeInTheDocument();
    expect(screen.queryByText('页面出错了')).not.toBeInTheDocument();
  });

  it('点击「刷新页面」不会二次抛错，兜底 UI 保持可用', () => {
    // jsdom 的 location.reload 只读且未实现导航，这里只验证点击不崩溃、兜底仍可操作
    render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(() => fireEvent.click(screen.getByRole('button', { name: '刷新页面' }))).not.toThrow();
    expect(screen.getByText('页面出错了')).toBeInTheDocument();
  });
});

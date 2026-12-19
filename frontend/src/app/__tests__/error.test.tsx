import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import RootRouteError from '@/app/error';

describe('路由级错误兜底 app/error.tsx', () => {
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it('展示错误信息与重新加载按钮，并带 role=alert 播报', () => {
    const reset = jest.fn();
    render(<RootRouteError error={new Error('模块加载失败')} reset={reset} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('页面加载失败')).toBeInTheDocument();
    expect(screen.getByText('模块加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新加载' })).toBeInTheDocument();
  });

  it('error.message 为空时展示兜底提示文案', () => {
    render(<RootRouteError error={new Error('')} reset={jest.fn()} />);
    expect(screen.getByText('请稍后重试')).toBeInTheDocument();
  });

  it('点击「重新加载」调用 reset 重试当前路由', () => {
    const reset = jest.fn();
    render(<RootRouteError error={new Error('boom')} reset={reset} />);
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('把错误打印到控制台便于排查（含 digest）', () => {
    const err = Object.assign(new Error('boom'), { digest: 'DIGEST-1' });
    render(<RootRouteError error={err} reset={jest.fn()} />);
    expect(consoleSpy).toHaveBeenCalledWith('[route-error]', err);
  });
});

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import MobileTabBar from '@/components/MobileTabBar';

const mockPathname = { current: '/' };
const mockSearch = { current: '' };

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname.current,
  useSearchParams: () => new URLSearchParams(mockSearch.current),
}));

jest.mock('@arco-design/web-react/icon', () => {
  const React = require('react');
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === '__esModule') return true;
        if (typeof prop === 'symbol') return undefined;
        const name = String(prop);
        return (props: Record<string, unknown>) =>
          React.createElement('span', { 'data-testid': `icon-${name}`, ...props });
      },
    },
  );
});

const ALL_PERMISSIONS = [
  'attendance:view',
  'approval:todo:view',
  'approval:submitted:view',
];

beforeEach(() => {
  mockPathname.current = '/';
  mockSearch.current = '';
});

describe('MobileTabBar — 移动端底部快捷导航', () => {
  it('渲染工作台、打卡、考勤、审批、我的五个入口，并高亮当前工作台', () => {
    render(<MobileTabBar permissions={ALL_PERMISSIONS} />);

    const nav = screen.getByRole('navigation', { name: '移动端快捷导航' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /工作台/ })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: /打卡/ })).toHaveAttribute(
      'href',
      '/attendance/mine?tab=punch',
    );
    expect(screen.getByRole('link', { name: /考勤/ })).toHaveAttribute(
      'href',
      '/attendance/mine',
    );
    expect(screen.getByRole('link', { name: /审批/ })).toHaveAttribute('href', '/approval/mine');
    expect(screen.getByRole('link', { name: /我的/ })).toHaveAttribute('href', '/profile');

    expect(screen.getByRole('link', { name: /工作台/ })).toHaveAttribute('aria-current', 'page');
  });

  it('在打卡 Tab 时高亮打卡，在我的考勤时高亮考勤', () => {
    mockPathname.current = '/attendance/mine';
    mockSearch.current = 'tab=punch';
    const { rerender } = render(<MobileTabBar permissions={ALL_PERMISSIONS} />);
    expect(screen.getByRole('link', { name: /打卡/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /考勤/ })).not.toHaveAttribute('aria-current');

    mockSearch.current = '';
    rerender(<MobileTabBar permissions={ALL_PERMISSIONS} />);
    expect(screen.getByRole('link', { name: /考勤/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /打卡/ })).not.toHaveAttribute('aria-current');
  });

  it('在审批页面时高亮审批', () => {
    mockPathname.current = '/approval/mine';
    render(<MobileTabBar permissions={ALL_PERMISSIONS} />);
    expect(screen.getByRole('link', { name: /审批/ })).toHaveAttribute('aria-current', 'page');
  });

  it('按权限裁剪：没有考勤权限隐藏打卡/考勤，没有审批权限隐藏审批', () => {
    render(<MobileTabBar permissions={[]} />);
    expect(screen.getByRole('link', { name: /工作台/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /我的/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /打卡/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /考勤/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /审批/ })).not.toBeInTheDocument();
  });

  it('只有我的申请权限时审批入口仍显示（任一审批权限即可）', () => {
    render(<MobileTabBar permissions={['approval:submitted:view']} />);
    expect(screen.getByRole('link', { name: /审批/ })).toBeInTheDocument();
  });
});

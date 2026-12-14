import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import LoginDevicesPage from '../page';
import { authApi } from '@/services/auth';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/auth', () => ({
  authApi: {
    listDevices: jest.fn(),
    revokeDevice: jest.fn(),
    revokeOtherDevices: jest.fn(),
  },
}));

const currentDevice = {
  id: 'aaaaaaaaaaaaaaaa',
  device: 'Chrome · Windows',
  ip: '10.0.0.8',
  createdAt: 1766000000000,
  lastSeenAt: 1766000000000,
  current: true,
};

const otherDevice = {
  id: 'bbbbbbbbbbbbbbbb',
  device: 'Safari · iOS',
  ip: '172.16.0.2',
  createdAt: 1765000000000,
  lastSeenAt: 1765100000000,
  current: false,
};

describe('登录设备管理页', () => {
  beforeEach(() => {
    // 共享缓存跨用例会串数据（AGENTS.md 约定）
    clearDataCache();
    jest.clearAllMocks();
    (authApi.listDevices as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [currentDevice, otherDevice] },
    });
  });

  it('列出已记住登录的设备，并标记当前设备', async () => {
    render(<LoginDevicesPage />);

    expect(await screen.findByText('Chrome · Windows')).toBeInTheDocument();
    expect(screen.getByText('Safari · iOS')).toBeInTheDocument();
    expect(screen.getByText('当前设备')).toBeInTheDocument();
    expect(screen.getByText('172.16.0.2')).toBeInTheDocument();
    // token 原文（id）绝不能出现在页面上
    expect(screen.queryByText('bbbbbbbbbbbbbbbb')).not.toBeInTheDocument();
  });

  it('当前设备不提供「下线」，只能通过退出登录', async () => {
    render(<LoginDevicesPage />);
    await screen.findByText('Chrome · Windows');

    // 只有一台「其他设备」可下线：出现次数应为 1
    expect(screen.getAllByRole('button', { name: /下线/ })).toHaveLength(1);
  });

  it('「退出其他设备」会调用接口并刷新清单', async () => {
    (authApi.revokeOtherDevices as jest.Mock).mockResolvedValue({
      code: 0,
      message: '已下线 1 台其他设备',
      data: { count: 1 },
    });
    const user = userEvent.setup();
    render(<LoginDevicesPage />);
    await screen.findByText('Safari · iOS');

    const before = (authApi.listDevices as jest.Mock).mock.calls.length;
    await user.click(screen.getByRole('button', { name: /退出其他设备/ }));

    await waitFor(() => expect(authApi.revokeOtherDevices).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect((authApi.listDevices as jest.Mock).mock.calls.length).toBeGreaterThan(before),
    );
  });

  it('没有已记住的设备时展示空状态，且「退出其他设备」不可点', async () => {
    (authApi.listDevices as jest.Mock).mockResolvedValue({ code: 0, data: { list: [] } });
    render(<LoginDevicesPage />);

    expect(await screen.findByText('暂无已记住登录的设备')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /退出其他设备/ })).toBeDisabled();
  });
});

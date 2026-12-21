import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NotificationDropdown } from '../NotificationDropdown';
import { notificationApi } from '@/services/notification';
import { clearDataCache } from '@/hooks/use-cached-data';

const mockPush = jest.fn();
jest.mock('@/services/notification');
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockedNotificationApi = notificationApi as jest.Mocked<typeof notificationApi>;

const mockNotifications = [
  { id: 1, title: '审批通过', content: '您的请假申请已通过', type: 'approval', read: false, createdAt: '2026-08-14T09:00:00+08:00' },
  { id: 2, title: '工资条已发布', content: '2026年7月工资条已发布', type: 'payslip', read: false, createdAt: '2026-08-13T10:00:00+08:00' },
  { id: 3, title: '系统公告', content: '系统将于今晚维护', type: 'system', read: true, createdAt: '2026-08-12T08:00:00+08:00' },
];

describe('NotificationDropdown（通知下拉面板）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // 使用 useCachedData 的组件测试必须清空共享缓存，防止跨用例串数据
    clearDataCache();
    mockedNotificationApi.list.mockResolvedValue({
      code: 0,
      data: { list: mockNotifications.slice(0, 2), total: 2, page: 1, pageSize: 5 },
    });
    mockedNotificationApi.unreadCount.mockResolvedValue({ code: 0, data: { count: 2 } });
    mockedNotificationApi.markRead.mockResolvedValue({ code: 0 });
    mockedNotificationApi.markAllRead.mockResolvedValue({ code: 0 });
  });

  it('显示未读数量 Badge', async () => {
    render(<NotificationDropdown />);
    await waitFor(() => {
      expect(screen.getByTestId('notification-trigger')).toBeInTheDocument();
    });
    expect(mockedNotificationApi.unreadCount).toHaveBeenCalled();
  });

  it('触发器暴露 aria-haspopup / aria-expanded / aria-controls（SC 4.1.2）', async () => {
    render(<NotificationDropdown />);
    const trigger = await screen.findByTestId('notification-trigger');
    expect(trigger).toHaveAttribute('aria-haspopup', 'true');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-controls', 'notification-panel-root');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('Escape 关闭面板并把焦点归还触发器（SC 2.1.1 / 2.4.3）', async () => {
    render(<NotificationDropdown />);
    const trigger = await screen.findByTestId('notification-trigger');
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(screen.getByTestId('notification-panel')).toBeInTheDocument(),
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('notification-panel')).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('点击触发按钮展开后加载未读通知列表', async () => {
    render(<NotificationDropdown />);
    await waitFor(() => screen.getByTestId('notification-trigger'));
    fireEvent.click(screen.getByTestId('notification-trigger'));
    // 展开后应该调用 list 接口
    await waitFor(() => {
      expect(mockedNotificationApi.list).toHaveBeenCalledWith(
        expect.objectContaining({ read: false }),
      );
    });
  });

  it('点击全部已读调用 markAllRead', async () => {
    render(<NotificationDropdown />);
    await waitFor(() => screen.getByTestId('notification-trigger'));
    fireEvent.click(screen.getByTestId('notification-trigger'));
    await waitFor(() => expect(mockedNotificationApi.list).toHaveBeenCalled());
    // 查找并点击全部已读按钮
    const markAllBtn = screen.getByText('全部已读');
    fireEvent.click(markAllBtn);
    await waitFor(() => {
      expect(mockedNotificationApi.markAllRead).toHaveBeenCalled();
    });
  });

  it('通知列表业务码非 0 时展示失败与重试，不伪装成「暂无新通知」', async () => {
    mockedNotificationApi.list.mockResolvedValue({ code: 500, message: '通知加载失败' });
    render(<NotificationDropdown />);
    await waitFor(() => screen.getByTestId('notification-trigger'));
    fireEvent.click(screen.getByTestId('notification-trigger'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('通知加载失败');
    expect(screen.queryByText('暂无新通知')).not.toBeInTheDocument();

    // 重试成功后恢复正常列表
    mockedNotificationApi.list.mockResolvedValue({
      code: 0,
      data: { list: mockNotifications.slice(0, 2), total: 2, page: 1, pageSize: 5 },
    });
    fireEvent.click(screen.getByText('重试'));

    await waitFor(() => expect(screen.getByText('审批通过')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('点击查看全部跳转到通知中心', async () => {
    render(<NotificationDropdown />);
    await waitFor(() => screen.getByTestId('notification-trigger'));
    fireEvent.click(screen.getByTestId('notification-trigger'));
    await waitFor(() => expect(mockedNotificationApi.list).toHaveBeenCalled());
    fireEvent.click(screen.getByText('查看全部'));
    expect(mockPush).toHaveBeenCalledWith('/notifications');
  });

  it('通知中心标记已读后广播刷新事件，顶栏未读数与未读列表同步刷新', async () => {
    render(<NotificationDropdown />);
    await waitFor(() => expect(mockedNotificationApi.unreadCount).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockedNotificationApi.list).toHaveBeenCalledTimes(1));

    mockedNotificationApi.unreadCount.mockResolvedValue({ code: 0, data: { count: 0 } });
    mockedNotificationApi.list.mockResolvedValue({
      code: 0,
      data: { list: [], total: 0, page: 1, pageSize: 5 },
    });

    act(() => {
      window.dispatchEvent(
        new CustomEvent('notification:refresh', { detail: { source: 'page' } }),
      );
    });

    await waitFor(() => expect(mockedNotificationApi.unreadCount).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockedNotificationApi.list).toHaveBeenCalledTimes(2));
  });

  it('点击通知条目既标已读，也跳到对应业务页面', async () => {
    render(<NotificationDropdown />);
    await waitFor(() => screen.getByTestId('notification-trigger'));
    fireEvent.click(screen.getByTestId('notification-trigger'));
    await waitFor(() => expect(screen.getByText('审批通过')).toBeInTheDocument());

    fireEvent.click(screen.getByText('审批通过'));

    await waitFor(() => expect(mockedNotificationApi.markRead).toHaveBeenCalledWith(1));
    // 审批类通知落到待办审批列表，不再是「点了没反应」
    expect(mockPush).toHaveBeenCalledWith('/approval/mine?tab=todo');
  });
});

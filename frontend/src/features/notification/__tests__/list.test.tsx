import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Message } from '@arco-design/web-react';
import NotificationsPage from '@/features/notification/pages/list';
import { notificationApi } from '@/services/notification';
import { systemApi } from '@/services/system';
import { clearDataCache } from '@/hooks/use-cached-data';

const mockPush = jest.fn();

jest.mock('@/services/notification');
jest.mock('@/services/system');
jest.mock('@/hooks/use-departments', () => ({
  useDepartments: () => ({ departments: [] }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: () => true }),
}));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children, action, title, subTitle }: any) => (
    <div data-testid="page-container">
      <h1>{title}</h1>
      <span>{subTitle}</span>
      <div>{action}</div>
      {children}
    </div>
  ),
}));

const mockedApi = notificationApi as jest.Mocked<typeof notificationApi>;
const mockedSystem = systemApi as jest.Mocked<typeof systemApi>;

function makeItems(page: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: (page - 1) * 20 + i + 1,
    title: `通知${(page - 1) * 20 + i + 1}`,
    content: '内容',
    type: 'system',
    read: false,
    createdAt: '2026-12-01T09:00:00+08:00',
  }));
}

describe('NotificationsPage（通知中心）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearDataCache();
    mockedApi.list.mockImplementation(async (params: any) => ({
      code: 0,
      data: {
        list: makeItems(params?.page ?? 1, params?.page === 2 ? 5 : 20),
        total: 25,
        page: params?.page ?? 1,
        pageSize: 20,
      },
    }));
    mockedApi.unreadCount.mockResolvedValue({ code: 0, data: { count: 5 } });
    mockedApi.markRead.mockResolvedValue({ code: 0 });
    mockedApi.markAllRead.mockResolvedValue({ code: 0 });
    mockedApi.send.mockResolvedValue({ code: 0, data: { count: 1 } });
    mockedSystem.listUsers.mockResolvedValue({ code: 0, data: { list: [], total: 0 } } as any);
  });

  it('通知超过一页时可以翻到第 2 页，不会永远只看到前 50 条', async () => {
    render(<NotificationsPage />);
    await waitFor(() => expect(screen.getByText('通知1')).toBeInTheDocument());
    expect(mockedApi.list).toHaveBeenCalledWith({ page: 1, pageSize: 20 });

    fireEvent.click(screen.getByText('2', { selector: '.arco-pagination-item' }));

    await waitFor(() => expect(mockedApi.list).toHaveBeenCalledWith({ page: 2, pageSize: 20 }));
    await waitFor(() => expect(screen.getByText('通知21')).toBeInTheDocument());
  });

  it('全部已读成功后广播刷新事件，让顶栏通知角标同步归零', async () => {
    const onRefresh = jest.fn();
    window.addEventListener('notification:refresh', onRefresh);
    render(<NotificationsPage />);
    await waitFor(() => expect(screen.getByText('通知1')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '全部已读' }));

    await waitFor(() => expect(mockedApi.markAllRead).toHaveBeenCalled());
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    const event = onRefresh.mock.calls[0][0] as CustomEvent;
    expect(event.detail.source).toBe('page');
    window.removeEventListener('notification:refresh', onRefresh);
  });

  it('发送通知表单校验失败时只展示字段错误，不弹出误导性的「发送失败」', async () => {
    const errorSpy = jest.spyOn(Message, 'error').mockImplementation((() => undefined) as any);
    render(<NotificationsPage />);
    await waitFor(() => expect(screen.getByText('通知1')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '发送通知' }));
    await waitFor(() => expect(screen.getByText('发送通知', { selector: '.arco-modal-title' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(screen.getByText('请输入通知标题')).toBeInTheDocument());
    expect(mockedApi.send).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalledWith('发送失败');
    errorSpy.mockRestore();
  });
});

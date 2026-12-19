import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import PunchPage from '@/features/attendance/pages/punch';
import { attendanceApi } from '@/services/attendance';
import { getCurrentPosition } from '@/lib/geolocation';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    getTodayPunch: jest.fn(),
    getAvailableShifts: jest.fn(),
    clockIn: jest.fn(),
    clockOut: jest.fn(),
    selfSchedule: jest.fn(),
  },
}));

jest.mock('@/lib/geolocation', () => ({
  getCurrentPosition: jest.fn(),
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: () => true }),
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// 今日可打卡的基准数据：公司围栏策略 + 一个打卡点
function todayData(overrides: Record<string, unknown> = {}) {
  return {
    code: 0,
    data: {
      id: 1,
      firstPunch: null,
      lastPunch: null,
      punchCount: 0,
      lateMinutes: 0,
      earlyMinutes: 0,
      status: 'normal',
      shift: { id: 5, name: '早班', startTime: '09:00', endTime: '18:00', isNextDay: false, isRest: false },
      hasSchedule: true,
      isRestDay: false,
      punchPolicy: 'office',
      locations: [{ id: 1, name: '总部', latitude: 30, longitude: 120, radius: 100 }],
      clockIn: { allowed: true, message: '' },
      clockOut: { allowed: false, message: '请先打上班卡' },
      ...overrides,
    },
  };
}

describe('打卡页 · 定位与位置异常', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPush.mockClear();
    clearDataCache();
    (attendanceApi.getTodayPunch as jest.Mock).mockResolvedValue(todayData());
  });

  it('拿到定位时把坐标随打卡上报', async () => {
    (getCurrentPosition as jest.Mock).mockResolvedValue({
      ok: true,
      position: { latitude: 30.0003, longitude: 120, accuracy: 12.4 },
    });
    (attendanceApi.clockIn as jest.Mock).mockResolvedValue({
      code: 0,
      data: { status: 'normal', location: { status: 'normal', distanceMeters: 33, message: '定位校验通过（距打卡点约 33 米）' } },
    });

    render(<PunchPage />);

    expect(await screen.findByText(/定位已就绪（精度约 ±12 米）/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('上班签到'));

    await waitFor(() =>
      expect(attendanceApi.clockIn).toHaveBeenCalledWith({
        latitude: 30.0003,
        longitude: 120,
        accuracy: 12,
      }),
    );
    // 位置结论留在页面上，不只靠 Toast
    expect(await screen.findByText('定位校验通过（距打卡点约 33 米）')).toBeInTheDocument();
  });

  it('拒绝定位时说明改走公司网络校验，且不带坐标上报', async () => {
    (getCurrentPosition as jest.Mock).mockResolvedValue({
      ok: false,
      reason: 'denied',
      message: '你已拒绝定位权限，本次打卡将按公司网络校验',
    });
    (attendanceApi.clockIn as jest.Mock).mockResolvedValue({
      code: 0,
      data: { status: 'normal', location: { status: 'network', distanceMeters: null, message: '定位不可用，已通过公司网络校验' } },
    });

    render(<PunchPage />);

    expect(await screen.findByText('你已拒绝定位权限，本次打卡将按公司网络校验')).toBeInTheDocument();
    fireEvent.click(screen.getByText('上班签到'));

    await waitFor(() => expect(attendanceApi.clockIn).toHaveBeenCalledWith({}));
  });

  it('后端返回 2020（位置异常需说明）时弹出原因输入，补说明后重试', async () => {
    (getCurrentPosition as jest.Mock).mockResolvedValue({
      ok: true,
      position: { latitude: 31, longitude: 120, accuracy: 10 },
    });
    (attendanceApi.clockIn as jest.Mock)
      .mockRejectedValueOnce(Object.assign(new Error('打卡位置异常，请填写原因后再打卡'), { code: 2020 }))
      .mockResolvedValueOnce({
        code: 0,
        data: { status: 'normal', location: { status: 'outside', needsReview: true, message: '距打卡点约 111000 米，已明显超出允许范围，本次打卡待人工确认' } },
      });

    render(<PunchPage />);

    fireEvent.click(await screen.findByText('上班签到'));

    // 弹窗要求填写原因，而不是把员工挡在门外
    expect(await screen.findByText('本次打卡位置异常')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('请填写原因（必填，最多 200 字）'), {
      target: { value: '外出拜访客户，已报备' },
    });
    fireEvent.click(screen.getByText('提交并打卡'));

    await waitFor(() =>
      expect(attendanceApi.clockIn).toHaveBeenLastCalledWith({
        latitude: 31,
        longitude: 120,
        accuracy: 10,
        locationNote: '外出拜访客户，已报备',
      }),
    );
    expect(
      await screen.findByText('距打卡点约 111000 米，已明显超出允许范围，本次打卡待人工确认'),
    ).toBeInTheDocument();
  });

  it('居家办公策略下不请求 GPS', async () => {
    (attendanceApi.getTodayPunch as jest.Mock).mockResolvedValue(
      todayData({ punchPolicy: 'home' }),
    );

    render(<PunchPage />);

    expect(await screen.findByText('上班签到')).toBeInTheDocument();
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('围栏外打卡被外勤审批拦截时展示后端原文，并可跳转外勤申请', async () => {
    const { Message } = require('@arco-design/web-react');
    const errorSpy = jest.spyOn(Message, 'error').mockImplementation(() => ({}) as any);
    (getCurrentPosition as jest.Mock).mockResolvedValue({
      ok: true,
      position: { latitude: 31, longitude: 120, accuracy: 10 },
    });
    (attendanceApi.clockIn as jest.Mock).mockRejectedValue(
      Object.assign(new Error('外勤打卡需要审批，请先提交外出/出差申请'), { code: 2026 }),
    );

    try {
      render(<PunchPage />);
      fireEvent.click(await screen.findByText('上班签到'));

      // 后端 message 原样展示（Toast + 页面内提示条）
      expect(
        await screen.findAllByText('外勤打卡需要审批，请先提交外出/出差申请'),
      ).not.toHaveLength(0);
      expect(errorSpy).toHaveBeenCalledWith('外勤打卡需要审批，请先提交外出/出差申请');

      // 页面提供前往外勤申请的入口
      const entryButtons = screen.getAllByRole('button', { name: '外勤申请' });
      expect(entryButtons.length).toBeGreaterThan(0);
      fireEvent.click(entryButtons[0]);
      expect(mockPush).toHaveBeenCalledWith('/attendance/field-work');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

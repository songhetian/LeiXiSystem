import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import LocationReviewPage from '@/features/attendance/pages/location-review';
import { attendanceApi } from '@/services/attendance';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    getLocationReviewList: jest.fn(),
    approveLocationReview: jest.fn(),
    voidLocationReview: jest.fn(),
  },
}));

const mockCan = jest.fn((_code?: string) => true);
jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: (code?: string) => mockCan(code) }),
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="page-container">{children}</div>,
}));

jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, rowKey }: any) => (
    <div data-testid="pro-table">
      <table>
        <tbody>
          {data.map((row: any) => (
            <tr key={row[rowKey]} data-testid="table-row">
              {columns.map((col: any) => (
                <td key={col.dataIndex}>
                  {col.render ? col.render(row[col.dataIndex], row) : row[col.dataIndex]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
}));

jest.mock('@arco-design/web-react', () => ({
  Message: { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() },
  Alert: ({ content }: any) => <div data-testid="alert">{content}</div>,
  Button: ({ children, onClick }: any) => (
    <button type="button" onClick={onClick}>{children}</button>
  ),
  Space: ({ children }: any) => <div>{children}</div>,
  Input: {
    TextArea: ({ value, onChange, placeholder }: any) => (
      <textarea
        data-testid="review-note"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
      />
    ),
  },
  Modal: ({ visible, title, children, onOk, onCancel }: any) =>
    visible ? (
      <div data-testid="review-modal">
        <div data-testid="review-modal-title">{title}</div>
        {children}
        <button type="button" data-testid="modal-ok" onClick={onOk}>ok</button>
        <button type="button" data-testid="modal-cancel" onClick={onCancel}>cancel</button>
      </div>
    ) : null,
}));

const pendingRow = {
  id: 77,
  employeeNo: 'E001',
  employeeName: '张三',
  departmentName: '技术部',
  punchTime: '2026-09-28T01:05:00.000Z',
  punchType: 'in',
  deviceNo: 'api',
  locationStatus: 'outside',
  distanceMeters: 4300,
  accuracy: 20,
  clientIp: '8.8.8.8',
  locationNote: '外出拜访客户',
  locationReviewStatus: 'pending',
  locationReviewedBy: null,
  locationReviewedAt: null,
  locationReviewNote: null,
};

const approvedRow = {
  ...pendingRow,
  id: 78,
  locationStatus: 'suspicious',
  locationReviewStatus: 'approved',
  locationReviewNote: '已核实',
};

describe('LocationReviewPage（定位异常审核）', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    mockCan.mockReturnValue(true);
    (attendanceApi.getLocationReviewList as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [pendingRow, approvedRow], total: 2 },
    });
    (attendanceApi.approveLocationReview as jest.Mock).mockResolvedValue({ code: 0 });
    (attendanceApi.voidLocationReview as jest.Mock).mockResolvedValue({ code: 0 });
  });

  it('渲染待审记录，并说明定位异常不影响迟到/扣款口径', async () => {
    render(<LocationReviewPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    expect(screen.getAllByText('张三')).toHaveLength(2);
    expect(screen.getByText('明显超出围栏')).toBeInTheDocument();
    expect(screen.getAllByText('4300 米')).toHaveLength(2);
    expect(screen.getByTestId('alert')).toHaveTextContent('不会改变迟到/早退/扣款口径');
  });

  it('已处理的记录不再给认可/作废入口', async () => {
    render(<LocationReviewPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    // 待审行有 2 个动作按钮，已认可行没有
    expect(screen.getAllByText('认可')).toHaveLength(1);
    expect(screen.getAllByText('作废')).toHaveLength(1);
  });

  it('无 attendance:manage 时不渲染审核动作', async () => {
    mockCan.mockReturnValue(false);
    render(<LocationReviewPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    expect(screen.queryByText('作废')).not.toBeInTheDocument();
    expect(screen.queryByText('认可')).not.toBeInTheDocument();
  });

  it('作废未填意见时不提交（依据必须留痕）', async () => {
    render(<LocationReviewPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    fireEvent.click(screen.getByText('作废'));
    expect(screen.getByTestId('review-modal-title')).toHaveTextContent('作废该次打卡');
    fireEvent.click(screen.getByTestId('modal-ok'));

    await waitFor(() => expect(attendanceApi.voidLocationReview).not.toHaveBeenCalled());
    expect(attendanceApi.approveLocationReview).not.toHaveBeenCalled();
  });

  it('填写作废意见后调用作废接口', async () => {
    render(<LocationReviewPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    fireEvent.click(screen.getByText('作废'));
    fireEvent.change(screen.getByTestId('review-note'), { target: { value: '实为代打卡' } });
    fireEvent.click(screen.getByTestId('modal-ok'));

    await waitFor(() =>
      expect(attendanceApi.voidLocationReview).toHaveBeenCalledWith(77, '实为代打卡'),
    );
  });

  it('认可不要求填意见，直接调用认可接口', async () => {
    render(<LocationReviewPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(2));

    fireEvent.click(screen.getByText('认可'));
    expect(screen.getByTestId('review-modal-title')).toHaveTextContent('认可该次打卡');
    fireEvent.click(screen.getByTestId('modal-ok'));

    await waitFor(() =>
      expect(attendanceApi.approveLocationReview).toHaveBeenCalledWith(77, undefined),
    );
  });
});

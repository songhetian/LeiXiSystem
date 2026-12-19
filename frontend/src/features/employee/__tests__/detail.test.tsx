import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import EmployeeDetailPage from '@/features/employee/pages/detail';
import { employeeApi } from '@/services/employee';
import { attendanceApi } from '@/services/attendance';
import { systemApi } from '@/services/system';
import { clearDataCache } from '@/hooks/use-cached-data';
import { clearDictCache } from '@/hooks/use-dict';
import { useAuthStore } from '@/store/auth';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useParams: () => ({ id: '1' }),
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
}));

jest.mock('@/services/employee', () => ({
  employeeApi: {
    getById: jest.fn(),
    update: jest.fn(),
    resign: jest.fn(),
    getTimeline: jest.fn(),
  },
}));

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    getMonthlyList: jest.fn(),
    getBalanceList: jest.fn(),
    getResignSettlement: jest.fn(),
    settleResignation: jest.fn(),
    getCompTimeBalance: jest.fn(),
    getBalanceChanges: jest.fn(),
    grantCompTime: jest.fn(),
    getAttendanceGroups: jest.fn(),
  },
}));

jest.mock('@/services/system', () => ({
  systemApi: { listDepartments: jest.fn(), listPositions: jest.fn() },
}));

jest.mock('@/store/auth', () => ({
  useAuthStore: jest.fn(),
}));
const mockUseAuthStore = useAuthStore as unknown as jest.Mock;

const mockEmployee = {
  id: 1,
  employeeNo: 'E001',
  name: '张三',
  status: 'active',
  departmentName: '技术部',
  positionName: '工程师',
  hireDate: '2024-01-15',
  phone: '13800138000',
  salary: '36000',
};

describe('EmployeeDetailPage 按钮级权限', () => {
  beforeEach(() => {
    clearDataCache();
    clearDictCache();
    jest.clearAllMocks();
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      isAuthenticated: true,
      user: { id: 1, username: 'admin', name: '系统管理员', permissions: ['employee:view', 'employee:manage'] },
    }); return typeof sel === 'function' ? sel(state) : state; });
    (employeeApi.getById as jest.Mock).mockResolvedValue({ code: 0, message: 'ok', data: mockEmployee });
    (attendanceApi.getMonthlyList as jest.Mock).mockResolvedValue({ code: 0, data: { list: [] } });
    (attendanceApi.getBalanceList as jest.Mock).mockResolvedValue({ code: 0, data: { list: [] } });
    (attendanceApi.getResignSettlement as jest.Mock).mockResolvedValue({
      code: 0,
      data: { settlement: null },
    });
    (attendanceApi.getCompTimeBalance as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        accruedHours: 16,
        usedHours: 8,
        balanceHours: 8,
        bySource: [
          { source: 'overtime', accruedDays: 2, usedDays: 1, balanceDays: 1 },
        ],
        overtimeRecords: [],
        leaveRecords: [],
      },
    });
    (attendanceApi.getAttendanceGroups as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [{ id: 1, name: '早班组' }], total: 1 },
    });
    (attendanceApi.getBalanceChanges as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        list: [
          {
            id: 1,
            employeeId: 1,
            changeType: 'adjustment',
            amount: 1,
            balanceBefore: 0,
            balanceAfter: 1,
            reason: '项目奖励',
            source: 'reward',
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        total: 1,
      },
    });
    (employeeApi.getTimeline as jest.Mock).mockResolvedValue({ code: 0, data: { list: [] } });
    (systemApi.listDepartments as jest.Mock).mockResolvedValue({ code: 0, data: [] });
    (systemApi.listPositions as jest.Mock).mockResolvedValue({ code: 0, data: [] });
  });

  it('有 employee:manage 时渲染编辑/办理离职按钮', async () => {
    render(<EmployeeDetailPage />);
    expect(await screen.findByRole('button', { name: '编辑' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '办理离职' })).toBeInTheDocument();
  });

  it('离职员工展示「剩余加班/调休结算」卡片与分来源明细（ADR-0044）', async () => {
    (employeeApi.getById as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { ...mockEmployee, status: 'resigned', resignDate: '2026-12-15' },
    });
    (attendanceApi.getResignSettlement as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        employee: { id: 1 },
        settlement: {
          id: 1,
          employeeId: 1,
          resignDate: '2026-12-15',
          settledAt: '2026-12-15T10:00:00.000Z',
          overtimePayHours: '4',
          cashoutDays: '2',
          cashoutAmount: '2000',
          clearedDays: '1',
          detail: {
            sources: [
              {
                source: 'overtime',
                accruedDays: 2,
                usedDays: 0,
                balanceDays: 2,
                cashable: true,
                cashoutDays: 2,
                cashoutAmount: 2000,
                clearedDays: 0,
              },
              {
                source: 'manual',
                accruedDays: 1,
                usedDays: 0,
                balanceDays: 1,
                cashable: false,
                cashoutDays: 0,
                cashoutAmount: 0,
                clearedDays: 1,
              },
            ],
          },
        },
      },
    });
    render(<EmployeeDetailPage />);
    expect(await screen.findByText('剩余加班/调休结算')).toBeInTheDocument();
    expect(await screen.findByText(/overtime：剩余 2 天/)).toBeInTheDocument();
    expect(await screen.findByText(/manual：剩余 1 天/)).toBeInTheDocument();
  });

  it('有 attendance:view 时展示「加班规则配置」快捷跳转并携带员工参数（ADR-0044）', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      isAuthenticated: true,
      user: {
        id: 1,
        username: 'admin',
        name: '系统管理员',
        permissions: ['employee:view', 'employee:manage', 'attendance:view'],
      },
    }); return typeof sel === 'function' ? sel(state) : state; });
    render(<EmployeeDetailPage />);
    const btn = await screen.findByRole('button', { name: '加班规则配置' });
    btn.click();
    expect(mockPush).toHaveBeenCalledWith('/attendance/settings?scope=employee&targetId=1');
  });

  it('有 attendance:manage 时展示调休余额/流水与发放调整入口（ADR-0044 优化）', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      isAuthenticated: true,
      user: {
        id: 1,
        username: 'admin',
        name: '系统管理员',
        permissions: ['employee:view', 'attendance:view', 'attendance:manage'],
      },
    }); return typeof sel === 'function' ? sel(state) : state; });
    render(<EmployeeDetailPage />);
    expect(await screen.findByText('调休余额与流水')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '发放/调整调休' })).toBeInTheDocument();
    expect(await screen.findByText(/加班转调休：1 天/)).toBeInTheDocument();
    expect(await screen.findByText(/项目奖励/)).toBeInTheDocument();
  });

  it('无 employee:manage 时编辑/办理离职按钮不渲染，详情仍可查看（员工查看自己不受影响）', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      isAuthenticated: true,
      user: { id: 2, username: 'staff', name: '王小明', permissions: ['employee:view'] },
    }); return typeof sel === 'function' ? sel(state) : state; });
    render(<EmployeeDetailPage />);
    // 详情内容正常展示（employee:view）
    expect(await screen.findByText('张三')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '办理离职' })).not.toBeInTheDocument();
  });
});

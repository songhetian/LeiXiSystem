import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import LocationsPage from '@/features/employee/pages/locations';
import { attendanceLocationApi, employeeApi } from '@/services/employee';
import { clearDataCache } from '@/hooks/use-cached-data';
import { useAuthStore } from '@/store/auth';

jest.mock('@/services/employee', () => ({
  attendanceLocationApi: {
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    stats: jest.fn(),
    assignEmployees: jest.fn(),
    placeSearch: jest.fn(),
  },
  employeeApi: { getOptions: jest.fn() },
}));

jest.mock('@/store/auth', () => ({
  useAuthStore: jest.fn(),
}));
const mockUseAuthStore = useAuthStore as unknown as jest.Mock;

/** 权限点挂在考勤模块：attendance:location:manage（对齐 backend seed.ts） */
const ADMIN_USER = {
  id: 1,
  username: 'admin',
  name: '系统管理员',
  permissions: ['attendance:view', 'attendance:location:manage'],
};
const STAFF_USER = {
  id: 2,
  username: 'staff',
  name: '王小明',
  permissions: [],
};

const mockLocations = [
  {
    id: 1,
    name: '总部大楼',
    address: '北京市朝阳区科技园区A座',
    latitude: 23.123456,
    longitude: 113.654321,
    radius: 100,
    workType: 'office',
    enabled: true,
    employeeCount: 1,
  },
];

describe('LocationsPage 按钮级权限', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({ isAuthenticated: true, user: ADMIN_USER }); return typeof sel === 'function' ? sel(state) : state; });
    (attendanceLocationApi.list as jest.Mock).mockResolvedValue({ code: 0, data: { list: mockLocations } });
    (attendanceLocationApi.stats as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        totalLocations: 1,
        totalEmployees: 2,
        assignedCount: 1,
        unassignedCount: 1,
        locations: [
          {
            ...mockLocations[0],
            employeeCount: 1,
            employees: [
              { id: 1, name: '张三', employeeNo: 'A0001', punchPolicy: 'office', departmentName: '研发部' },
            ],
          },
        ],
        unassignedEmployees: [
          { id: 2, name: '李四', employeeNo: 'A0002', punchPolicy: 'office', departmentName: '市场部' },
        ],
      },
    });
    (attendanceLocationApi.assignEmployees as jest.Mock).mockResolvedValue({ code: 0, data: { success: true, count: 1 } });
    (attendanceLocationApi.placeSearch as jest.Mock).mockResolvedValue({ code: 0, data: [] });
    (employeeApi.getOptions as jest.Mock).mockResolvedValue({
      code: 0,
      data: [
        { id: 1, name: '张三', employeeNo: 'A0001' },
        { id: 2, name: '李四', employeeNo: 'A0002' },
      ],
    });
  });

  it('有 attendance:location:manage 时渲染新建与行内编辑/启停/删除按钮', async () => {
    render(<LocationsPage />);
    expect(await screen.findByText('+ 新建定位')).toBeInTheDocument();
    expect(await screen.findByText('总部大楼')).toBeInTheDocument();
    expect(screen.getByText('编辑')).toBeInTheDocument();
    expect(screen.getByText('停用')).toBeInTheDocument();
    expect(screen.getByText('删除')).toBeInTheDocument();
  });

  it('无 attendance:location:manage 时写按钮不渲染，列表仍可查看', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({ isAuthenticated: true, user: STAFF_USER }); return typeof sel === 'function' ? sel(state) : state; });
    render(<LocationsPage />);
    await waitFor(() => expect(attendanceLocationApi.list).toHaveBeenCalled());
    expect(await screen.findByText('总部大楼')).toBeInTheDocument();
    expect(screen.queryByText('+ 新建定位')).not.toBeInTheDocument();
    expect(screen.queryByText('编辑')).not.toBeInTheDocument();
    expect(screen.queryByText('停用')).not.toBeInTheDocument();
    expect(screen.queryByText('删除')).not.toBeInTheDocument();
  });

  it('展示打卡点人数汇总，并可查看该打卡点具体员工', async () => {
    render(<LocationsPage />);
    expect(await screen.findByText('打卡点总数')).toBeInTheDocument();
    expect(screen.getByText('未分配员工')).toBeInTheDocument();
    expect(await screen.findByText('1 人')).toBeInTheDocument();

    fireEvent.click(screen.getByText('分配'));
    expect(await screen.findByText('打卡点人员 - 总部大楼')).toBeInTheDocument();
    expect(await screen.findByText('张三')).toBeInTheDocument();
    expect(screen.getByText('A0001')).toBeInTheDocument();
  });

  it('编辑弹窗支持高德搜索地点并回填地址与经纬度', async () => {
    (attendanceLocationApi.placeSearch as jest.Mock).mockResolvedValue({
      code: 0,
      data: [
        { name: '张江高科地铁站', address: '祖冲之路', city: '上海市', district: '浦东新区', latitude: 31.201234, longitude: 121.587654 },
      ],
    });
    render(<LocationsPage />);
    fireEvent.click(await screen.findByText('+ 新建定位'));
    const searchInput = await screen.findByPlaceholderText('输入公司/大厦/园区名称或地址，如：张江高科地铁站');
    fireEvent.change(searchInput, { target: { value: '张江高科' } });
    fireEvent.click(screen.getByText('搜索'));
    expect(await screen.findByText('张江高科地铁站')).toBeInTheDocument();
    fireEvent.click(screen.getByText('张江高科地铁站'));
    await waitFor(() => {
      expect(screen.getByDisplayValue('31.201234')).toBeInTheDocument();
      expect(screen.getByDisplayValue('121.587654')).toBeInTheDocument();
    });
    expect(attendanceLocationApi.placeSearch).toHaveBeenCalledWith('张江高科');
  });
});

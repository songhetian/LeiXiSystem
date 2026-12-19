import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import * as XLSX from 'xlsx';
import AttendanceDailyPage from '@/features/attendance/pages/daily';
import { attendanceApi } from '@/services/attendance';
import { exportToExcel } from '@/lib/excel';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('xlsx', () => ({
  read: jest.fn(),
  writeFile: jest.fn(),
  utils: {
    sheet_to_json: jest.fn(),
    aoa_to_sheet: jest.fn(() => ({})),
    book_new: jest.fn(() => ({})),
    book_append_sheet: jest.fn(),
  },
}));

// Modal.confirm 只截获入参：真实弹窗会渲染到独立 root，脱离 act 产生告警，
// 这里由用例显式调用 onOk 来断言「确认后才重算」
jest.mock('@arco-design/web-react', () => {
  const actual = jest.requireActual('@arco-design/web-react');
  const ModalComponent = ({ visible, title, children, onCancel }: any) =>
    visible ? (
      <div data-testid="arco-modal">
        <div data-testid="arco-modal-title">{title}</div>
        {children}
        <button type="button" data-testid="arco-modal-close" onClick={onCancel}>
          关闭
        </button>
      </div>
    ) : null;
  return {
    ...actual,
    Modal: Object.assign(ModalComponent, { confirm: jest.fn() }),
  };
});

jest.mock('@/services/attendance', () => ({
  attendanceApi: {
    getDailyList: jest.fn(),
    recalcDaily: jest.fn(),
    importPunchLogs: jest.fn(),
    adminModifyPunch: jest.fn(),
    listPunchModifications: jest.fn(),
    exportCompanyReport: jest.fn(),
  },
}));

jest.mock('@/components/ModalForm', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ visible, title, fields, initialValues = {}, onOk, onCancel }: any) => {
      const [values, setValues] = React.useState({} as Record<string, any>);
      React.useEffect(() => {
        if (visible) setValues(initialValues);
      }, [visible]);
      if (!visible) return null;
      return (
        <div data-testid="modal-form" data-title={title}>
          {fields.map((f: any) => (
            <div key={f.key} data-testid={`field-${f.key}`}>
              <span>{f.label}</span>
              <input
                data-testid={`input-${f.key}`}
                value={values[f.key] ?? ''}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            </div>
          ))}
          <button type="button" data-testid="modal-ok" onClick={() => onOk(values)}>
            确定
          </button>
          <button type="button" data-testid="modal-cancel" onClick={onCancel}>
            取消
          </button>
        </div>
      );
    },
  };
});

jest.mock('@/lib/excel', () => ({
  exportToExcel: jest.fn(() => true),
}));

jest.mock('@/hooks/use-departments', () => ({
  useDepartments: () => ({ departments: [], loading: false }),
}));

// 权限门：默认全放行，个别用例切到无权限
const mockCan = jest.fn((_code?: string) => true);
jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: (code?: string) => mockCan(code) }),
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ children }: any) => <div data-testid="page-container">{children}</div>,
}));

// ProTable 只保留搜索字段、toolbar 与单元格接缝：本页断言点是字段映射与打卡时间戳
jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ data, error, onRetry, toolbar = [], secondaryActions = [], columns = [], searchFields = [] }: any) => (
    <div data-testid="pro-table" data-error={error ?? ''} data-rows={data.length}>
      {error && onRetry && <button type="button" onClick={onRetry}>重试</button>}
      {searchFields.map((f: any) => (
        <span key={f.key} data-testid={`search-${f.key}`} data-type={f.type}>
          {f.label}
        </span>
      ))}
      {[...toolbar, ...secondaryActions].map((t: any) => (
        <button key={t.key} type="button" disabled={t.disabled} onClick={t.onClick}>
          {t.label}
        </button>
      ))}
      {data.map((row: any) => (
        <div key={row.id} data-testid="table-row">
          {columns.map((c: any) => (
            <span key={c.dataIndex} data-testid={`cell-${row.id}-${c.dataIndex}`}>
              {c.render ? c.render(row[c.dataIndex], row, 0) : row[c.dataIndex]}
            </span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

// 后端 GET /attendance/daily 返回 Prisma 原始行：employee / shift 是嵌套对象，
// 打卡时间是 firstPunch / lastPunch，没有 workHours 字段
const lateRow = {
  id: 1,
  employeeId: 1,
  workDate: '2026-10-27T00:00:00.000Z',
  shiftId: 1,
  // 2026-10-27T01:09:00Z = 北京时间 09:09
  firstPunch: '2026-10-27T01:09:00.000Z',
  // 2026-10-27T10:00:00Z = 北京时间 18:00
  lastPunch: '2026-10-27T10:00:00.000Z',
  lateMinutes: 9,
  earlyMinutes: 0,
  status: 'late',
  employee: { id: 1, employeeNo: 'E001', name: '张三', department: { id: 2, name: '研发部' } },
  shift: { id: 1, name: '标准班', startTime: '09:00', endTime: '18:00' },
};

describe('AttendanceDailyPage（考勤日报）', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    mockCan.mockReturnValue(true);
    (attendanceApi.getDailyList as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [lateRow], total: 1, page: 1, pageSize: 20 },
    });
    (attendanceApi.importPunchLogs as jest.Mock).mockResolvedValue({ code: 0, data: { imported: 1 } });
    (attendanceApi.recalcDaily as jest.Mock).mockResolvedValue({ code: 0, data: { count: 1, taskId: 8 } });
  });

  it('按后端真实字段渲染工号/姓名/部门/日期/班次/打卡时间', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    expect(screen.getByTestId('cell-1-employeeNo')).toHaveTextContent('E001');
    expect(screen.getByTestId('cell-1-employeeName')).toHaveTextContent('张三');
    expect(screen.getByTestId('cell-1-departmentName')).toHaveTextContent('研发部');
    expect(screen.getByTestId('cell-1-workDate')).toHaveTextContent('2026-10-27');
    expect(screen.getByTestId('cell-1-shiftName')).toHaveTextContent('标准班');
    // 打卡时间按北京时间只取时分，不能把 ISO 串直接摊在单元格里
    expect(screen.getByTestId('cell-1-firstPunch')).toHaveTextContent('09:09');
    expect(screen.getByTestId('cell-1-lastPunch')).toHaveTextContent('18:00');
  });

  it('迟到/早退按分钟口径展示，0 值显示 --；不再展示加班列（加班走申请，ADR-0041）', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    expect(screen.getByTestId('cell-1-lateMinutes')).toHaveTextContent('9');
    expect(screen.getByTestId('cell-1-earlyMinutes')).toHaveTextContent('--');
    expect(screen.queryByTestId('cell-1-overtimeMinutes')).toBeNull();
  });

  it('状态按后端枚举完整映射，late 展示「迟到」而非原始英文', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));
    expect(screen.getByTestId('cell-1-status')).toHaveTextContent('迟到');
  });

  it('筛选栏用员工选择器（后端只认 employeeId，工号文本会被忽略）', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByTestId('pro-table')).toBeInTheDocument());
    expect(screen.getByTestId('search-employeeId')).toHaveAttribute('data-type', 'employee');
  });

  it('导出会翻页取全量（后端 pageSize 上限 100，写 10000 会被静默截断成第一页）', async () => {
    // 150 条：按后端上限要分 2 页才能取完
    const rows = Array.from({ length: 150 }, (_, i) => ({
      ...lateRow,
      id: i + 1,
      employee: { ...lateRow.employee, employeeNo: `E${String(i + 1).padStart(3, '0')}` },
    }));
    (attendanceApi.getDailyList as jest.Mock).mockImplementation(({ page, pageSize }: any) => ({
      code: 0,
      data: {
        list: rows.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize),
        total: rows.length,
        page,
        pageSize,
      },
    }));

    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByTestId('pro-table')).toHaveAttribute('data-rows', '20'));

    fireEvent.click(screen.getByRole('button', { name: '导出 Excel' }));

    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    const [, , , exported] = (exportToExcel as jest.Mock).mock.calls[0];
    expect(exported).toHaveLength(150);
    // 每页请求都不超过后端上限
    const pages = (attendanceApi.getDailyList as jest.Mock).mock.calls
      .map((c) => c[0])
      .filter((p: any) => p.pageSize !== 20)
      .map((p: any) => p.page);
    expect(pages).toEqual([1, 2]);
  });

  it('导出时嵌套字段与状态文案都按列表口径输出', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByTestId('pro-table')).toHaveAttribute('data-rows', '1'));

    fireEvent.click(screen.getByRole('button', { name: '导出 Excel' }));

    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    const [, , columns] = (exportToExcel as jest.Mock).mock.calls[0];
    const byTitle = (title: string) => columns.find((c: any) => c.title === title);

    expect(byTitle('工号').value(lateRow)).toBe('E001');
    expect(byTitle('姓名').value(lateRow)).toBe('张三');
    expect(byTitle('部门').value(lateRow)).toBe('研发部');
    expect(byTitle('日期').value(lateRow)).toBe('2026-10-27');
    expect(byTitle('上班打卡').value(lateRow)).toBe('09:09');
    expect(byTitle('下班打卡').value(lateRow)).toBe('18:00');
    // 加班不再从打卡推算，导出列不再包含加班
    expect(byTitle('加班(小时)')).toBeUndefined();
    expect(byTitle('状态').value(lateRow)).toBe('迟到');
  });

  it('「重新计算」需二次确认，确认后按北京时间当月首末日重算', async () => {
    jest.useFakeTimers();
    // 2026-10-28T02:30:05Z = 北京时间 2026-10-28 10:30:05
    jest.setSystemTime(new Date('2026-10-28T02:30:05Z'));
    try {
      render(<AttendanceDailyPage />);
      await waitFor(() => expect(screen.getByRole('button', { name: '重新计算' })).toBeInTheDocument());

      fireEvent.click(screen.getByRole('button', { name: '重新计算' }));
      // 点开按钮只是弹确认框，不能已经开始重算（会覆盖当月已生成日报）
      expect(attendanceApi.recalcDaily).not.toHaveBeenCalled();

      const { Modal: MockedModal } = require('@arco-design/web-react');
      expect(MockedModal.confirm).toHaveBeenCalledTimes(1);
      const opts = (MockedModal.confirm as jest.Mock).mock.calls[0][0];
      // 确认文案必须写清重算范围与「覆盖」后果
      expect(opts.content).toContain('2026-10-01 ~ 2026-10-31');
      expect(opts.content).toContain('覆盖');

      await act(async () => {
        await opts.onOk();
      });

      expect(attendanceApi.recalcDaily).toHaveBeenCalledWith({
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      // 重算成功后刷新列表
      await waitFor(() => expect(attendanceApi.getDailyList).toHaveBeenCalledTimes(2));
    } finally {
      jest.useRealTimers();
    }
  });

  it('模拟打卡的打卡时间按北京时间拼装（不受宿主机时区影响）', async () => {
    jest.useFakeTimers();
    // 2026-10-28T02:30:05Z = 北京时间 2026-10-28 10:30:05
    jest.setSystemTime(new Date('2026-10-28T02:30:05Z'));

    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '模拟打卡' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '模拟打卡' }));

    await waitFor(() => expect(attendanceApi.importPunchLogs).toHaveBeenCalled());
    const csv = (attendanceApi.importPunchLogs as jest.Mock).mock.calls[0][0] as string;
    expect(csv).toContain('2026-10-28 10:30:05');
    // 打卡成功后会自动触发当月重算（避免测试结束时仍有挂起的 setState）
    await waitFor(() => expect(attendanceApi.recalcDaily).toHaveBeenCalled());

    jest.useRealTimers();
  });

  it('无 attendance:manage 时模拟打卡/重新计算/导入打卡不渲染，导出仍可见', async () => {
    mockCan.mockReturnValue(false);
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByTestId('pro-table')).toBeInTheDocument());

    // 按钮无权限不渲染（权限门），而非禁用
    expect(screen.queryByRole('button', { name: '模拟打卡' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新计算' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '导入打卡' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '下载模板' })).not.toBeInTheDocument();
    // 导出为查看类动作，不受考勤管理权限点限制
    expect(screen.getByRole('button', { name: '导出 Excel' })).toBeInTheDocument();
  });

  it('导入打卡 Excel：解析后调用导入接口（自动重算），成功后刷新日报列表', async () => {
    (XLSX.read as jest.Mock).mockReturnValue({ SheetNames: ['S'], Sheets: { S: {} } });
    (XLSX.utils.sheet_to_json as jest.Mock).mockReturnValue([
      { 工号: 'E001', 打卡时间: '2026-09-08 09:00:00', 设备号: 'IMPORT' },
      { 工号: 'E002', 打卡时间: '2026/09/08 18:00' },
    ]);
    (attendanceApi.importPunchLogs as jest.Mock).mockResolvedValue({
      code: 0,
      data: { count: 1, skipped: 1, startDate: '2026-09-08', endDate: '2026-09-08', recalculated: true },
    });

    const { container } = render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '导入打卡' })).toBeInTheDocument());

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    const file = new File(['x'], 'punch.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    // jsdom 未实现 Blob.arrayBuffer；文件内容由 xlsx mock 接管
    Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(new ArrayBuffer(0)) });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(attendanceApi.importPunchLogs).toHaveBeenCalledWith(
        '工号,打卡时间,设备号\nE001,2026-09-08 09:00:00,IMPORT\nE002,2026-09-08 18:00:00,IMPORT',
      ),
    );
    // 导入成功后自动重算已由后端完成，前端只需刷新当前日报列表
    await waitFor(() => expect(attendanceApi.getDailyList).toHaveBeenCalledTimes(2));
  });

  it('下载打卡导入模板：包含工号/打卡时间/设备号表头', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '下载模板' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '下载模板' }));

    await waitFor(() => {
      expect(XLSX.utils.aoa_to_sheet).toHaveBeenCalledWith(
        expect.arrayContaining([['工号', '打卡时间', '设备号']]),
      );
    });
    expect(XLSX.writeFile).toHaveBeenCalledWith(expect.anything(), '打卡记录导入模板.xlsx');
  });
});

describe('AttendanceDailyPage 错误态与重试', () => {
  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    mockCan.mockReturnValue(true);
    (attendanceApi.getDailyList as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [lateRow], total: 1, page: 1, pageSize: 20 },
    });
  });

  it('接口 reject 时展示错误信息，点击重试重新拉取成功', async () => {
    const user = userEvent.setup();
    (attendanceApi.getDailyList as jest.Mock).mockRejectedValueOnce(new Error('网络错误'));
    render(<AttendanceDailyPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '网络错误');
    });
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
      expect(screen.getAllByTestId('table-row').length).toBeGreaterThan(0);
    });
  });

  it('业务码非 0 时按错误态处理（不展示成「暂无日报数据」），重试可恢复', async () => {
    const user = userEvent.setup();
    (attendanceApi.getDailyList as jest.Mock).mockResolvedValueOnce({
      code: 500,
      message: '考勤日报读取失败',
      data: null,
    });
    render(<AttendanceDailyPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '考勤日报读取失败');
    });
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toHaveAttribute('data-error', '');
    });
  });
});

describe('AttendanceDailyPage 外勤时长 / 改卡 / 修改记录 / 公司报表', () => {
  const outingRow = {
    ...lateRow,
    outingMinutes: 90,
    tripMinutes: 120,
  };

  const modificationRow = {
    id: 1,
    employeeId: 1,
    employeeName: '张三',
    employeeNo: 'E001',
    workDate: '2026-10-27',
    punchType: 'out',
    newPunchTime: '18:30',
    result: 'outing',
    reason: '外出拜访客户',
    note: '客户现场',
    operatorName: '管理员',
    createdAt: '2026-10-28T02:00:00.000Z',
  };

  beforeEach(() => {
    clearDataCache();
    jest.clearAllMocks();
    mockCan.mockReturnValue(true);
    (attendanceApi.getDailyList as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [outingRow], total: 1, page: 1, pageSize: 20 },
    });
    (attendanceApi.adminModifyPunch as jest.Mock).mockResolvedValue({ code: 0, data: {} });
    (attendanceApi.listPunchModifications as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: [modificationRow], total: 1, page: 1, pageSize: 20 },
    });
    (attendanceApi.exportCompanyReport as jest.Mock).mockResolvedValue(new Blob(['xlsx']));
  });

  it('表格展示外出时长/出差时长（分钟换算小时），导出列包含两者', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    expect(screen.getByTestId('cell-1-outingMinutes')).toHaveTextContent('1.5h');
    expect(screen.getByTestId('cell-1-tripMinutes')).toHaveTextContent('2h');

    fireEvent.click(screen.getByRole('button', { name: '导出 Excel' }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    const [, , columns] = (exportToExcel as jest.Mock).mock.calls[0];
    const byTitle = (title: string) => columns.find((c: any) => c.title === title);
    expect(byTitle('外出时长(小时)').value(outingRow)).toBe(1.5);
    expect(byTitle('出差时长(小时)').value(outingRow)).toBe(2);
  });

  it('有 attendance:manage 时行内「修改打卡」弹窗提交改卡参数并刷新列表', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    fireEvent.click(screen.getByTestId('cell-1-actions').querySelector('button')!);
    expect(screen.getByTestId('modal-form')).toHaveAttribute('data-title', expect.stringContaining('修改打卡'));

    fireEvent.change(screen.getByTestId('input-punchType'), { target: { value: 'out' } });
    fireEvent.change(screen.getByTestId('input-newTime'), { target: { value: '18:30' } });
    fireEvent.change(screen.getByTestId('input-result'), { target: { value: 'outing' } });
    fireEvent.change(screen.getByTestId('input-reason'), { target: { value: '外出拜访客户' } });
    fireEvent.change(screen.getByTestId('input-note'), { target: { value: '客户现场' } });
    fireEvent.click(screen.getByTestId('modal-ok'));

    await waitFor(() =>
      expect(attendanceApi.adminModifyPunch).toHaveBeenCalledWith({
        employeeId: 1,
        workDate: '2026-10-27',
        punchType: 'out',
        newTime: '18:30',
        result: 'outing',
        reason: '外出拜访客户',
        note: '客户现场',
      }),
    );
    await waitFor(() => expect(attendanceApi.getDailyList).toHaveBeenCalledTimes(2));
  });

  it('无 attendance:manage 时不展示修改打卡操作列与修改记录入口', async () => {
    mockCan.mockReturnValue(false);
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    expect(screen.queryByTestId('cell-1-actions')).toBeNull();
    expect(screen.queryByRole('button', { name: '修改记录' })).toBeNull();
  });

  it('打开修改记录弹窗展示改卡留痕字段', async () => {
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '修改记录' }));
    await waitFor(() =>
      expect(attendanceApi.listPunchModifications).toHaveBeenCalledWith({ page: 1, pageSize: 20 }),
    );
    expect(await screen.findByTestId('arco-modal-title')).toHaveTextContent('打卡修改记录');
    const modal = screen.getByTestId('arco-modal');
    expect(await within(modal).findByText('张三（E001）')).toBeInTheDocument();
    expect(within(modal).getByText('2026-10-27')).toBeInTheDocument();
    expect(within(modal).getByText('下班')).toBeInTheDocument();
    expect(within(modal).getByText('18:30')).toBeInTheDocument();
    expect(within(modal).getByText('外出')).toBeInTheDocument();
    expect(within(modal).getByText('外出拜访客户')).toBeInTheDocument();
    expect(within(modal).getByText('客户现场')).toBeInTheDocument();
    expect(within(modal).getByText('管理员')).toBeInTheDocument();
    expect(within(modal).getByText('2026-10-28 10:00')).toBeInTheDocument();
  });

  it('修改记录弹窗：加载中/空/错误态', async () => {
    // 加载中
    let resolveFn: (value: any) => void;
    (attendanceApi.listPunchModifications as jest.Mock).mockImplementation(
      () => new Promise((resolve) => { resolveFn = resolve; }),
    );
    const { unmount } = render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '修改记录' }));
    expect(await screen.findByText('加载中...')).toBeInTheDocument();
    await act(async () => {
      resolveFn!({ code: 0, data: { list: [], total: 0, page: 1, pageSize: 20 } });
    });
    expect(await screen.findByText('暂无修改记录')).toBeInTheDocument();
    unmount();

    clearDataCache();
    // 错误态
    (attendanceApi.listPunchModifications as jest.Mock).mockRejectedValue(new Error('记录读取失败'));
    render(<AttendanceDailyPage />);
    await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '修改记录' }));
    expect(await screen.findByText('记录读取失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('按当前筛选日期范围与部门导出公司考勤报表（xlsx 下载）', async () => {
    window.history.replaceState(
      {},
      '',
      '/attendance/reports?startDate=2026-12-01&endDate=2026-12-18&departmentId=2',
    );
    const createSpy = jest.fn(() => 'blob:company-report');
    const revokeSpy = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: createSpy });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: revokeSpy });
    const originalCreate = document.createElement.bind(document);
    const anchors: HTMLAnchorElement[] = [];
    const createElementSpy = jest.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = originalCreate(tag);
      if (tag === 'a') {
        (el as HTMLAnchorElement).click = jest.fn();
        anchors.push(el as HTMLAnchorElement);
      }
      return el;
    }) as typeof document.createElement);

    try {
      render(<AttendanceDailyPage />);
      await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: '导出公司考勤报表' }));

      await waitFor(() =>
        expect(attendanceApi.exportCompanyReport).toHaveBeenCalledWith({
          startDate: '2026-12-01',
          endDate: '2026-12-18',
          departmentId: 2,
        }),
      );
      await waitFor(() => expect(createSpy).toHaveBeenCalled());
      expect(anchors[0].download).toBe('考勤报表_20261201-20261218.xlsx');
      expect(revokeSpy).toHaveBeenCalledWith('blob:company-report');
    } finally {
      createElementSpy.mockRestore();
    }
  });

  it('导出公司考勤报表失败时提示错误文案', async () => {
    const { Message } = jest.requireActual('@arco-design/web-react');
    const errorSpy = jest.spyOn(Message, 'error').mockImplementation(() => ({}) as any);
    (attendanceApi.exportCompanyReport as jest.Mock).mockRejectedValueOnce(new Error('导出失败'));
    try {
      render(<AttendanceDailyPage />);
      await waitFor(() => expect(screen.getAllByTestId('table-row')).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: '导出公司考勤报表' }));
      await waitFor(() => expect(errorSpy).toHaveBeenCalledWith('导出失败'));
    } finally {
      errorSpy.mockRestore();
    }
  });
});

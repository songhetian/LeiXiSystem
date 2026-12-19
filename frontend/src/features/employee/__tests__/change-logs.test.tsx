import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import EmployeeChangeLogsPage from '@/features/employee/pages/change-logs';
import { employeeApi } from '@/services/employee';
import { systemApi } from '@/services/system';
import { clearDataCache } from '@/hooks/use-cached-data';
import { clearDictCache } from '@/hooks/use-dict';
import { exportToExcel } from '@/lib/excel';

jest.mock('@/services/employee', () => ({
  employeeApi: {
    getChangeLogs: jest.fn(),
  },
}));

jest.mock('@/services/system', () => ({
  systemApi: {
    listDepartments: jest.fn(),
  },
}));

jest.mock('@/lib/excel', () => ({
  exportToExcel: jest.fn(),
}));

jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ breadcrumbs, title, children }: any) => (
    <div data-testid="page-container" data-breadcrumbs={JSON.stringify(breadcrumbs ?? null)}>
      {breadcrumbs && <div data-testid="page-breadcrumb">{breadcrumbs.join(' / ')}</div>}
      {children}
    </div>
  ),
}));

jest.mock('@/components/ProTable', () => ({
  __esModule: true,
  default: ({ columns, data, searchFields, searchInlineActions, searchColumn, toolbar, secondaryActions, pagination }: any) => (
    <div
      data-testid="pro-table"
      data-inline-actions={String(searchInlineActions)}
      data-search-column={String(searchColumn)}
    >
      {searchFields && (
        <div data-testid="search-area">
          {searchFields.map((f: any) => (
            <span key={f.key} data-testid={`search-${f.key}`}>{f.label}</span>
          ))}
        </div>
      )}
      {toolbar && (
        <div data-testid="toolbar">
          {toolbar.map((t: any) => (
            <button key={t.key} data-testid={`toolbar-${t.key}`} onClick={t.onClick}>{t.label}</button>
          ))}
        </div>
      )}
      {/* 次要操作（导出等）在真实 ProTable 里渲染于右侧工具区，testid 与主操作区分以便断言 */}
      {secondaryActions && (
        <div data-testid="secondary-actions">
          {secondaryActions.map((t: any) => (
            <button key={t.key} data-testid={`secondary-${t.key}`} onClick={t.onClick}>{t.label}</button>
          ))}
        </div>
      )}
      <table>
        <thead>
          <tr>
            {columns.map((c: any) => (
              <th key={c.dataIndex} data-testid={`col-${c.dataIndex}`}>{c.title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row: any) => (
            <tr key={row.id} data-testid="table-row">
              {columns.map((c: any) => (
                <td key={c.dataIndex} data-testid={`cell-${row.id}-${c.title}`}>
                  {c.render ? c.render(row[c.dataIndex], row) : row[c.dataIndex]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
}));

const mockRows = [
  {
    id: 1,
    employeeId: 3,
    field: 'resignReason',
    oldValue: null,
    newValue: '个人发展方向调整',
    changedBy: 1,
    changeType: 'resign',
    createdAt: '2026-08-27T10:00:00.000Z',
    employee: { id: 3, employeeNo: 'EMP0003', name: '王五', department: { id: 2, name: '产品部' } },
  },
];

describe('员工变动流水页', () => {
  beforeEach(() => {
    clearDataCache();
    clearDictCache();
    jest.clearAllMocks();
    (employeeApi.getChangeLogs as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { list: mockRows, total: 1, page: 1, pageSize: 20 },
    });
    (systemApi.listDepartments as jest.Mock).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: [
        { id: 1, name: '技术部' },
        { id: 2, name: '产品部' },
      ],
    });
  });

  it('不渲染顶部局部面包屑（顶部已有全局面包屑，与员工管理页一致）', async () => {
    render(<EmployeeChangeLogsPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toBeInTheDocument();
    });
    const container = screen.getByTestId('page-container');
    // PageContainer 未传入 breadcrumbs，避免出现重复面包屑
    expect(container.getAttribute('data-breadcrumbs')).toBe('null');
    expect(screen.queryByTestId('page-breadcrumb')).not.toBeInTheDocument();
  });

  it('搜索框对齐列表页规范：inline 操作 + 4 列布局', async () => {
    render(<EmployeeChangeLogsPage />);
    await waitFor(() => {
      expect(screen.getByTestId('pro-table')).toBeInTheDocument();
    });
    const table = screen.getByTestId('pro-table');
    expect(table.getAttribute('data-inline-actions')).toBe('true');
    expect(table.getAttribute('data-search-column')).toBe('4');
  });

  it('变动字段展示中文可读名（不暴露英文库字段名，如 resignReason）', async () => {
    render(<EmployeeChangeLogsPage />);
    await waitFor(() => {
      expect(screen.getByTestId('table-row')).toBeInTheDocument();
    });
    // 「变动字段」列：resignReason 应显示为「离职原因」
    expect(screen.getByTestId('cell-1-变动字段')).toHaveTextContent('离职原因');
  });

  it('导出会翻页取全量（后端 pageSize 上限 100，不静默只导第一页）', async () => {
    const user = userEvent.setup();
    // 150 条流水：按后端上限需分 2 页才能取全
    const rows = Array.from({ length: 150 }, (_, i) => ({ ...mockRows[0], id: i + 1 }));
    (employeeApi.getChangeLogs as jest.Mock).mockImplementation(({ page, pageSize }: any) =>
      Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: rows.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize),
          total: rows.length,
          page,
          pageSize,
        },
      }),
    );

    render(<EmployeeChangeLogsPage />);
    await waitFor(() => {
      expect(screen.getByTestId('secondary-export')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('secondary-export'));

    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    const exported = (exportToExcel as jest.Mock).mock.calls[0][3];
    expect(exported).toHaveLength(150);
    const pages = (employeeApi.getChangeLogs as jest.Mock).mock.calls
      .map((c: any[]) => c[0])
      .filter((p: any) => p.pageSize !== 20)
      .map((p: any) => p.page);
    expect(pages).toEqual([1, 2]);
  });

  it('变动时间按北京时间格式化，不泄漏 UTC 原始串', async () => {
    render(<EmployeeChangeLogsPage />);
    await waitFor(() => {
      expect(screen.getByTestId('table-row')).toBeInTheDocument();
    });
    // mockRows[0].createdAt = '2026-08-27T10:00:00.000Z' → 北京时间 2026-08-27 18:00
    expect(screen.getByTestId('cell-1-变动时间')).toHaveTextContent('2026-08-27 18:00');
    expect(screen.queryByText(/2026-08-27T10:00:00/)).toBeNull();
  });
});
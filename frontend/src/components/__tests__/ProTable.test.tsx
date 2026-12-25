import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import ProTable from '@/components/ProTable';
import type { SearchFieldConfig } from '@/components/SearchForm';
import { Message } from '@arco-design/web-react';

jest.mock('@/components/SearchForm', () => ({
  __esModule: true,
  default: ({ fields, onSearch, onReset, initialValues }: any) => (
    <div data-testid="search-form" data-initial={JSON.stringify(initialValues ?? {})}>
      {fields.map((f: any) => (
        <span key={f.key} data-testid={`search-field-${f.key}`}>{f.label}</span>
      ))}
      <button data-testid="search-btn" onClick={() => onSearch({})}>查询</button>
      <button data-testid="reset-btn" onClick={() => onReset?.()}>重置</button>
    </div>
  ),
}));

jest.mock('@arco-design/web-react', () => {
  const Table = ({ columns, data, loading, pagination, scroll, onRow }: any) => {
    const onPageChange = pagination?.onChange;
    const current = pagination?.current || 1;
    const pageSize = pagination?.pageSize || 10;

    return (
    <div data-testid="table" data-loading={loading} data-scroll-x={String(scroll?.x)}>
      <table>
        <thead>
          <tr>
            {columns.map((col: any) => (
              <th key={col.dataIndex} data-testid={`col-${col.dataIndex}`}>{col.title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row: any, idx: number) => (
            // 忠实模拟 Arco Table：把 onRow(record, index) 的返回值挂到 <tr> 上
            <tr key={idx} data-testid="table-row" {...(onRow ? onRow(row, idx) : {})}>
              {columns.map((col: any) => (
                <td key={col.dataIndex}>
                  {col.render ? col.render(row[col.dataIndex], row, idx) : row[col.dataIndex]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {pagination && pagination !== false && (
        <div data-testid="pagination">
          <button data-testid="page-prev" onClick={() => onPageChange?.(current - 1, pageSize)}>上一页</button>
          <span data-testid="page-current">{current}</span>
          <span data-testid="page-total">{pagination.total}</span>
          <button data-testid="page-next" onClick={() => onPageChange?.(current + 1, pageSize)}>下一页</button>
        </div>
      )}
    </div>
  );
  };

  const Button = ({ children, onClick, type }: any) => (
    <button type="button" data-testid={`btn-${children}`} onClick={onClick}>
      {children}
    </button>
  );

  const Card = ({ children }: any) => <div data-testid="card">{children}</div>;
  const Space = ({ children }: any) => <div data-testid="space">{children}</div>;
  // ProTable 还用到这些组件：缺桩会让 React 报 "type is invalid" 噪声，掩盖真实告警
  const Empty = ({ description }: any) => <div data-testid="empty">{description}</div>;
  const Popover = ({ children, content }: any) => (
    <div data-testid="popover">
      {children}
      {content}
    </div>
  );
  const Checkbox = ({ children, checked, onChange }: any) => (
    <label>
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange?.(e.target.checked)} />
      {children}
    </label>
  );
  const Select = ({ children, value, onChange, options }: any) => (
    <select value={value} onChange={(e) => onChange?.(e.target.value)}>
      {children ??
        (options ?? []).map((o: any) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
    </select>
  );
  // Arco Skeleton：首屏骨架行用，用 data-testid 计数
  const Skeleton = ({ text }: any) => (
    <span data-testid="skeleton" data-width={text?.width} />
  );

  const Result = ({ status, title, subTitle, extra }: any) => (
    <div data-testid="result" data-status={status}>
      <div>{title}</div>
      <div>{subTitle}</div>
      {extra}
    </div>
  );
  const Message = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
  };

  return { Table, Button, Card, Space, Empty, Popover, Checkbox, Select, Skeleton, Result, Message };
});

const mockColumns = [
  { title: '工号', dataIndex: 'employeeNo' },
  { title: '姓名', dataIndex: 'name' },
  { title: '部门', dataIndex: 'department' },
];

const mockData = [
  { id: 1, employeeNo: 'E001', name: '张三', department: '技术部' },
  { id: 2, employeeNo: 'E002', name: '李四', department: '产品部' },
];

const mockSearchFields: SearchFieldConfig[] = [
  { key: 'name', label: '姓名', type: 'input' },
];

describe('ProTable', () => {
  describe('正常用例', () => {
    it('renders table with columns and data', () => {
      render(<ProTable columns={mockColumns} data={mockData} rowKey="id" />);
      expect(screen.getByTestId('table')).toBeInTheDocument();
      expect(screen.getByTestId('col-employeeNo')).toHaveTextContent('工号');
      expect(screen.getAllByTestId('table-row')).toHaveLength(2);
    });

    it('renders search form when searchFields provided', () => {
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          searchFields={mockSearchFields}
          onSearch={() => {}}
        />,
      );
      expect(screen.getByTestId('search-form')).toBeInTheDocument();
      expect(screen.getByTestId('search-field-name')).toBeInTheDocument();
    });

    it('把 searchInitialValues 透传给搜索表单（默认筛选条件必须在界面上可见）', () => {
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          searchFields={mockSearchFields}
          searchInitialValues={{ month: '2026-11' }}
          onSearch={() => {}}
        />,
      );
      expect(screen.getByTestId('search-form')).toHaveAttribute(
        'data-initial',
        JSON.stringify({ month: '2026-11' }),
      );
    });

    it('renders toolbar actions when provided', () => {
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          toolbar={[
            { key: 'add', label: '新增', onClick: jest.fn() },
          ]}
        />,
      );
      expect(screen.getByTestId('btn-新增')).toBeInTheDocument();
    });

    it('calls toolbar action onClick when button clicked', async () => {
      const user = userEvent.setup();
      const onAdd = jest.fn();
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          toolbar={[{ key: 'add', label: '新增', onClick: onAdd }]}
        />,
      );
      await user.click(screen.getByTestId('btn-新增'));
      expect(onAdd).toHaveBeenCalled();
    });

    it('首屏加载（无数据）渲染骨架行，不再渲染空表', () => {
      render(
        <ProTable columns={mockColumns} data={[]} rowKey="id" loading={true} />,
      );
      expect(screen.queryByTestId('table')).not.toBeInTheDocument();
      expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    });

    it('已有数据时加载沿用表格 loading（翻页不闪骨架）', () => {
      render(
        <ProTable columns={mockColumns} data={mockData} rowKey="id" loading={true} />,
      );
      expect(screen.getByTestId('table')).toHaveAttribute('data-loading', 'true');
      expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument();
    });
  });

  describe('分页', () => {
    it('renders pagination with total and current page', () => {
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          pagination={{ current: 1, pageSize: 10, total: 100 }}
        />,
      );
      expect(screen.getByTestId('pagination')).toBeInTheDocument();
      expect(screen.getByTestId('page-current')).toHaveTextContent('1');
      expect(screen.getByTestId('page-total')).toHaveTextContent('100');
    });

    it('calls onPageChange when page changes', async () => {
      const user = userEvent.setup();
      const onPageChange = jest.fn();
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          pagination={{ current: 2, pageSize: 10, total: 100 }}
          onPageChange={onPageChange}
        />,
      );
      await user.click(screen.getByTestId('page-next'));
      expect(onPageChange).toHaveBeenCalled();
    });

    it('does not render pagination when pagination is false', () => {
      render(
        <ProTable columns={mockColumns} data={mockData} rowKey="id" pagination={false} />,
      );
      expect(screen.queryByTestId('pagination')).not.toBeInTheDocument();
    });
  });

  describe('边界用例', () => {
    it('renders empty table when data is empty', () => {
      render(<ProTable columns={mockColumns} data={[]} rowKey="id" />);
      expect(screen.getByTestId('table')).toBeInTheDocument();
      expect(screen.queryAllByTestId('table-row')).toHaveLength(0);
    });

    it('works without searchFields', () => {
      render(<ProTable columns={mockColumns} data={mockData} rowKey="id" />);
      expect(screen.queryByTestId('search-form')).not.toBeInTheDocument();
    });

    it('works without toolbar', () => {
      render(<ProTable columns={mockColumns} data={mockData} rowKey="id" />);
      expect(screen.getByTestId('table')).toBeInTheDocument();
    });
  });

  describe('结构验证', () => {
    it('表格开启横向内容滚动（scroll.x=true），避免中文列被压缩逐字换行成竖向排列', () => {
      render(<ProTable columns={mockColumns} data={mockData} rowKey="id" />);
      expect(screen.getByTestId('table')).toHaveAttribute('data-scroll-x', 'true');
    });
    it('search area above table', () => {
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          searchFields={mockSearchFields}
          onSearch={() => {}}
        />,
      );
      const search = screen.getByTestId('search-form');
      const table = screen.getByTestId('table');
      expect(search.compareDocumentPosition(table)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  describe('空页自动回跳', () => {
    it('当前页越界时，自动跳转到最后有效页', () => {
      const onPageChange = jest.fn();
      render(
        <ProTable
          columns={mockColumns}
          data={[]}
          rowKey="id"
          pagination={{ current: 5, pageSize: 10, total: 25 }}
          onPageChange={onPageChange}
        />,
      );
      // 5 页 * 10 = 50 > 25，越界。最后有效页是 ceil(25/10) = 3
      expect(onPageChange).toHaveBeenCalledWith(3, 10);
    });

    it('当前页有效时，不触发跳转', () => {
      const onPageChange = jest.fn();
      render(
        <ProTable
          columns={mockColumns}
          data={mockData}
          rowKey="id"
          pagination={{ current: 2, pageSize: 10, total: 25 }}
          onPageChange={onPageChange}
        />,
      );
      expect(onPageChange).not.toHaveBeenCalled();
    });

    it('total 未知时，不自动跳转', () => {
      const onPageChange = jest.fn();
      render(
        <ProTable
          columns={mockColumns}
          data={[]}
          rowKey="id"
          pagination={{ current: 5, pageSize: 10 }}
          onPageChange={onPageChange}
        />,
      );
      expect(onPageChange).not.toHaveBeenCalled();
    });
  });
});

describe('ProTable 行的键盘可达性（WCAG SC 2.1.1 / 2.4.3）', () => {
  const rows = [
    { id: 1, name: '张三' },
    { id: 2, name: '李四' },
    { id: 3, name: '王五' },
  ];
  const cols = [
    { title: '姓名', dataIndex: 'name' },
  ];

  it('未传 onRowClick 时行不可聚焦（不污染 Tab 序列）', () => {
    render(<ProTable columns={cols} data={rows} rowKey="id" />);
    for (const tr of screen.getAllByTestId('table-row')) {
      expect(tr).not.toHaveAttribute('tabindex');
    }
    expect(screen.queryByText(/按回车键/)).not.toBeInTheDocument();
  });

  it('传 onRowClick 时整张表只有一行进入 Tab 序列（roving tabindex）', () => {
    render(<ProTable columns={cols} data={rows} rowKey="id" onRowClick={() => {}} />);
    const trs = screen.getAllByTestId('table-row');
    expect(trs.filter((tr) => tr.getAttribute('tabindex') === '0')).toHaveLength(1);
    expect(trs.filter((tr) => tr.getAttribute('tabindex') === '-1')).toHaveLength(2);
  });

  it('Enter / Space 触发 onRowClick，方向键在行间移动焦点', async () => {
    const user = userEvent.setup();
    const onRowClick = jest.fn();
    render(<ProTable columns={cols} data={rows} rowKey="id" onRowClick={onRowClick} />);
    const trs = screen.getAllByTestId('table-row');

    trs[0].focus();
    expect(document.activeElement).toBe(trs[0]);

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(trs[1]);

    await user.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);

    await user.keyboard(' ');
    expect(onRowClick).toHaveBeenCalledTimes(2);

    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(trs[0]);
  });

  it('为键盘用户提供屏读可及的「回车打开」提示', () => {
    render(<ProTable columns={cols} data={rows} rowKey="id" onRowClick={() => {}} />);
    expect(screen.getByText(/按回车键或空格键打开详情/)).toHaveClass('lx-sr-only');
  });
});

describe('ProTable 错误态 / 导出 / 极限分页', () => {
  const cols = [
    { title: '姓名', dataIndex: 'name' },
    { title: '金额', dataIndex: 'amount' },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('错误态展示加载失败与重试按钮，点击触发 onRetry；优先于首屏骨架', () => {
    const onRetry = jest.fn();
    render(
      <ProTable
        columns={cols}
        data={[]}
        rowKey="id"
        loading={true}
        error="列表读取失败"
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText('加载失败')).toBeInTheDocument();
    expect(screen.getByText('列表读取失败')).toBeInTheDocument();
    expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument();
    expect(screen.queryByTestId('table')).not.toBeInTheDocument();
    screen.getByRole('button', { name: '重试' }).click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('无 onRetry 时错误态不渲染重试按钮', () => {
    render(<ProTable columns={cols} data={[]} rowKey="id" error="出错" />);
    expect(screen.getByText('加载失败')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('total=0 且当前页 >1 时自动回到第 1 页', () => {
    const onPageChange = jest.fn();
    render(
      <ProTable
        columns={cols}
        data={[]}
        rowKey="id"
        pagination={{ current: 3, pageSize: 10, total: 0 }}
        onPageChange={onPageChange}
      />,
    );
    expect(onPageChange).toHaveBeenCalledWith(1, 10);
  });

  it('大数据量（500 行）正常渲染不崩溃', () => {
    const bigData = Array.from({ length: 500 }, (_, i) => ({
      id: i,
      name: `员工${i}`,
      amount: i * 10,
    }));
    render(<ProTable columns={cols} data={bigData} rowKey="id" />);
    expect(screen.getAllByTestId('table-row')).toHaveLength(500);
  });

  it('传 onExport 时点击导出只回调当前页数据', async () => {
    const user = userEvent.setup();
    const onExport = jest.fn();
    render(
      <ProTable
        columns={cols}
        data={[{ id: 1, name: '张三', amount: 100 }]}
        rowKey="id"
        showExport
        onExport={onExport}
      />,
    );
    await user.click(screen.getByTestId('btn-导出 CSV'));
    expect(onExport).toHaveBeenCalledWith([{ id: 1, name: '张三', amount: 100 }]);
  });

  it('传 onExportAll 时等待全量数据并生成 CSV（含 BOM 与公式注入转义）', async () => {
    const user = userEvent.setup();
    const createSpy = jest.fn((_blob: Blob) => 'blob:csv');
    const revokeSpy = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: createSpy });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: revokeSpy });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const onExportAll = jest.fn().mockResolvedValue([
      { id: 1, name: '=cmd|"/c calc"!A1', amount: 100 },
      { id: 2, name: '李四, "特殊"', amount: 200 },
    ]);
    try {
      render(
        <ProTable
          columns={cols}
          data={[]}
          rowKey="id"
          showExport
          exportFilename="员工.csv"
          onExportAll={onExportAll}
        />,
      );
      await user.click(screen.getByTestId('btn-导出 CSV'));
      expect(onExportAll).toHaveBeenCalledTimes(1);
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith('blob:csv');
      const blob = createSpy.mock.calls[0][0] as Blob;
      const text = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob);
      });
      // FileReader.readAsText 会按规范剥掉 UTF-8 BOM，这里断言水印说明、表头与内容
      expect(text.split('\n')[0]).toContain('内部资料｜导出人：');
      expect(text.split('\n')[1]).toBe('姓名,金额');
      // 含双引号的值会按 CSV 规则整体加引号并把内部引号翻倍
      expect(text).toContain(`'=cmd|""/c calc""!A1`);
      expect(text).toContain('"李四, ""特殊"""');
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('onExportAll 失败时提示错误且不下载文件、按钮恢复可用', async () => {
    const user = userEvent.setup();
    const createSpy = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: createSpy });
    const onExportAll = jest.fn().mockRejectedValue(new Error('全量导出失败'));
    render(
      <ProTable columns={cols} data={[]} rowKey="id" showExport onExportAll={onExportAll} />,
    );
    await user.click(screen.getByTestId('btn-导出 CSV'));
    expect(Message.error).toHaveBeenCalledWith('全量导出失败');
    expect(createSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('btn-导出 CSV')).toBeInTheDocument();
  });

  it('导出空数据时仍输出表头，不抛错', async () => {
    const user = userEvent.setup();
    const createSpy = jest.fn((_blob: Blob) => 'blob:empty');
    Object.defineProperty(URL, 'createObjectURL', { writable: true, value: createSpy });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: jest.fn() });
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      render(<ProTable columns={cols} data={[]} rowKey="id" showExport />);
      await user.click(screen.getByTestId('btn-导出 CSV'));
      const blob = createSpy.mock.calls[0][0] as Blob;
      const text = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob);
      });
      const lines = text.split('\n');
      expect(lines[0]).toContain('内部资料｜导出人：');
      expect(lines[1]).toBe('姓名,金额');
      expect(lines).toHaveLength(2);
    } finally {
      clickSpy.mockRestore();
    }
  });
});

describe('ProTable 次要操作收纳', () => {
  it('次要操作超过 3 个时，前 3 个直接展示，其余收进「更多」', () => {
    const secondaryActions = Array.from({ length: 6 }).map((_, i) => ({
      key: `a${i + 1}`,
      label: `次要操作${i + 1}`,
      onClick: jest.fn(),
    }));
    render(
      <ProTable
        columns={mockColumns}
        data={mockData}
        rowKey="id"
        secondaryActions={secondaryActions}
      />,
    );
    expect(screen.getByTestId('btn-次要操作1')).toBeInTheDocument();
    expect(screen.getByTestId('btn-次要操作3')).toBeInTheDocument();
    expect(screen.queryByTestId('btn-次要操作4')).not.toBeInTheDocument();
    expect(screen.getByText('更多')).toBeInTheDocument();
    expect(screen.getByText('次要操作4')).toBeInTheDocument();
    expect(screen.getByText('次要操作6')).toBeInTheDocument();
  });
});

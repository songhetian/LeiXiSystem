import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import EmployeeSelect from '@/components/EmployeeSelect';
import { employeeApi } from '@/services/employee';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/employee', () => ({
  employeeApi: { getList: jest.fn() },
}));

// 用轻量 Select 桩驱动交互：暴露 onSearch / onChange，便于覆盖清空、多选与卸载清理
jest.mock('@arco-design/web-react', () => {
  const React = require('react');
  const Select = (props: any) => {
    const { value, onChange, onSearch, mode, notFoundContent, children } = props;
    return (
      <div data-testid="select" data-mode={mode || 'single'} data-value={JSON.stringify(value ?? null)}>
        <input
          data-testid="select-search"
          onChange={(e) => onSearch?.(e.target.value)}
        />
        <button data-testid="clear" onClick={() => onChange?.(mode === 'multiple' ? [] : undefined)}>
          清空
        </button>
        <button
          data-testid="pick-1"
          onClick={() => onChange?.(mode === 'multiple' ? [1] : 1)}
        >
          选张三
        </button>
        <button
          data-testid="pick-2"
          onClick={() => onChange?.(mode === 'multiple' ? [1, 2] : 2)}
        >
          选李四
        </button>
        <div data-testid="options">{children}</div>
        <div data-testid="not-found">{notFoundContent}</div>
      </div>
    );
  };
  Select.Option = ({ children, value }: any) => (
    <span data-testid={`option-${value}`}>{children}</span>
  );
  return { Select };
});

const employees = [
  { id: 1, employeeNo: 'E001', name: '张三', departmentName: '研发部' },
  { id: 2, employeeNo: 'E002', name: '李四', departmentName: '产品部' },
];

describe('EmployeeSelect — 远程搜索 / 清空 / 多选', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearDataCache();
    (employeeApi.getList as jest.Mock).mockResolvedValue({
      code: 0,
      data: { list: employees, total: 2, page: 1, pageSize: 50 },
    });
  });

  it('单选选中员工时回传 id 与完整员工对象', async () => {
    const onChange = jest.fn();
    render(<EmployeeSelect value={undefined} onChange={onChange} />);
    await waitFor(() => expect(screen.getByTestId('option-1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('pick-1'));
    expect(onChange).toHaveBeenCalledWith(1, employees[0]);
  });

  it('清空（allowClear）回传 undefined 与 undefined 员工', async () => {
    const onChange = jest.fn();
    render(<EmployeeSelect value={1} onChange={onChange} />);
    await waitFor(() => expect(screen.getByTestId('option-1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('clear'));
    expect(onChange).toHaveBeenCalledWith(undefined, undefined);
  });

  it('多选模式回传 id 数组与对应员工数组', async () => {
    const onChange = jest.fn();
    render(<EmployeeSelect mode="multiple" value={[]} onChange={onChange} />);
    await waitFor(() => expect(screen.getByTestId('option-1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('pick-2'));
    expect(onChange).toHaveBeenCalledWith([1, 2], employees);
    expect(screen.getByTestId('select')).toHaveAttribute('data-mode', 'multiple');
  });

  it('搜索防抖 300ms：连续输入只按最后一次关键词请求', async () => {
    jest.useFakeTimers();
    try {
      render(<EmployeeSelect />);
      await act(async () => {});
      expect(employeeApi.getList).toHaveBeenCalledTimes(1);

      const input = screen.getByTestId('select-search');
      fireEvent.change(input, { target: { value: '张' } });
      fireEvent.change(input, { target: { value: '张三' } });
      await act(async () => {
        jest.advanceTimersByTime(300);
      });

      expect(employeeApi.getList).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: '张三' }),
      );
      expect(employeeApi.getList).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('卸载时清理在途防抖定时器，不再触发搜索请求', async () => {
    jest.useFakeTimers();
    try {
      const { unmount } = render(<EmployeeSelect />);
      await act(async () => {});
      expect(employeeApi.getList).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByTestId('select-search'), { target: { value: '张' } });
      unmount();
      await act(async () => {
        jest.advanceTimersByTime(500);
      });
      expect(employeeApi.getList).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { PermissionGate } from '@/components/PermissionGate';

const mockCan = jest.fn();

jest.mock('@/hooks/use-permission', () => ({
  usePermission: () => ({ can: mockCan }),
}));

describe('PermissionGate', () => {
  beforeEach(() => {
    mockCan.mockReset();
  });

  it('有权限时渲染 children', () => {
    mockCan.mockReturnValue(true);
    render(
      <PermissionGate code="payroll:view">
        <button>查看工资条</button>
      </PermissionGate>,
    );
    expect(screen.getByRole('button', { name: '查看工资条' })).toBeInTheDocument();
    expect(mockCan).toHaveBeenCalledWith('payroll:view');
  });

  it('无权限时默认渲染空（不渲染 children）', () => {
    mockCan.mockReturnValue(false);
    render(
      <PermissionGate code="payroll:view">
        <button>查看工资条</button>
      </PermissionGate>,
    );
    expect(screen.queryByRole('button', { name: '查看工资条' })).not.toBeInTheDocument();
  });

  it('无权限时渲染 fallback', () => {
    mockCan.mockReturnValue(false);
    render(
      <PermissionGate code="system:log:view" fallback={<span>无权查看</span>}>
        <span>日志内容</span>
      </PermissionGate>,
    );
    expect(screen.getByText('无权查看')).toBeInTheDocument();
    expect(screen.queryByText('日志内容')).not.toBeInTheDocument();
  });
});

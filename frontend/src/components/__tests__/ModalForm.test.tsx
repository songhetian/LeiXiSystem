import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { Message } from '@arco-design/web-react';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';

jest.mock('@arco-design/web-react', () => {
  const React = require('react');
  const Modal = ({ visible, title, onCancel, confirmLoading, onOk, okText, cancelText, children }: any) => {
    if (!visible) return null;
    return (
      <div role="dialog" data-testid="modal" data-confirm-loading={confirmLoading}>
        <div data-testid="modal-title">{title}</div>
        <div data-testid="modal-content">{children}</div>
        <button data-testid="btn-cancel" onClick={onCancel}>{cancelText || '取消'}</button>
        <button data-testid="btn-ok" onClick={onOk} disabled={confirmLoading}>
          {confirmLoading ? '加载中...' : (okText || '确定')}
        </button>
      </div>
    );
  };

  const Form = ({ children, onSubmit }: any) => (
    <form data-testid="modal-form" onSubmit={(e: React.FormEvent) => { e.preventDefault(); onSubmit?.(); }}>
      {children}
    </form>
  );
  // ModalForm 源码刻意不向 FormItem 传 `field`（真实 Arco 会用空 store 覆盖受控 value，
  // 导致回显为空）；测试锚点改从子控件 id 派生（renderField 已为输入控件设 id=field.key）。
  Form.Item = ({ label, children, help, error }: any) => {
    const field = children?.props?.id;
    return (
      <div data-testid={`form-item-${field}`}>
        {label && <label htmlFor={field}>{label}</label>}
        {children}
        {(help || error) && (
          <div role="alert" data-testid={`field-error-${field}`}>{help || error}</div>
        )}
      </div>
    );
  };

  const Input: any = React.forwardRef(
    ({ value, onChange, placeholder, id }: any, ref: any) => (
      <input
        ref={ref}
        type="text"
        id={id}
        data-testid={`input-${id || 'default'}`}
        value={value || ''}
        placeholder={placeholder}
        onChange={(e) => onChange?.(e.target.value)}
      />
    ),
  );

  // renderField 的 textarea 分支走 Input.TextArea；测试里用真 <textarea>，
  // keydown 冒泡到弹窗内容层，正好用来断言「textarea 回车不提交」。
  Input.TextArea = React.forwardRef(
    ({ value, onChange, placeholder, id }: any, ref: any) => (
      <textarea
        ref={ref}
        id={id}
        data-testid={`textarea-${id || 'default'}`}
        value={value || ''}
        placeholder={placeholder}
        onChange={(e) => onChange?.(e.target.value)}
      />
    ),
  );

  const Select = ({ value, onChange, placeholder, id, options = [] }: any) => (
    <select
      data-testid={`select-${id || 'default'}`}
      id={id}
      value={value || ''}
      onChange={(e) => onChange?.(e.target.value)}
    >
      <option value="">{placeholder || '请选择'}</option>
      {options.map((opt: any) => (
        <option key={opt.value} value={opt.value}>{opt.label}</option>
      ))}
    </select>
  );

  const DatePicker = ({ value, onChange, placeholder, id }: any) => (
    <input
      type="text"
      data-testid={`datepicker-${id || 'default'}`}
      value={value || ''}
      placeholder={placeholder || '请选择日期'}
      onChange={(e) => onChange?.(e.target.value)}
    />
  );

  const Message = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
  };

  return { Modal, Form, Input, Select, DatePicker, Message };
});

const mockFields: FormFieldConfig[] = [
  { key: 'name', label: '姓名', type: 'input', required: true },
  { key: 'departmentId', label: '部门', type: 'select', options: [
    { value: 1, label: '技术部' },
    { value: 2, label: '产品部' },
  ]},
];

// 稳定的初始值引用：ModalForm 的 useEffect 依赖 initialValues，
// 若不传则默认 {} 每次渲染生成新引用，输入触发 re-render 时会引发无限循环。
// 传入此稳定引用可避免该问题（仅测试需要，源码不可改）。
const stableInitialValues: Record<string, any> = {};

describe('ModalForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('正常用例', () => {
    it('renders modal when visible is true', () => {
      render(
        <ModalForm
          visible={true}
          title="新增员工"
          fields={mockFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByTestId('modal-title')).toHaveTextContent('新增员工');
    });

    it('does not render modal when visible is false', () => {
      render(
        <ModalForm
          visible={false}
          title="新增员工"
          fields={mockFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('renders form fields inside modal', () => {
      render(
        <ModalForm
          visible={true}
          title="新增员工"
          fields={mockFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('form-item-name')).toBeInTheDocument();
      expect(screen.getByTestId('form-item-departmentId')).toBeInTheDocument();
    });

    it('calls onOk with form values when confirm button clicked', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      // name 为必填字段，先填写后再提交
      await user.type(screen.getByTestId('input-name'), '张三');
      await user.click(screen.getByTestId('btn-ok'));
      expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ name: '张三' }));
    });

    it('calls onCancel when cancel button clicked', async () => {
      const user = userEvent.setup();
      const onCancel = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          onOk={() => {}}
          onCancel={onCancel}
        />,
      );
      await user.click(screen.getByTestId('btn-cancel'));
      expect(onCancel).toHaveBeenCalled();
    });

    it('渲染 date 类型字段时使用 DatePicker', () => {
      const dateFields: FormFieldConfig[] = [
        { key: 'hireDate', label: '入职日期', type: 'date', placeholder: '请选择入职日期' },
      ];
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={dateFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('form-item-hireDate')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('请选择入职日期')).toBeInTheDocument();
    });
  });

  describe('边界用例', () => {
    it('shows loading state when confirmLoading is true', () => {
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          confirmLoading={true}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('modal')).toHaveAttribute('data-confirm-loading', 'true');
      expect(screen.getByText('加载中...')).toBeInTheDocument();
    });

    it('fills form with initialValues', () => {
      render(
        <ModalForm
          visible={true}
          title="编辑"
          fields={mockFields}
          initialValues={{ name: '张三', departmentId: 1 }}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('form-item-name')).toBeInTheDocument();
    });

    it('打开时数据晚到（弹窗先开 + 详情异步回填）也能将值回显到表单', async () => {
      const { rerender } = render(
        <ModalForm
          visible={true}
          title="编辑"
          fields={mockFields}
          initialValues={{}}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      // 弹窗刚打开时详情未返回，输入框为空
      expect(screen.getByTestId('input-name')).toHaveValue('');
      // 模拟详情接口晚到：重新渲染带上完整数据
      rerender(
        <ModalForm
          visible={true}
          title="编辑"
          fields={mockFields}
          initialValues={{ name: '张三', departmentId: 1 }}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      await waitFor(() => {
        expect(screen.getByTestId('input-name')).toHaveValue('张三');
      });
      expect(screen.getByTestId('select-departmentId')).toHaveValue('1');
    });

    it('重新打开同一弹窗时用新的 initialValues 回填（不残留上一次的旧值）', () => {
      const { rerender } = render(
        <ModalForm
          visible={true}
          title="编辑"
          fields={mockFields}
          initialValues={{ name: '李四', departmentId: 2 }}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('input-name')).toHaveValue('李四');
      // 关闭后重新打开编辑另一名员工
      rerender(
        <ModalForm
          visible={false}
          title="编辑"
          fields={mockFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      rerender(
        <ModalForm
          visible={true}
          title="编辑"
          fields={mockFields}
          initialValues={{ name: '王五', departmentId: 1 }}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('input-name')).toHaveValue('王五');
    });

    it('handles empty fields array', () => {
      render(
        <ModalForm
          visible={true}
          title="测试"
          fields={[]}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('必填字段为空时点击确定显示内联错误且不调用 onOk', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      // 不填写必填的 name 字段直接提交
      await user.click(screen.getByTestId('btn-ok'));
      expect(screen.getByTestId('field-error-name')).toHaveTextContent('请填写姓名');
      expect(onOk).not.toHaveBeenCalled();
    });

    it('pattern 校验失败时显示内联 rule.message 且不调用 onOk', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      const phoneFields: FormFieldConfig[] = [
        {
          key: 'phone',
          label: '手机号',
          type: 'input',
          rules: [{ pattern: /^1\d{10}$/, message: '手机号格式不正确' }],
        },
      ];
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={phoneFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      // 输入不符合正则的值
      await user.type(screen.getByTestId('input-phone'), 'abc');
      await user.click(screen.getByTestId('btn-ok'));
      expect(screen.getByTestId('field-error-phone')).toHaveTextContent('手机号格式不正确');
      expect(onOk).not.toHaveBeenCalled();
    });

    it('pattern 校验通过时调用 onOk', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      const phoneFields: FormFieldConfig[] = [
        {
          key: 'phone',
          label: '手机号',
          type: 'input',
          rules: [{ pattern: /^1\d{10}$/, message: '手机号格式不正确' }],
        },
      ];
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={phoneFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      await user.type(screen.getByTestId('input-phone'), '13800138000');
      await user.click(screen.getByTestId('btn-ok'));
      expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ phone: '13800138000' }));
    });
  });

  describe('内联校验与聚焦', () => {
    it('必填字段为空时显示内联错误且不调用 onOk', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      await user.click(screen.getByTestId('btn-ok'));
      expect(onOk).not.toHaveBeenCalled();
      expect(screen.getByTestId('field-error-name')).toHaveTextContent('请填写姓名');
    });

    it('校验失败时聚焦第一个错误字段', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      await user.click(screen.getByTestId('btn-ok'));
      await waitFor(() => {
        expect(screen.getByTestId('input-name')).toHaveFocus();
      });
    });

    it('修正错误后再次提交可成功并清除内联错误', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          initialValues={stableInitialValues}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      await user.click(screen.getByTestId('btn-ok'));
      expect(screen.getByTestId('field-error-name')).toBeInTheDocument();
      await user.type(screen.getByTestId('input-name'), '张三');
      await user.click(screen.getByTestId('btn-ok'));
      expect(onOk).toHaveBeenCalled();
      expect(screen.queryByTestId('field-error-name')).not.toBeInTheDocument();
    });
  });

  describe('结构验证', () => {
    it('renders form inside modal content', () => {
      render(
        <ModalForm
          visible={true}
          title="测试"
          fields={mockFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(screen.getByTestId('modal-content')).toContainElement(screen.getByTestId('modal-form'));
    });
  });

  describe('键盘行为（B+C 方案：打开聚焦 + 回车提交）', () => {
    it('输入框内按回车触发 onOk 提交', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          initialValues={{ name: '张三' }}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      await user.type(screen.getByTestId('input-name'), '{enter}');
      expect(onOk).toHaveBeenCalledTimes(1);
      expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ name: '张三' }));
    });

    it('textarea 内按回车是换行，不提交', async () => {
      const user = userEvent.setup();
      const onOk = jest.fn();
      const descFields: FormFieldConfig[] = [
        { key: 'name', label: '名称', type: 'input', required: true },
        { key: 'desc', label: '描述', type: 'textarea' },
      ];
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={descFields}
          initialValues={{ name: '技术部' }}
          onOk={onOk}
          onCancel={() => {}}
        />,
      );
      await user.type(screen.getByTestId('textarea-desc'), '第一行{enter}第二行');
      expect(onOk).not.toHaveBeenCalled();
    });

    it('打开弹窗后自动聚焦第一个可编辑字段', async () => {
      render(
        <ModalForm
          visible={true}
          title="新增"
          fields={mockFields}
          onOk={() => {}}
          onCancel={() => {}}
        />,
      );
      await waitFor(
        () => {
          expect(screen.getByTestId('input-name')).toHaveFocus();
        },
        { timeout: 1000 },
      );
    });
  });
});

describe('ModalForm 组合模式修复回归', () => {
  it('父组件重渲染传入同内容的新 initialValues 对象时不重置用户已输入内容', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ModalForm
        visible={true}
        title="编辑"
        fields={mockFields}
        initialValues={{ name: '张三', departmentId: 1 }}
        onOk={() => {}}
        onCancel={() => {}}
      />,
    );
    const input = screen.getByTestId('input-name');
    await user.clear(input);
    await user.type(input, '李四');
    expect(input).toHaveValue('李四');

    // 模拟父组件因缓存刷新等原因重渲染：内联 initialValues 生成了新对象，但内容未变
    rerender(
      <ModalForm
        visible={true}
        title="编辑"
        fields={mockFields}
        initialValues={{ name: '张三', departmentId: 1 }}
        onOk={() => {}}
        onCancel={() => {}}
      />,
    );

    // 用户输入不应被回滚为初始值
    expect(screen.getByTestId('input-name')).toHaveValue('李四');
  });

  it('onOk 返回 rejected Promise 时不会抛出未处理拒绝，且恢复确认按钮 loading', async () => {
    const user = userEvent.setup();
    const onOk = jest.fn().mockRejectedValue(new Error('接口失败'));
    render(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={stableInitialValues}
        onOk={onOk}
        onCancel={() => {}}
      />,
    );
    await user.type(screen.getByTestId('input-name'), '张三');
    await user.click(screen.getByTestId('btn-ok'));
    await waitFor(() => {
      expect(screen.getByTestId('modal')).toHaveAttribute('data-confirm-loading', 'false');
    });
    expect(onOk).toHaveBeenCalledTimes(1);
  });

  it('同一拍连续点击两次确定只提交一次（同步锁防重复提交）', async () => {
    let resolveOk: () => void = () => {};
    const onOk = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveOk = resolve;
        }),
    );
    render(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={{ name: '张三' }}
        onOk={onOk}
        onCancel={() => {}}
      />,
    );
    const btn = screen.getByTestId('btn-ok');
    await act(async () => {
      // 同一事件循环内连续触发：state 尚未刷新时 ref 锁必须拦住第二次
      btn.click();
      btn.click();
    });
    expect(onOk).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveOk();
    });
  });

  it('提交中在输入框按回车不会重复提交', async () => {
    const user = userEvent.setup();
    let resolveOk: () => void = () => {};
    const onOk = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveOk = resolve;
        }),
    );
    render(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={{ name: '张三' }}
        onOk={onOk}
        onCancel={() => {}}
      />,
    );
    await user.click(screen.getByTestId('btn-ok'));
    expect(onOk).toHaveBeenCalledTimes(1);
    await user.type(screen.getByTestId('input-name'), '{enter}');
    expect(onOk).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveOk();
    });
    await waitFor(() => {
      expect(screen.getByTestId('modal')).toHaveAttribute('data-confirm-loading', 'false');
    });
  });

  it('极端输入：超长文本与特殊字符原样提交，不崩溃', async () => {
    const user = userEvent.setup();
    const onOk = jest.fn();
    const longText = `=SUM(A1) <script>alert(1)</script> & "引号" ${'长'.repeat(2000)}`;
    render(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={stableInitialValues}
        onOk={onOk}
        onCancel={() => {}}
      />,
    );
    // 直接粘贴长文本（模拟真实输入，不用逐字符 type 拖慢测试）
    const input = screen.getByTestId('input-name');
    fireEvent.change(input, { target: { value: longText } });
    await user.click(screen.getByTestId('btn-ok'));
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ name: longText }));
  });

  it('关闭后重新打开会清空上一次的校验错误', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={stableInitialValues}
        onOk={() => {}}
        onCancel={() => {}}
      />,
    );
    await user.click(screen.getByTestId('btn-ok'));
    expect(screen.getByTestId('field-error-name')).toBeInTheDocument();

    rerender(
      <ModalForm
        visible={false}
        title="新增"
        fields={mockFields}
        initialValues={stableInitialValues}
        onOk={() => {}}
        onCancel={() => {}}
      />,
    );
    rerender(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={stableInitialValues}
        onOk={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByTestId('field-error-name')).not.toBeInTheDocument();
  });

  it('提交中父组件重渲染（传入同内容新 initialValues）不会提前清掉确认按钮 loading', async () => {
    let resolveOk: () => void = () => {};
    const onOk = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveOk = resolve;
        }),
    );
    const user = userEvent.setup();
    const { rerender } = render(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={{ name: '张三', departmentId: 1 }}
        onOk={onOk}
        onCancel={() => {}}
      />,
    );
    await user.type(screen.getByTestId('input-name'), 'A');
    await user.click(screen.getByTestId('btn-ok'));
    expect(screen.getByTestId('modal')).toHaveAttribute('data-confirm-loading', 'true');

    rerender(
      <ModalForm
        visible={true}
        title="新增"
        fields={mockFields}
        initialValues={{ name: '张三', departmentId: 1 }}
        onOk={onOk}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByTestId('modal')).toHaveAttribute('data-confirm-loading', 'true');

    await act(async () => {
      resolveOk();
    });
    await waitFor(() => {
      expect(screen.getByTestId('modal')).toHaveAttribute('data-confirm-loading', 'false');
    });
  });
});

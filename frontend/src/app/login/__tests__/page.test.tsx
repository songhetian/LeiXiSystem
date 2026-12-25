import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import LoginPage from '@/app/login/page';
import { authApi } from '@/services/auth';
import { useAuthStore } from '@/store/auth';

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('@/services/auth', () => ({
  authApi: {
    login: jest.fn(),
  },
}));

jest.mock('@arco-design/web-react', () => {
  const React = require('react');
  let inputCounter = 0;

  const FormItem = ({ label, children }: any) => {
    const id = `input-${inputCounter++}`;
    const childWithProps = React.cloneElement(children, { id, 'aria-label': label });
    return (
      <div>
        {label && <label htmlFor={id}>{label}</label>}
        {childWithProps}
      </div>
    );
  };

  const Form = ({ layout, children, onSubmit }: any) => (
    <form onSubmit={(e: React.FormEvent) => { e.preventDefault(); onSubmit?.(); }}>
      {children}
    </form>
  );
  Form.Item = FormItem;

  const Input = ({ value, onChange, onPressEnter, placeholder, id, 'aria-label': ariaLabel }: any) => (
    <input
      id={id}
      type="text"
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange?.(e.target.value)}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === 'Enter') onPressEnter?.();
      }}
    />
  );
  Input.Password = ({ value, onChange, onPressEnter, placeholder, id, 'aria-label': ariaLabel }: any) => (
    <input
      id={id}
      type="password"
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange?.(e.target.value)}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === 'Enter') onPressEnter?.();
      }}
    />
  );

  return {
    Form,
    Input,
    Button: ({ children, loading, disabled, htmlType, onClick }: any) => (
      <button
        type={htmlType || 'button'}
        disabled={disabled || loading}
        onClick={onClick}
        aria-label={loading ? '登录中' : children}
      >
        {loading ? '登录中...' : children}
      </button>
    ),
    Typography: {
      Title: ({ heading, style, children }: any) => <h4>{children}</h4>,
    },
    Alert: ({ content, type }: any) => (
      <div role="alert" data-type={type}>
        {content}
      </div>
    ),
    Checkbox: ({ checked, onChange, children }: any) => (
      <label>
        <input
          type="checkbox"
          checked={!!checked}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange?.(e.target.checked)}
        />
        {children}
      </label>
    ),
    Message: { success: jest.fn(), error: jest.fn(), warning: jest.fn() },
  };
});

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: jest.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

describe('LoginPage', () => {
  beforeEach(() => {
    mockPush.mockClear();
    (authApi.login as jest.Mock).mockReset();
    useAuthStore.getState().clearUser();
  });

  it('renders login form with username, password and submit button', () => {
    render(<LoginPage />);
    expect(screen.getByLabelText(/姓名或工号/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/密码/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /登录/i })).toBeInTheDocument();
    expect(screen.getByText('雷犀管理系统')).toBeInTheDocument();
    // 单栏居中：不再渲染左侧深色品牌侧栏
    expect(screen.queryByText(/让考勤与薪酬/)).not.toBeInTheDocument();
  });

  it('logs in successfully with correct credentials and redirects to home', async () => {
    (authApi.login as jest.Mock).mockResolvedValue({
      code: 0,
      data: { user: { id: 1, username: 'admin', name: '管理员', permissions: ['attendance:view'] } },
    });

    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText(/姓名或工号/i), 'admin');
    await user.type(screen.getByLabelText(/密码/i), '123456');
    await user.click(screen.getByRole('button', { name: /登录/i }));

    expect(authApi.login).toHaveBeenCalledWith({ username: 'admin', password: '123456', remember: true });
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/');
    });
    // T26：登录成功后把用户（含权限点）写入 store
    expect(useAuthStore.getState().user?.username).toBe('admin');
    expect(useAuthStore.getState().user?.permissions).toEqual(['attendance:view']);
  });

  it('shows error message with wrong credentials', async () => {
    (authApi.login as jest.Mock).mockResolvedValue({ code: 1001, message: '用户名或密码错误' });

    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText(/姓名或工号/i), 'admin');
    await user.type(screen.getByLabelText(/密码/i), 'wrong');
    await user.click(screen.getByRole('button', { name: /登录/i }));

    await waitFor(() => {
      expect(screen.getByText(/用户名或密码错误/i)).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('disables submit button when username or password is empty', async () => {
    const user = userEvent.setup();
    render(<LoginPage />);

    const btn = screen.getByRole('button', { name: /登录/i });
    expect(btn).toBeDisabled();

    await user.type(screen.getByLabelText(/姓名或工号/i), 'admin');
    expect(btn).toBeDisabled();

    await user.type(screen.getByLabelText(/密码/i), '123456');
    expect(btn).not.toBeDisabled();
  });

  it('shows loading state during login request', async () => {
    (authApi.login as jest.Mock).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ code: 0, data: {} }), 1000)),
    );

    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText(/姓名或工号/i), 'admin');
    await user.type(screen.getByLabelText(/密码/i), '123456');
    await user.click(screen.getByRole('button', { name: /登录/i }));

    expect(screen.getByRole('button', { name: /登录中/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /登录中/i })).toBeDisabled();
  });

  // ---- 保持登录（服务端 30 天续期 token；本地只存用户名，绝不存密码） ----
  it('默认勾选保持登录 30 天：登录成功带上 remember=true，并只在 local 存用户名', async () => {
    localStorage.clear();
    (authApi.login as jest.Mock).mockResolvedValue({
      code: 0,
      data: { user: { id: 1, username: 'admin', name: '管理员', permissions: [] } },
    });

    const user = userEvent.setup();
    render(<LoginPage />);

    expect(screen.getByLabelText(/保持登录 30 天/)).toBeChecked();
    await user.type(screen.getByLabelText(/姓名或工号/i), 'admin');
    await user.type(screen.getByLabelText(/密码/i), '123456');
    await user.click(screen.getByRole('button', { name: /登录/i }));

    await waitFor(() => expect(localStorage.getItem('lx-remember-username')).toBe('admin'));
    expect(authApi.login).toHaveBeenCalledWith({
      username: 'admin',
      password: '123456',
      remember: true,
    });
    // 密码绝不落本地
    expect(JSON.stringify(localStorage)).not.toContain('123456');
  });

  it('手动取消勾选保持登录：remember=false，且不写入用户名', async () => {
    localStorage.clear();
    (authApi.login as jest.Mock).mockResolvedValue({
      code: 0,
      data: { user: { id: 1, username: 'admin', name: '管理员', permissions: [] } },
    });

    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText(/姓名或工号/i), 'admin');
    await user.type(screen.getByLabelText(/密码/i), '123456');
    await user.click(screen.getByLabelText(/保持登录 30 天/));
    await user.click(screen.getByRole('button', { name: /登录/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/'));
    expect(authApi.login).toHaveBeenCalledWith({
      username: 'admin',
      password: '123456',
      remember: false,
    });
    expect(localStorage.getItem('lx-remember-username')).toBeNull();
  });

  it('挂载时回填已记住的用户名并自动勾选', async () => {
    localStorage.setItem('lx-remember-username', 'zhangsan');
    render(<LoginPage />);
    await waitFor(() => {
      expect(screen.getByLabelText(/姓名或工号/i)).toHaveValue('zhangsan');
    });
    expect(screen.getByLabelText(/保持登录 30 天/)).toBeChecked();
    localStorage.clear();
  });

  it('首次登录（mustChangePassword=true）跳转到个人中心修改密码', async () => {
    (authApi.login as jest.Mock).mockResolvedValue({
      code: 0,
      data: {
        user: {
          id: 2,
          username: '于虹玉1',
          name: '于虹玉',
          permissions: [],
          mustChangePassword: true,
        },
      },
    });

    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText(/姓名或工号/i), '于虹玉1');
    await user.type(screen.getByLabelText(/密码/i), 'InitPass23');
    await user.click(screen.getByRole('button', { name: /登录/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/profile?tab=password');
    });
  });

  // ---- 会话中断原因横幅：被顶下线 / 过期都不能默默把人扔回登录页 ----
  it('带 ?reason=kicked 进入登录页时横幅说明「账号已在其他设备登录」', () => {
    window.history.replaceState({}, '', '/login?reason=kicked');
    try {
      render(<LoginPage />);
      expect(screen.getByRole('alert')).toHaveTextContent(/其他设备登录/);
      expect(screen.getByRole('alert')).toHaveTextContent(/强制退出/);
    } finally {
      window.history.replaceState({}, '', '/login');
    }
  });

  it('带 ?reason=expired 时横幅提示登录状态已过期', () => {
    window.history.replaceState({}, '', '/login?reason=expired');
    try {
      render(<LoginPage />);
      expect(screen.getByRole('alert')).toHaveTextContent('登录状态已过期，请重新登录。');
    } finally {
      window.history.replaceState({}, '', '/login');
    }
  });

  it('没有 reason 参数时不渲染横幅', () => {
    window.history.replaceState({}, '', '/login');
    render(<LoginPage />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

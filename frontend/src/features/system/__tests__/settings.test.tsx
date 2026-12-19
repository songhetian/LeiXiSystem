import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import SettingsPage from '@/features/system/pages/settings';
import { settingsApi } from '@/services/settings';
import { useAuthStore } from '@/store/auth';
import { clearDataCache } from '@/hooks/use-cached-data';

jest.mock('@/services/settings', () => ({
  settingsApi: {
    list: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
    bulkUpdate: jest.fn(),
    remove: jest.fn(),
    // useSystemInfo 会读取系统信息，缺失该 mock 会抛 TypeError 导致用例失败
    info: jest.fn(() => Promise.resolve({ code: 0, data: undefined })),
    // 品牌 Logo 上传：页面渲染 <Upload> 时会调用
    uploadLogo: jest.fn(() => Promise.resolve({ code: 0, data: { url: '' } })),
  },
}));

jest.mock('@/store/auth', () => ({ useAuthStore: jest.fn() }));
const mockUseAuthStore = jest.mocked(useAuthStore);


jest.mock('@/components/PageContainer', () => ({
  __esModule: true,
  default: ({ title, extra, children }: any) => (
    <div data-testid="page-container">
      {title && <h2 data-testid="page-title">{title}</h2>}
      <div data-testid="page-extra">{extra}</div>
      <div data-testid="page-content">{children}</div>
    </div>
  ),
}));

jest.mock('@arco-design/web-react', () => ({
  Button: ({ children, disabled, loading, onClick }: any) => (
    <button disabled={disabled || loading} onClick={onClick}>
      {children}
    </button>
  ),
  Input: ({ value, onChange, placeholder }: any) => (
    <input
      value={value}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange?.(e.target.value)}
      placeholder={placeholder}
    />
  ),
  Card: ({ title, children }: any) => (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  ),
  Space: ({ children }: any) => <div>{children}</div>,
  Spin: () => null,
  // DataState 依赖的组件：错误态需暴露 subTitle 与「重试」按钮
  Result: ({ title, subTitle, extra }: any) => (
    <div>
      <h4>{title}</h4>
      <p>{subTitle}</p>
      {extra}
    </div>
  ),
  Empty: ({ description }: any) => <div>{description}</div>,
  Skeleton: () => null,
  // 设置项控件化后新增的四个 Arco 组件：给最小可用实现（行为与真实组件同形），
  // 否则 mock 里缺键会让 SettingField 渲染 undefined 组件直接抛错
  InputNumber: ({ value, onChange }: any) => (
    <input
      data-testid="mock-input-number"
      type="number"
      value={value ?? ''}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
        onChange?.(e.target.value === '' ? undefined : Number(e.target.value))
      }
    />
  ),
  Switch: ({ checked, onChange }: any) => (
    <button
      data-testid="mock-switch"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange?.(!checked)}
    />
  ),
  Select: ({ value, options, onChange, placeholder }: any) => (
    <select
      data-testid="mock-select"
      value={value ?? ''}
      onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange?.(e.target.value)}
    >
      <option value="">{placeholder}</option>
      {(options || []).map((option: any) => (
        <option key={option.value} value={option.value}>
          {typeof option.label === 'string' ? option.label : option.extra ?? option.value}
        </option>
      ))}
    </select>
  ),
  TimePicker: ({ value, onChange }: any) => (
    <input
      data-testid="mock-time-picker"
      type="time"
      value={value ?? ''}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange?.(e.target.value)}
    />
  ),
  // 页面内的品牌 Logo 上传容器；返回可渲染结构，避免组件为 undefined 导致渲染报错
  Upload: ({ children }: any) => <div>{children}</div>,
  Message: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const mockSettings = [
  {
    id: 1,
    group: 'general',
    key: 'companyName',
    value: '雷犀科技',
    label: '公司名称',
    description: null,
    isPublic: false,
    updatedAt: '2026-08-13T10:00:00+08:00',
    updatedBy: 1,
  },
];

describe('SettingsPage · 按钮级权限（T26）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearDataCache();
    (settingsApi.list as jest.Mock).mockResolvedValue({ code: 0, data: mockSettings });
  });

  it('admin（有 system:setting:update）保存按钮可用', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:setting:update'] },
    }); return typeof sel === 'function' ? sel(state) : state; });
    render(<SettingsPage />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /保存更改/i })).toBeEnabled();
    });
  });

  it('staff（无 system:setting:update）保存按钮与 Logo 上传入口不渲染', async () => {
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 2, username: 'staff', name: '王小明', permissions: ['attendance:view'] },
    }); return typeof sel === 'function' ? sel(state) : state; });
    render(<SettingsPage />);
    // REFACTOR_PLAN 11.6-3：按钮无权限不渲染（PermissionGate），而非禁用
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /保存更改/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '上传 Logo' })).not.toBeInTheDocument();
    });
  });

  it('设置列表为空时仍渲染品牌卡片（系统名称 / Logo 不依赖已存在的设置项）', async () => {    // 全新部署：库中还没有任何设置项，但品牌配置仍应可编辑并保存（bulkUpdate 自带 upsert）
    (settingsApi.list as jest.Mock).mockResolvedValue({ code: 0, data: [] });
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:setting:update'] },
    }); return typeof sel === 'function' ? sel(state) : state; });

    render(<SettingsPage />);

    await waitFor(() => {
      expect(screen.getByText('系统品牌')).toBeInTheDocument();
      expect(screen.getByText('暂无系统设置项')).toBeInTheDocument();
    });
  });

  it('设置列表返回业务错误(code!==0)时展示错误态，而非「暂无系统设置项」', async () => {
    (settingsApi.list as jest.Mock).mockResolvedValue({ code: 500, message: '设置读取失败' });
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:setting:update'] },
    }); return typeof sel === 'function' ? sel(state) : state; });

    render(<SettingsPage />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('设置读取失败');
    });
    // 业务失败不能被渲染成「库里没有设置项」
    expect(screen.queryByText('暂无系统设置项')).not.toBeInTheDocument();
    expect(screen.getByText('系统品牌')).toBeInTheDocument();
  });

  it('设置列表加载失败时展示错误态与重试，品牌卡片仍可编辑', async () => {
    (settingsApi.list as jest.Mock).mockRejectedValueOnce(new Error('设置加载失败'));
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:setting:update'] },
    }); return typeof sel === 'function' ? sel(state) : state; });

    render(<SettingsPage />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('设置加载失败');
    });
    // 品牌卡片不依赖列表数据，失败时仍应可编辑
    expect(screen.getByText('系统品牌')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();

    (settingsApi.list as jest.Mock).mockResolvedValue({ code: 0, data: mockSettings });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.getByText('公司名称')).toBeInTheDocument());
  });
});

/**
 * 设置项控件化：同一个页面里不同类型必须渲染不同控件。
 * 之前所有项都是 `<Input>`，导致「密码最小长度」能填汉字、「是否要求复杂度」
 * 要人肉输入 true/false —— 存进去后端 Number()/=== 'true' 判定失败。
 */
describe('SettingsPage · 设置项控件化', () => {
  const typedSettings = [
    {
      id: 21,
      group: 'security',
      key: 'password_require_complex',
      value: 'false',
      label: '密码复杂度要求',
      description: '是否要求包含大小写字母和数字',
      isPublic: false,
      updatedAt: '2026-12-14T10:00:00+08:00',
      updatedBy: 1,
    },
    {
      id: 22,
      group: 'security',
      key: 'password_min_length',
      value: '8',
      label: '密码最小长度',
      description: '用户密码最小字符数',
      isPublic: false,
      updatedAt: '2026-12-14T10:00:00+08:00',
      updatedBy: 1,
    },
    {
      id: 23,
      group: 'general',
      key: 'themeColor',
      value: 'blue',
      label: '主题色',
      description: null,
      isPublic: false,
      updatedAt: '2026-12-14T10:00:00+08:00',
      updatedBy: 1,
    },
    {
      id: 24,
      group: 'general',
      key: 'company_address',
      value: '北京市朝阳区',
      label: '公司地址',
      description: null,
      isPublic: false,
      updatedAt: '2026-12-14T10:00:00+08:00',
      updatedBy: 1,
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    clearDataCache();
    (settingsApi.list as jest.Mock).mockResolvedValue({ code: 0, data: typedSettings });
    (settingsApi.bulkUpdate as jest.Mock).mockResolvedValue({ code: 0 });
    mockUseAuthStore.mockImplementation((sel?: any) => { const state = ({
      user: { id: 1, username: 'admin', name: '管理员', permissions: ['system:setting:update'] },
    }); return typeof sel === 'function' ? sel(state) : state; });
  });

  it('布尔项渲染开关（已关），文本项仍是输入框', async () => {
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getByText('密码复杂度要求')).toBeInTheDocument());
    expect(screen.getByTestId('mock-switch')).toHaveAttribute('aria-checked', 'false');
    // 纯文本项不能被"顺手"换成专用控件
    const addressInput = screen.getByDisplayValue('北京市朝阳区');
    expect(addressInput.tagName).toBe('INPUT');
  });

  it('数字项渲染数字框并带单位（不能是自由文本）', async () => {
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getByTestId('mock-input-number')).toHaveValue(8));
    expect(screen.getByText('位')).toBeInTheDocument();
  });

  it('主题色用色板下拉，历史值 blue 映射到现行色板（不能空白）', async () => {
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getByTestId('mock-select')).toHaveValue('teal'));
    // 选项是色板名称而不是原始枚举值
    expect(screen.getByRole('option', { name: '靛蓝' })).toBeInTheDocument();
  });

  it('改动开关后保存，提交的是 true/false 字符串而不是布尔', async () => {
    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByTestId('mock-switch')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('mock-switch'));
    fireEvent.click(screen.getByRole('button', { name: /保存更改/i }));

    await waitFor(() => expect(settingsApi.bulkUpdate).toHaveBeenCalled());
    const payload = (settingsApi.bulkUpdate as jest.Mock).mock.calls[0][0] as Array<{
      key: string;
      value: string;
    }>;
    const complex = payload.find((item) => item.key === 'password_require_complex');
    expect(complex?.value).toBe('true');
  });

  it('数字框改动后保存，提交的是字符串数字', async () => {
    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByTestId('mock-input-number')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('mock-input-number'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /保存更改/i }));

    await waitFor(() => expect(settingsApi.bulkUpdate).toHaveBeenCalled());
    const payload = (settingsApi.bulkUpdate as jest.Mock).mock.calls[0][0] as Array<{
      key: string;
      value: string;
    }>;
    expect(payload.find((item) => item.key === 'password_min_length')?.value).toBe('12');
  });
});

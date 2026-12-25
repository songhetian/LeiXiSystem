import request, {
  notifyError,
  showErrorToast,
  ApiError,
  clearCsrfToken,
  primeCsrfToken,
  markSessionKicked,
  clearSessionKicked,
} from '@/lib/request';
import { Message } from '@arco-design/web-react';

jest.mock('@/store/auth', () => ({
  useAuthStore: { getState: () => ({ isMockUser: false }) },
}));

jest.mock('@/lib/redirect', () => ({
  redirectToLogin: jest.fn(),
  redirectToPasswordChange: jest.fn(),
}));

jest.mock('@arco-design/web-react', () => ({
  Message: { error: jest.fn(), success: jest.fn() },
}));

import { redirectToLogin, redirectToPasswordChange } from '@/lib/redirect';

const redirectToLoginMock = redirectToLogin as jest.Mock;
const redirectToPasswordChangeMock = redirectToPasswordChange as jest.Mock;
const messageError = Message.error as jest.Mock;

// 用自定义 adapter 让 axios 拦截器跑真实错误分支，从而验证 Toast 行为
const respondAdapter = (payload: any) => () => Promise.resolve({
  data: payload,
  status: 200,
  statusText: 'OK',
  headers: {},
  config: {} as any,
});

// 模拟 HTTP 401 的“网络层拒绝”（走 err 分支）。config 必须透传真实请求配置——
// 真实 axios 会把合并后的 config（含 url 与内部标记）放进 err.config，
// 拦截器正是靠它区分「续期请求自身」和「业务请求」。
const rejectWithStatus = (status: number, body: any) => (config: any) => Promise.reject({
  response: { status, data: body },
  message: `Request failed with status code ${status}`,
  config,
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe('request 错误 Toast 去重', () => {
  it('业务错误(code!==0)时拦截器只弹一次 Toast，并标记 surfaced', async () => {
    (request.defaults.adapter as any) = respondAdapter({ code: 2001, message: '班次名称已存在' });

    await expect(request.get('/shifts')).rejects.toMatchObject({ code: 2001 });
    expect(messageError).toHaveBeenCalledTimes(1);
    expect(messageError).toHaveBeenCalledWith('班次名称已存在');
  });

  it('相同错误在窗口期内被去重，只弹一次', async () => {
    (request.defaults.adapter as any) = respondAdapter({ code: 2001, message: '系统繁忙' });

    await expect(request.get('/a')).rejects.toBeInstanceOf(ApiError);
    await expect(request.get('/a')).rejects.toBeInstanceOf(ApiError);
    expect(messageError).toHaveBeenCalledTimes(1);
  });

  it('notifyError 对已 surfaced 的错误不再重复提示', () => {
    const err = new ApiError(2001, '班次名称已存在');
    err.surfaced = true;
    notifyError(err, '操作失败');
    expect(messageError).not.toHaveBeenCalled();
  });

  it('notifyError 对未 surfaced 的错误使用 fallback 提示', () => {
    notifyError(new ApiError(-1, ''), '操作失败');
    expect(messageError).toHaveBeenCalledWith('操作失败');
  });

  it('notifyError 优先展示错误自带 message', () => {
    notifyError(new Error('自定义错误'), '操作失败');
    expect(messageError).toHaveBeenCalledWith('自定义错误');
  });

  it('notifyError 兼容 axios 原始错误，优先取后端 response.data.message', () => {
    notifyError({ message: 'Request failed with status code 500', response: { data: { message: '导出失败：无权限' } } }, '操作失败');
    expect(messageError).toHaveBeenCalledWith('导出失败：无权限');
  });

  it('showErrorToast 直接去重展示', () => {
    showErrorToast('重复提示');
    showErrorToast('重复提示');
    expect(messageError).toHaveBeenCalledTimes(1);
  });
});

describe('文件导出错误与强制改密拦截', () => {
  it('responseType=blob 的错误响应能解析出后端 JSON 文案并提示', async () => {
    const blob = new Blob([JSON.stringify({ code: 2001, message: '导出失败：数据范围为空' })], {
      type: 'application/json',
    });
    (request.defaults.adapter as any) = rejectWithStatus(400, blob);
    await expect(
      request.get('/employees/export', { responseType: 'blob' }),
    ).rejects.toMatchObject({ message: '导出失败：数据范围为空' });
    expect(messageError).toHaveBeenCalledWith('导出失败：数据范围为空');
  });

  it('未改密用户访问业务接口被 403/5023 拦截时跳转个人中心改密，不弹权限提示', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(403, {
      code: 5023,
      message: '请先修改初始密码后再使用系统',
    });
    await expect(request.get('/employees')).rejects.toMatchObject({
      message: '请先修改初始密码后再使用系统',
    });
    expect(redirectToPasswordChangeMock).toHaveBeenCalledTimes(1);
    expect(messageError).not.toHaveBeenCalled();
  });
});

describe('登录接口 401 不应触发会话过期跳转', () => {
  it('登录失败(401)时：不跳转 /login、不弹“登录已过期”，只抛真实错误', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(401, { code: 5001, message: '用户名或密码错误' });
    await expect(request.post('/auth/login')).rejects.toMatchObject({ message: '用户名或密码错误' });
    // 不该触发整页跳转
    expect(redirectToLoginMock).not.toHaveBeenCalled();
    // 不该弹误导性的“登录已过期”
    expect(messageError).not.toHaveBeenCalledWith('登录已过期，请重新登录');
  });

  it('非登录接口的 401 仍正常触发会话过期跳转，并把原因带给登录页', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(401, { code: 5001, message: 'token 失效' });
    await expect(request.get('/employees')).rejects.toBeInstanceOf(ApiError);
    // 整页跳转会冲掉 Toast，原因只能靠 URL 参数带给登录页横幅
    expect(redirectToLoginMock).toHaveBeenCalledWith('/login?reason=expired');
    expect(messageError).not.toHaveBeenCalledWith('登录已过期，请重新登录');
  });

  it('被其他设备顶下线的 401 跳转时 reason=kicked，登录页据此给出「已被顶下线」文案', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(401, {
      code: 5001,
      message: '您的账号在其他设备登录，已被迫下线',
    });
    await expect(request.get('/employees')).rejects.toBeInstanceOf(ApiError);
    expect(redirectToLoginMock).toHaveBeenCalledWith('/login?reason=kicked');
  });

  it('silent 探测请求（/auth/me）的 401 不弹「登录已过期」、不跳转', async () => {
    // 真实 axios 会把合并后的 config 放进 err.config，这里照此还原，才能验证 silent 生效
    (request.defaults.adapter as any) = (config: any) =>
      Promise.reject({
        response: { status: 401, data: { code: 5001, message: 'token 失效' } },
        message: 'Request failed with status code 401',
        config,
      });

    await expect(request.get('/auth/me', { silent: true })).rejects.toBeInstanceOf(ApiError);

    // 未登录时探测失败是正常结果，不该弹误导性提示、也不该再跳 /login
    expect(messageError).not.toHaveBeenCalled();
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });
});

/**
 * 「记住我 30 天」的静默续期：access token Cookie 只有 2 小时，
 * 401 时先用 HttpOnly 的 refresh_token 换新票再重放一次，用户无感。
 */
describe('401 静默续期', () => {
  it('access token 过期但续期成功：自动换票并重放原请求，不弹「登录已过期」', async () => {
    let refreshCalls = 0;
    let employeeCalls = 0;
    (request.defaults.adapter as any) = (config: any) => {
      if (config.url === '/auth/refresh') {
        refreshCalls += 1;
        return Promise.resolve({
          data: { code: 0, data: { user: { id: 1 }, csrfToken: 'tok-refreshed' } },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        });
      }
      employeeCalls += 1;
      if (employeeCalls === 1) {
        return Promise.reject({
          response: { status: 401, data: { code: 5002, message: 'token 无效或过期' } },
          message: 'Request failed with status code 401',
          config,
        });
      }
      return Promise.resolve({
        data: { code: 0, data: { list: [] } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      });
    };

    await expect(request.get('/employees')).resolves.toMatchObject({ code: 0 });

    expect(refreshCalls).toBe(1);
    expect(employeeCalls).toBe(2);
    expect(messageError).not.toHaveBeenCalledWith('登录已过期，请重新登录');
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });

  it('续期失败 → 仍按会话过期处理（跳登录页并带上过期原因）', async () => {
    // 跳过 Toast 去重窗口：上一条用例刚弹过同一句「登录已过期」，不推进时间会被去重吞掉
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    (request.defaults.adapter as any) = (config: any) =>
      Promise.reject({
        response: { status: 401, data: { code: 5002, message: '登录状态已过期' } },
        message: 'Request failed with status code 401',
        config,
      });

    try {
      await expect(request.get('/employees')).rejects.toBeInstanceOf(ApiError);
    } finally {
      nowSpy.mockRestore();
    }

    expect(redirectToLoginMock).toHaveBeenCalledWith('/login?reason=expired');
  });

  it('被顶下线后（markSessionKicked）后续 401 静默失败：不弹提示、不重复跳转', async () => {
    markSessionKicked();
    try {
      (request.defaults.adapter as any) = rejectWithStatus(401, {
        code: 5001,
        message: '您的账号在其他设备登录，已被迫下线',
      });
      await expect(request.post('/auth/logout')).rejects.toBeInstanceOf(ApiError);
      expect(messageError).not.toHaveBeenCalled();
      expect(redirectToLoginMock).not.toHaveBeenCalled();
    } finally {
      clearSessionKicked();
    }
  });

  it('续期接口自身 401 不递归重试（只打一次续期）', async () => {
    let refreshCalls = 0;
    (request.defaults.adapter as any) = (config: any) => {
      if (config.url === '/auth/refresh') refreshCalls += 1;
      return Promise.reject({
        response: { status: 401, data: { code: 5002, message: 'x' } },
        message: '401',
        config,
      });
    };

    await request.post('/auth/refresh', null, { silent: true, __noAuthRetry: true }).catch(() => null);
    expect(refreshCalls).toBe(1);
  });
});

/**
 * 后端对所有非安全方法校验 X-CSRF-Token（双提交）。
 *
 * 口径是「有就带上、没有照发」：不在请求拦截器里惰性取 token，否则每个写请求都会
 * 挂在一个额外往返上。缺 token 时服务端回 5012/5013，由响应拦截器换一颗**重放一次**
 * （CSRF 守卫在 controller 之前拒绝，重放不会重复执行写操作）。
 */
describe('CSRF token', () => {
  const readHeader = (headers: any, name: string) =>
    typeof headers?.get === 'function'
      ? headers.get(name)
      : (headers?.[name] ?? headers?.[name.toLowerCase()]);

  type Seen = { url: string; csrf?: unknown };

  /** 按 URL 应答的适配器：/auth/csrf-token 发 token，/auth/login 下发 token，其余成功 */
  const routingAdapter = (opts: { token?: string; loginToken?: string } = {}) => {
    const seen: Seen[] = [];
    (request.defaults.adapter as any) = (config: any) => {
      seen.push({ url: config.url, csrf: readHeader(config.headers, 'X-CSRF-Token') });
      let body: any = { code: 0, data: {} };
      if (config.url === '/auth/csrf-token') {
        body = { code: 0, data: { token: opts.token ?? 'tok-from-endpoint' } };
      } else if (config.url === '/auth/login') {
        body = { code: 0, data: { user: { id: 1 }, csrfToken: opts.loginToken ?? 'tok-from-login' } };
      }
      return Promise.resolve({ data: body, status: 200, statusText: 'OK', headers: {}, config });
    };
    return seen;
  };

  beforeEach(() => clearCsrfToken());

  it('没有 token 时写请求照发，不额外打一次 token 接口（不阻塞用户操作）', async () => {
    const seen = routingAdapter();

    await request.put('/approval/role-bindings/1', { roleIds: [] });

    expect(seen.map((s) => s.url)).toEqual(['/approval/role-bindings/1']);
    expect(seen[0].csrf).toBeUndefined();
  });

  it('安全方法不带头，也不去打 token 接口', async () => {
    const seen = routingAdapter();

    await request.get('/employees');

    expect(seen.map((s) => s.url)).toEqual(['/employees']);
  });

  it('登录响应里的 csrfToken 被接管，后续写请求直接带上', async () => {
    const seen = routingAdapter({ loginToken: 'tok-from-login' });

    await request.post('/auth/login', { username: 'admin', password: 'x' });
    await request.put('/approval/role-bindings/1', { roleIds: [] });

    expect(seen.map((s) => s.url)).toEqual(['/auth/login', '/approval/role-bindings/1']);
    expect(seen[1].csrf).toBe('tok-from-login');
  });

  it('primeCsrfToken() 主动补取后，写请求带上它', async () => {
    const seen = routingAdapter({ token: 'tok-primed' });

    const token = await primeCsrfToken();
    await request.put('/approval/role-bindings/1', { roleIds: [] });

    expect(token).toBe('tok-primed');
    expect(seen.map((s) => s.url)).toEqual(['/auth/csrf-token', '/approval/role-bindings/1']);
    expect(seen[1].csrf).toBe('tok-primed');
  });

  it('primeCsrfToken() 并发调用只取一次', async () => {
    const seen = routingAdapter();

    await Promise.all([primeCsrfToken(), primeCsrfToken(), primeCsrfToken()]);

    expect(seen.filter((s) => s.url === '/auth/csrf-token')).toHaveLength(1);
  });

  it('服务端判 token 失效（5013）时换一颗 token 重放一次，用户无感', async () => {
    let csrfFetches = 0;
    let writes = 0;
    (request.defaults.adapter as any) = (config: any) => {
      if (config.url === '/auth/csrf-token') {
        csrfFetches += 1;
        return Promise.resolve({
          data: { code: 0, data: { token: `tok-${csrfFetches}` } },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        });
      }
      writes += 1;
      // 第一次写请求：token 不对（这里模拟服务端清空了 token 列表）
      if (writes === 1) {
        return Promise.reject({
          response: { status: 403, data: { code: 5013, message: 'CSRF token 无效' } },
          message: 'Request failed with status code 403',
          config,
        });
      }
      return Promise.resolve({
        data: { code: 0, data: { ok: true } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      });
    };

    await expect(request.put('/approval/role-bindings/1', {})).resolves.toMatchObject({ code: 0 });
    expect(writes).toBe(2);
    expect(csrfFetches).toBe(1);
  });

  it('重放也只重放一次：换过 token 仍被拒就抛给调用方，不无限重试', async () => {
    let writes = 0;
    (request.defaults.adapter as any) = (config: any) => {
      if (config.url === '/auth/csrf-token') {
        return Promise.resolve({
          data: { code: 0, data: { token: 'tok' } },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        });
      }
      writes += 1;
      return Promise.reject({
        response: { status: 403, data: { code: 5012, message: 'CSRF token 缺失' } },
        message: 'Request failed with status code 403',
        config,
      });
    };

    await expect(request.put('/approval/role-bindings/1', {})).rejects.toBeInstanceOf(ApiError);
    expect(writes).toBe(2);
  });

  it('primeCsrfToken() 取不到时返回 null，不抛（不能变成未处理的 rejection）', async () => {
    // config 透传真实请求配置：真实 axios 会把 url 与内部标记放进 err.config
    (request.defaults.adapter as any) = (config: any) =>
      Promise.reject({ response: { status: 401, data: { code: 5001 } }, message: '401', config });

    await expect(primeCsrfToken()).resolves.toBeNull();
  });
});

describe('网络错误 / 超时 / 403 语义 / 并发续期（缺口补测）', () => {
  beforeEach(() => {
    clearCsrfToken();
    clearSessionKicked();
  });

  it('网络错误（无 response）抛 ApiError(code=-1) 并提示错误文案', async () => {
    (request.defaults.adapter as any) = (config: any) =>
      Promise.reject({ message: 'Network Error', config });

    await expect(request.get('/employees')).rejects.toMatchObject({ code: -1, message: 'Network Error' });
    expect(messageError).toHaveBeenCalledWith('Network Error');
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });

  it('请求超时（无 response，timeout 文案）同样走网络错误分支', async () => {
    (request.defaults.adapter as any) = (config: any) =>
      Promise.reject({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded', config });

    await expect(request.get('/employees')).rejects.toBeInstanceOf(ApiError);
    expect(messageError).toHaveBeenCalledWith('timeout of 15000ms exceeded');
  });

  it('403 权限点不足(5003) 无 message 时用兜底「没有权限执行此操作」', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(403, { code: 5003 });
    await expect(request.get('/system/users')).rejects.toMatchObject({ code: 403 });
    expect(messageError).toHaveBeenCalledWith('没有权限执行此操作');
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });

  it('403 账号停用(5014) 保留后端真实文案，不被「没有权限」覆盖', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(403, { code: 5014, message: '账号已停用' });
    await expect(request.get('/employees')).rejects.toMatchObject({ message: '账号已停用' });
    expect(messageError).toHaveBeenCalledWith('账号已停用');
  });

  it('403 二级密码类内联错误(3013) 不弹 Toast、不跳转，交给调用方内联展示', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(403, { code: 3013, message: '请先验证二级密码' });
    await expect(request.get('/payroll/my-payslips/1')).rejects.toMatchObject({ message: '请先验证二级密码' });
    expect(messageError).not.toHaveBeenCalled();
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });

  it('silent 请求失败不弹 Toast（调用方自行处理）', async () => {
    (request.defaults.adapter as any) = rejectWithStatus(500, { code: 5000, message: '服务异常' });
    await expect(request.get('/health', { silent: true })).rejects.toBeInstanceOf(ApiError);
    expect(messageError).not.toHaveBeenCalled();
  });

  it('并发多个 401 只发起一次续期，续期成功后各自重放原请求', async () => {
    let refreshCalls = 0;
    const calls: Record<string, number> = { a: 0, b: 0 };
    (request.defaults.adapter as any) = (config: any) => {
      if (config.url === '/auth/refresh') {
        refreshCalls += 1;
        return Promise.resolve({
          data: { code: 0, data: { user: { id: 1 }, csrfToken: 'tok' } },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        });
      }
      const key = config.url === '/a' ? 'a' : 'b';
      calls[key] += 1;
      if (calls[key] === 1) {
        return Promise.reject({
          response: { status: 401, data: { code: 5002, message: 'token 过期' } },
          message: '401',
          config,
        });
      }
      return Promise.resolve({
        data: { code: 0, data: { key } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      });
    };

    const results = await Promise.all([request.get('/a'), request.get('/b')]);
    expect(results).toEqual([{ code: 0, data: { key: 'a' } }, { code: 0, data: { key: 'b' } }]);
    expect(refreshCalls).toBe(1);
    expect(calls).toEqual({ a: 2, b: 2 });
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });

  it('业务码非 0 时 silent 请求不弹 Toast，但仍 reject ApiError', async () => {
    // 真实 axios 会把合并后的 config（含 silent）放进 res.config，这里需透传
    (request.defaults.adapter as any) = (config: any) =>
      Promise.resolve({
        data: { code: 2001, message: '静默业务失败' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      });
    await expect(request.get('/x', { silent: true })).rejects.toMatchObject({ code: 2001 });
    expect(messageError).not.toHaveBeenCalled();
  });

  it('401 且已在登录页时不重复跳转', async () => {
    window.history.replaceState({}, '', '/login');
    (request.defaults.adapter as any) = rejectWithStatus(401, { code: 5002, message: 'token 过期' });
    await expect(request.get('/employees')).rejects.toBeInstanceOf(ApiError);
    expect(redirectToLoginMock).not.toHaveBeenCalled();
  });
});

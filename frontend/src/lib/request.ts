import axios from 'axios';
import { Message } from '@arco-design/web-react';
import { useAuthStore } from '@/store/auth';
import { redirectToLogin, redirectToPasswordChange } from '@/lib/redirect';
import { getApiErrorMessage } from '@/lib/api-error';

export class ApiError extends Error {
  code: number;
  data?: any;
  /** 是否已由请求层弹出过错误提示；置 true 供调用方判断以避免重复 Toast */
  surfaced = false;

  constructor(code: number, message: string, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.data = data;
  }
}

/** 相同文案在窗口期内只弹一次，避免拦截器与调用方重复 Toast */
const RECENT_TOASTS = new Map<string, number>();
const TOAST_DEDUP_MS = 2000;

export function showErrorToast(message: string) {
  const now = Date.now();
  const last = RECENT_TOASTS.get(message);
  if (last !== undefined && now - last < TOAST_DEDUP_MS) {
    return;
  }
  RECENT_TOASTS.set(message, now);
  Message.error(message);
}

/**
 * 在调用方 catch 块中替代裸 `Message.error`：
 * 若错误已由请求拦截器提示过（error.surfaced），则不再重复弹窗。
 */
export function notifyError(error: any, fallback = '操作失败') {
  if (error?.surfaced) return;
  // axios 原始错误的 message 常是 "Request failed with status code 500"，优先取后端业务文案
  const backendMessage =
    error?.response?.data?.message || error?.response?.data?.data?.message;
  showErrorToast(backendMessage || getApiErrorMessage(error, fallback));
}

/**
 * 「会话已被其他设备顶下线」标记。
 *
 * 顶下线后前端要立刻登出并回登录页，此时 `POST /auth/logout` 以及所有在途请求
 * 必然连吃一串 401。若不拦，每条 401 都会弹一次「登录已过期」并各自发起整页
 * 跳转，把真正的原因（被顶下线）冲成一句无关的过期提示 —— 用户看到的就是
 * 「突然被踢出来，什么也没说」。
 */
let sessionKicked = false;

/** 由 socket 的 kicked_out 处理器在登出前调用 */
export function markSessionKicked() {
  sessionKicked = true;
}

/** 重新登录成功时复位（新会话不再处于「被顶」状态） */
export function clearSessionKicked() {
  sessionKicked = false;
}

/** 后端 jwt guard 对「被顶下线」与「token 过期」给的是不同文案，据此区分登录页提示 */
function isKickedMessage(message: string): boolean {
  return message.includes('其他设备') || message.includes('被迫下线');
}

/**
 * 请求级静默开关：`silent: true` 的请求失败时不弹 Toast、不整页跳登录。
 * 用于「会话探测」这类预期内会失败的调用（GET /auth/me）——登录页/未登录状态下
 * 探测失败是正常结果，弹「登录已过期」属于误导。
 */
declare module 'axios' {
  interface AxiosRequestConfig {
    silent?: boolean;
    /** 内部标记：本次请求不触发「静默续期 + 重放」，用于续期/登出这类自调用，防止递归 */
    __noAuthRetry?: boolean;
    /** 内部标记：原请求已因续期重放过一次（只重放一次，防无限循环） */
    __authRetried?: boolean;
  }
}

const request = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_BASE_URL || '/api/v1',
  withCredentials: true,
  timeout: 15000,
});

/** 当前是否已经在登录页：在登录页上再弹「登录已过期」并跳回 /login 是纯噪音 */
function isOnLoginPage(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/login');
}

// ===== CSRF（双提交校验）=====
// 后端对所有非安全方法校验 `X-CSRF-Token`：会话 Cookie 证明「是谁」，这个头证明
// 「请求来自本站页面」。token 有两个来源：登录响应下发（data.csrfToken）、
// 刷新页面后由 primeCsrfToken() 通过 GET /auth/csrf-token 补取。
//
// 刻意**不在请求拦截器里惰性取 token**：那会让每个写请求都挂在一个额外往返上，
// 取不到时还得分清「取 token 失败」和「请求本身失败」。现在的口径是
// 「有就带上，没有照发」—— 真缺了服务端会回 5012/5013，再由响应拦截器换一颗重放一次。
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_TOKEN_MISSING_CODE = 5012;
const CSRF_TOKEN_INVALID_CODE = 5013;
let csrfToken: string | null = null;
let csrfInFlight: Promise<string | null> | null = null;

/** 丢弃缓存里的 token（登出/换账号/服务端判无效） */
export function clearCsrfToken() {
  csrfToken = null;
  csrfInFlight = null;
}

/**
 * 主动补取 CSRF token（页面初始化、或服务端判 token 失效时调用）。
 * 失败返回 null 而不抛：拿不到 token 的后果是「写请求会 403」，
 * 那是一个具体的、能被用户看见并重试的失败，不该变成一个没人处理的 Promise rejection。
 */
export function primeCsrfToken(): Promise<string | null> {
  if (csrfToken) return Promise.resolve(csrfToken);
  // 并发去重：一屏同时触发多次只补取一次
  if (!csrfInFlight) {
    csrfInFlight = request
      .get('/auth/csrf-token')
      .then((body) => {
        // 响应拦截器已把信封拆开，这里拿到的是 { code, data: { token } }
        const token = (body as unknown as { data?: { token?: string } } | undefined)?.data?.token;
        csrfToken = typeof token === 'string' && token ? token : null;
        return csrfToken;
      })
      .catch(() => null)
      .finally(() => {
        csrfInFlight = null;
      });
  }
  return csrfInFlight;
}

request.interceptors.request.use((config) => {
  const method = String(config.method ?? 'get').toUpperCase();
  if (SAFE_METHODS.has(method)) return config;
  if (csrfToken) config.headers.set('X-CSRF-Token', csrfToken);
  return config;
});

// ===== 静默续期（「记住我 30 天」）=====
// access token 的 Cookie 只有 2 小时，勾选「记住我」时浏览器里还有一颗 HttpOnly 的
// refresh_token（30 天）。401 时先用它换一张新 access token 再重放原请求，用户无感；
// 换不到才按「会话过期」处理（弹提示 + 跳登录页）。
// 密码永远不落前端——续期能力完全由服务端 token 承担。
let authRefreshInFlight: Promise<boolean> | null = null;

/** 换发新的 access token；并发调用只打一次接口。换不到返回 false（不抛，交给调用方降级） */
export function refreshSession(): Promise<boolean> {
  if (!authRefreshInFlight) {
    authRefreshInFlight = request
      .post('/auth/refresh', null, { silent: true, __noAuthRetry: true })
      // 响应拦截器已拆信封，成功时拿到的是 { code, data: { user, csrfToken } }
      .then((body) => (body as unknown as { code?: number } | undefined)?.code === 0)
      .catch(() => false)
      .finally(() => {
        authRefreshInFlight = null;
      });
  }
  return authRefreshInFlight;
}

request.interceptors.response.use(
  (res) => {
    const data = res.data;
    if (data && typeof data === 'object' && 'code' in data) {
      if (data.code === 0) {
        // 登录（以及换发）响应里带新 token，直接接管，
        // 省掉每个写请求前多打一次 GET /auth/csrf-token
        const issued = (data as { data?: { csrfToken?: unknown } }).data?.csrfToken;
        if (typeof issued === 'string' && issued) csrfToken = issued;
        return data;
      }
      const err = new ApiError(data.code, data.message || '请求失败', data.data);
      const isMockUser = useAuthStore.getState().isMockUser;
      const isSilent = (res.config as { silent?: boolean } | undefined)?.silent === true;
      if (!isMockUser && !isSilent && data.code !== 5003) {
        showErrorToast(data.message || '请求失败');
      }
      err.surfaced = true;
      return Promise.reject(err);
    }
    return data;
  },
  async (err) => {
    // 文件导出（responseType: 'blob'）出错时后端返回的是 JSON Blob，先解析出业务文案
    let responseData: any = err.response?.data;
    if (typeof Blob !== 'undefined' && responseData instanceof Blob) {
      try {
        const text =
          typeof (responseData as any).text === 'function'
            ? await (responseData as any).text()
            : await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result ?? ''));
                reader.onerror = () => reject(reader.error);
                reader.readAsText(responseData);
              });
        responseData = JSON.parse(text);
        if (err.response) err.response.data = responseData;
      } catch {
        // 非 JSON 的错误响应保持原样
      }
    }
    const status = err.response?.status;
    const message = responseData?.message || err.message || '网络错误';
    const isMockUser = useAuthStore.getState().isMockUser;
    // 会话探测（/auth/me 等）标记 silent：失败由调用方自行决定后续动作，
    // 不在请求层弹提示——否则每次进入登录页/刷新未登录页面都会闪一次「登录已过期」
    const isSilent = (err.config as { silent?: boolean } | undefined)?.silent === true;
    // 401/403 里有一类不是「会话过期/越权」，而是「需要重新输密码」的预期失败：
    // 二级密码错(3014)、工资条需要先验证(3013)、原二级密码错(5019)、
    // 登录密码错(5020)、缺少原二级密码(5021)。这类错误必须交给调用方内联展示，
    // 既不能跳登录页，也不能弹「没有权限」盖掉真实原因。
    const errCode = responseData?.code;

    // 被其他设备顶下线：后续一切 401 都静默失败。跳转与提示由 kicked_out 处理器
    // 与登录页横幅统一承担，这里再弹一次「登录已过期」只会盖掉真实原因。
    if (status === 401 && sessionKicked) {
      const kickedError = new ApiError(401, message, err.response?.data);
      kickedError.surfaced = true;
      return Promise.reject(kickedError);
    }

    // CSRF 头缺失/失效（会话变更、Redis 重启清空了 token 列表、切换账号）：
    // 换一颗 token **重放一次**。可以安全重放 —— CSRF 守卫在 controller 之前就拒绝，
    // 请求一定没有产生任何副作用。只重放一次，第二次仍失败就按普通错误抛出去。
    const cfg = err.config as { __csrfRetried?: boolean } | undefined;
    if (
      cfg &&
      !cfg.__csrfRetried &&
      (errCode === CSRF_TOKEN_MISSING_CODE || errCode === CSRF_TOKEN_INVALID_CODE)
    ) {
      clearCsrfToken();
      const fresh = await primeCsrfToken();
      if (fresh) {
        return request({ ...err.config, __csrfRetried: true });
      }
    }

    // 3016 = 二级密码格式不合法，属表单校验，同样内联展示
    const INLINE_AUTH_ERROR_CODES = [3013, 3014, 3016, 5019, 5020, 5021];
    const isInlineAuthError =
      typeof errCode === 'number' && INLINE_AUTH_ERROR_CODES.includes(errCode);
    // 登录接口自身的 401（账号密码错）也只是表单错误，不该触发「登录已过期」跳转
    const isLoginRequest =
      typeof err.config?.url === 'string' &&
      (err.config.url === '/auth/login' || err.config.url.endsWith('/auth/login'));

    // 静默续期：access token 过期（2 小时）但「记住我」续期 token 仍在 → 换新票后重放一次。
    // 登录接口自身、续期/登出自身、登录页探测都不参与，避免无意义往返与递归。
    // 续期接口的判定同时看 URL：万一某个适配器/中间层丢了 config 上的内部标记，
    // 也不能让「续期请求自己 401 → 再续期」变成死循环（那是永久挂起，比报错更糟）。
    const authCfg = err.config as { __authRetried?: boolean; __noAuthRetry?: boolean; url?: string } | undefined;
    const isRefreshRequest =
      typeof authCfg?.url === 'string' && authCfg.url.includes('/auth/refresh');
    if (
      status === 401 &&
      authCfg &&
      !authCfg.__authRetried &&
      !authCfg.__noAuthRetry &&
      !isRefreshRequest &&
      !isMockUser &&
      !isLoginRequest &&
      !isOnLoginPage()
    ) {
      const refreshed = await refreshSession();
      if (refreshed) {
        // 新 csrfToken 已由续期响应的拦截器接管，重放会带上它
        return request({ ...err.config, __authRetried: true });
      }
    }

    if (status === 401) {
      // 401 一律视为会话失效：jwt guard 只在 token 缺失/过期/无效时回 401，
      // 密码类错误走 403/400。例外是「预期内的密码错误」、登录接口自身，
      // 以及 silent 探测请求 / 已经在登录页（跳回登录页本身没有意义）。
      //
      // 原因通过 URL 带给登录页：整页跳转会连同 Toast 一起冲掉，用户事后只看到
      // 一个空白的登录页，完全不知道自己是「过期」还是「被其他设备顶下线」。
      if (!isMockUser && !isInlineAuthError && !isLoginRequest && !isSilent && !isOnLoginPage()) {
        redirectToLogin(`/login?reason=${isKickedMessage(message) ? 'kicked' : 'expired'}`);
      }
    } else if (status === 403) {
      if (!isMockUser && errCode === 5023) {
        // 首次登录/重置密码后未改密：后端强制拦截，引导去个人中心改密
        redirectToPasswordChange();
      } else if (!isMockUser && !isInlineAuthError && !isSilent) {
        // 403 不只代表「越权」：原密码错误(5016)、账号停用(5014) 也是 403。
        // 只有真正的权限点不足(5003)或后端没给文案时才用兜底话术，
        // 否则「没有权限执行此操作」会盖掉真实原因，用户反复重试也无法自查。
        const fallback = errCode === 5003 || !err.response?.data?.message;
        showErrorToast(fallback ? '没有权限执行此操作' : message);
      }
    } else {
      if (!isMockUser && !isInlineAuthError && !isSilent) {
        showErrorToast(message);
      }
    }
    
    const apiError = new ApiError(status || -1, message, err.response?.data);
    apiError.surfaced = true;
    return Promise.reject(apiError);
  },
);

export default request;

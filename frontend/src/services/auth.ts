import request from '@/lib/request';

export interface LoginParams {
  username: string;
  password: string;
  /** 记住我：由服务端签发 30 天续期 token（HttpOnly Cookie），前端不存密码 */
  remember?: boolean;
}

export interface LoginResult {
  code: number;
  message?: string;
  data?: {
    user: {
      id: number;
      username: string;
      name: string;
      permissions: string[];
      mustChangePassword?: boolean;
    };
  };
}

/** 「登录设备」条目（token 原文不出服务端，id 是不可逆的短哈希） */
export interface LoginDevice {
  id: string;
  /** 可读设备名，如「Chrome · Windows」 */
  device: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
  /** 是否为发起本次请求的设备 */
  current: boolean;
}

export const authApi = {
  login(params: LoginParams): Promise<LoginResult> {
    return request.post('/auth/login', params);
  },
  // ===== 登录设备管理（「记住我」签发的续期凭据） =====
  /** 当前账号已登录的设备清单（current 标记本次请求所用的那台） */
  listDevices(): Promise<{ code: number; message?: string; data?: { list: LoginDevice[] } }> {
    return request.get('/auth/devices');
  },
  /** 下线指定设备（后端拒绝下线当前设备） */
  revokeDevice(id: string): Promise<{ code: number; message?: string }> {
    return request.delete(`/auth/devices/${encodeURIComponent(id)}`);
  },
  /** 退出其他设备：保留当前设备 */
  revokeOtherDevices(): Promise<{ code: number; message?: string; data?: { count: number } }> {
    return request.delete('/auth/devices');
  },
  /**
   * 查询当前登录用户：登录态探测，未登录时必然 401。
   * silent 保证「打开登录页/未登录刷新」不会被弹一个「登录已过期」，
   * 未登录的判定与跳转交给 ProtectedRoute / 调用方处理。
   */
  me(): Promise<LoginResult> {
    return request.get('/auth/me', { silent: true });
  },
  /**
   * 静默续期：用 HttpOnly 的 refresh_token 换新 access token。
   * 正常路径由请求拦截器自动调用，这里导出一份便于显式触发（如后台切回前台）。
   */
  refresh(): Promise<LoginResult> {
    return request.post('/auth/refresh', null, { silent: true, __noAuthRetry: true });
  },
  /**
   * 登出：必须打到后端才能吊销 HttpOnly 的 refresh_token，
   * 否则「记住我」会在退出后 30 天内把用户自动登录回来。
   */
  logout(): Promise<{ code: number; message?: string }> {
    return request.post('/auth/logout', null, { silent: true, __noAuthRetry: true });
  },
  changePassword(oldPassword: string, newPassword: string): Promise<{ code: number; message?: string }> {
    return request.post('/auth/change-password', { oldPassword, newPassword });
  },
  // ===== 隐私二级密码（工资条等高敏数据独立二次验证） =====
  getPrivacyPasswordStatus(): Promise<{ code: number; message?: string; data?: { enabled: boolean } }> {
    return request.get('/auth/privacy-password/status');
  },
  /** 已设置过二级密码时 oldPassword 必填（首次设置不传） */
  setPrivacyPassword(password: string, oldPassword?: string): Promise<{ code: number; message?: string }> {
    return request.post('/auth/privacy-password', { password, oldPassword });
  },
  /** 忘记二级密码：用登录密码核身后重置 */
  resetPrivacyPassword(loginPassword: string, password: string): Promise<{ code: number; message?: string }> {
    return request.post('/auth/privacy-password/reset', { loginPassword, password });
  },
};

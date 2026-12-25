'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { Form, Input, Button, Typography, Message, Alert, Checkbox } from '@arco-design/web-react';
import { authApi } from '@/services/auth';
import { useAuth } from '@/hooks/use-app-state';
import { useSystemInfo } from '@/hooks/use-system-info';

/**
 * 「记住我」：勾选后由服务端签发 30 天续期 token（HttpOnly Cookie），
 * access token 过期时静默续期。**密码绝不落本地**，localStorage 只存用户名，
 * 用于下次登录时回填。
 */
const REMEMBER_KEY = 'lx-remember-username';

export default function LoginPage() {
  const router = useRouter();
  const { setUser } = useAuth();
  const { info: systemInfo } = useSystemInfo();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // 默认保持登录 30 天：避免员工每天到公司还要先输账号密码耽误打卡；
  // 公用电脑可手动取消勾选，退出登录时也会立即撤销续期凭据。
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  // 每次失败自增，用于重放抖动动画（同一错误连续出现时也能再抖一次）
  const [errorSeq, setErrorSeq] = useState(0);
  // 会话被中断的原因（被其他设备顶下线 / 登录过期），由请求层与 socket 通过
  // `?reason=` 带过来：整页跳转会连 Toast 一起冲掉，不给横幅用户就什么都看不到
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const reason = new URLSearchParams(window.location.search).get('reason');
    if (reason === 'kicked') {
      setNotice('您的账号已在其他设备登录，当前设备已被强制退出，请重新登录。');
    } else if (reason === 'expired') {
      setNotice('登录状态已过期，请重新登录。');
    }
  }, []);

  // 回填上次记住的账号（仅用户名）
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(REMEMBER_KEY);
      if (saved) {
        setUsername(saved);
        setRemember(true);
      }
    } catch {
      // 隐私模式读不到就跳过，不影响登录
    }
  }, []);

  const canSubmit = username.trim().length > 0 && password.length > 0;

  const handleSubmit = async () => {
    if (!canSubmit || loading) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await authApi.login({ username: username.trim(), password, remember });
      if (res.code === 0 && res.data?.user) {
        // 勾选才记住账号；取消勾选要清掉旧值，否则会一直回填
        try {
          if (remember) window.localStorage.setItem(REMEMBER_KEY, username.trim());
          else window.localStorage.removeItem(REMEMBER_KEY);
        } catch {
          // 存储不可用不影响登录
        }
        setUser(res.data.user);
        if (res.data.user.mustChangePassword) {
          // 首次登录强制改密：直接进个人中心的修改密码 Tab
          Message.warning('首次登录请先修改初始密码');
          router.push('/profile?tab=password');
        } else {
          Message.success('登录成功');
          router.push('/');
        }
      } else {
        setErrorMsg(res.message || '登录失败');
        setErrorSeq((n) => n + 1);
      }
    } catch (e: any) {
      setErrorMsg(e.message || '登录失败');
      setErrorSeq((n) => n + 1);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="lx-login-page flex items-center justify-center relative">
      {/* 单栏居中登录：只保留中间的登录卡片 */}
      <div className="lx-login-main flex flex-col items-center justify-center">
        <div className="lx-login-card relative z-10 w-full max-w-[400px] mx-4 px-6 sm:px-8 py-9 rounded-xl bg-surface">
          <div className="flex flex-col items-center mb-7">
            {systemInfo.logoUrl ? (
              /**
               * 用 next/image 而非原生 <img>：自动写死 width/height，消除首屏布局抖动（CLS）。
               * 用 unoptimized 是因为 Logo 由后台配置，可能是任意 OSS/外链地址，
               * 无法预先列入 images.remotePatterns 白名单（产物仍是同一个 <img>，不影响观感）。
               */
              <Image
                src={systemInfo.logoUrl}
                alt="系统 Logo"
                width={56}
                height={56}
                unoptimized
                className="h-14 w-14 object-contain rounded-xl"
              />
            ) : (
              <div className="lx-login-logo flex h-14 w-14 items-center justify-center rounded-xl text-[26px] font-semibold text-white">
                {(systemInfo.name || '雷').charAt(0)}
              </div>
            )}
            <Typography.Title
              heading={1}
              style={{ textAlign: 'center', margin: '16px 0 0', fontWeight: 600, fontSize: 20 }}
            >
              {systemInfo.name}
            </Typography.Title>
          </div>

          {/* 会话中断原因横幅：被顶下线/过期都必须在登录页说清楚，不能只把人扔回来 */}
          {notice && (
            <Alert
              type="warning"
              content={notice}
              showIcon
              closable
              onClose={() => setNotice('')}
              style={{ margin: '0 0 16px' }}
            />
          )}

          {/* 焦点反馈只保留控件自身描边（见 globals.css 的 .lx-login-card scoped 规则）：
              整组光晕会让聚焦时多出一层覆盖整张卡片的浅蓝色块 */}
          <Form layout="vertical" onSubmit={handleSubmit}>
            <Form.Item label="姓名或工号">
              <Input
                size="large"
                placeholder="请输入姓名或工号"
                value={username}
                onChange={setUsername}
                onPressEnter={handleSubmit}
                autoComplete="username"
              />
            </Form.Item>
            <Form.Item label="密码">
              <Input.Password
                size="large"
                placeholder="请输入密码"
                value={password}
                onChange={setPassword}
                onPressEnter={handleSubmit}
                autoComplete="current-password"
              />
            </Form.Item>

            <div className="lx-login-options">
              <Checkbox checked={remember} onChange={setRemember}>
                保持登录 30 天（记住我）
              </Checkbox>
            </div>

            {errorMsg && (
              <Alert
                key={errorSeq}
                className="lx-login-error"
                type="error"
                content={errorMsg}
                style={{ margin: '0 0 16px' }}
              />
            )}

            <Button
              type="primary"
              long
              size="large"
              htmlType="submit"
              loading={loading}
              disabled={!canSubmit}
              style={{ fontWeight: 500 }}
            >
              {loading ? '登录中…' : '登录'}
            </Button>
          </Form>

          <div className="lx-login-tip">忘记密码请联系系统管理员重置</div>
        </div>

        <div className="lx-login-copyright relative z-10 mt-7 text-xs text-text-3">
          © 2026 {systemInfo.name}
        </div>
      </div>
    </div>
  );
}

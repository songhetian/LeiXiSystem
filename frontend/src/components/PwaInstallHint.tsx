'use client';

import { useEffect, useState } from 'react';
import { Button } from '@arco-design/web-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type Guidance = 'ios' | 'ios-wechat' | 'android' | 'android-wechat' | null;

const DISMISS_KEY = 'lx-pwa-install-dismissed';

/** 识别需要手动引导「添加到主屏幕」的移动端环境（Chrome 系自动提示走 beforeinstallprompt） */
function detectGuidance(ua: string): Guidance {
  const isIOS =
    /iphone|ipad|ipod/i.test(ua) ||
    (/Macintosh/i.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document);
  const isAndroid = /android/i.test(ua);
  const isWeChat = /MicroMessenger/i.test(ua);
  if (isIOS) return isWeChat ? 'ios-wechat' : 'ios';
  if (isAndroid) return isWeChat ? 'android-wechat' : 'android';
  return null;
}

function isStandaloneMode(): boolean {
  try {
    const displayMode = window.matchMedia?.('(display-mode: standalone)').matches === true;
    const iosStandalone =
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    return displayMode || iosStandalone;
  } catch {
    return false;
  }
}

const GUIDANCE_TEXT: Record<Exclude<Guidance, null>, string> = {
  ios: '添加到主屏幕：点击 Safari 底部「分享」按钮，选择「添加到主屏幕」，以后可从桌面图标直接进入打卡。',
  'ios-wechat':
    '当前在微信内打开，请点右上角「…」选择「在浏览器打开」，再用 Safari 的「分享 → 添加到主屏幕」。',
  android:
    '添加到主屏幕：点击浏览器右上角菜单，选择「添加到主屏幕」或「安装应用」，以后可从桌面图标直接打卡。',
  'android-wechat':
    '当前在微信内打开，请点右上角「…」选择「在浏览器打开」，再在浏览器菜单中选择「添加到主屏幕」。',
};

/**
 * 桌面快捷入口引导：
 * - Chrome/Edge 等支持 PWA 安装时，展示「安装到桌面」按钮；
 * - iOS Safari / Android 浏览器不触发 beforeinstallprompt，展示对应平台的「添加到主屏幕」步骤；
 * - 已安装（standalone 运行）或用户关闭后不渲染。
 */
export default function PwaInstallHint() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(true);
  const [standalone, setStandalone] = useState(true);
  const [guidance, setGuidance] = useState<Guidance>(null);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }
    setStandalone(isStandaloneMode());
    setGuidance(detectGuidance(window.navigator.userAgent || ''));
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPromptEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  if (dismissed || standalone) return null;
  if (!promptEvent && !guidance) return null;

  const install = async () => {
    if (!promptEvent) return;
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } finally {
      setPromptEvent(null);
    }
  };

  const close = () => {
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // 存储不可用不影响关闭
    }
    setDismissed(true);
  };

  if (promptEvent) {
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border-2 bg-bg-secondary px-4 py-2 text-sm text-text-2">
        <span className="min-w-0 flex-1">
          安装到桌面后可从桌面图标直接进入系统，配合保持登录 30 天可快速打卡。
        </span>
        <Button size="small" type="primary" onClick={() => void install()}>
          安装到桌面
        </Button>
        <Button size="small" type="text" onClick={close}>
          暂不
        </Button>
      </div>
    );
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border-2 bg-bg-secondary px-4 py-2 text-sm text-text-2">
      <span className="min-w-0 flex-1">{guidance ? GUIDANCE_TEXT[guidance] : ''}</span>
      <Button size="small" type="text" onClick={close}>
        知道了
      </Button>
    </div>
  );
}

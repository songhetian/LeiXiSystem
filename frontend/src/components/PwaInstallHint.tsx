'use client';

import { useEffect, useState } from 'react';
import { Button } from '@arco-design/web-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'lx-pwa-install-dismissed';

/**
 * 桌面快捷入口引导：浏览器支持 PWA 安装时（Chrome/Edge 等）给出一次提示，
 * 安装后可把系统固定到桌面/任务栏，配合保持登录 30 天实现快速打卡。
 * 不支持或用户已关闭时不渲染，避免打扰。
 */
export default function PwaInstallHint() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPromptEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  if (dismissed || !promptEvent) return null;

  const install = async () => {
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

  return (
    <div className="mb-3 flex items-center gap-3 rounded-lg border border-border-2 bg-bg-secondary px-4 py-2 text-sm text-text-2">
      <span className="flex-1">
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

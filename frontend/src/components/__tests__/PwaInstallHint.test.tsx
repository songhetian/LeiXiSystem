import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import PwaInstallHint from '@/components/PwaInstallHint';

const UA_DESKTOP_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const UA_IOS_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const UA_IOS_WECHAT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40';
const UA_ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const UA_ANDROID_WECHAT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 MicroMessenger/8.0.40';

let standaloneMatch = false;

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
}

function setIOSStandalone(value: boolean | undefined) {
  Object.defineProperty(window.navigator, 'standalone', { value, configurable: true });
}

beforeEach(() => {
  window.localStorage.clear();
  standaloneMatch = false;
  setUserAgent(UA_DESKTOP_CHROME);
  setIOSStandalone(undefined);
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: query === '(display-mode: standalone)' ? standaloneMatch : false,
    media: query,
    onchange: null,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
});

describe('PwaInstallHint — 添加到桌面引导', () => {
  it('iOS Safari 展示「分享 → 添加到主屏幕」步骤', () => {
    setUserAgent(UA_IOS_SAFARI);
    render(<PwaInstallHint />);

    expect(screen.getByText(/Safari 底部「分享」按钮/)).toBeInTheDocument();
    expect(screen.getByText(/添加到主屏幕/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '安装到桌面' })).not.toBeInTheDocument();
  });

  it('iOS 微信内置浏览器提示先在浏览器打开', () => {
    setUserAgent(UA_IOS_WECHAT);
    render(<PwaInstallHint />);

    expect(screen.getByText(/在浏览器打开/)).toBeInTheDocument();
  });

  it('Android 浏览器展示菜单「添加到主屏幕」步骤', () => {
    setUserAgent(UA_ANDROID_CHROME);
    render(<PwaInstallHint />);

    expect(screen.getByText(/浏览器右上角菜单/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '知道了' })).toBeInTheDocument();
  });

  it('Android 微信内置浏览器同样提示先在浏览器打开', () => {
    setUserAgent(UA_ANDROID_WECHAT);
    render(<PwaInstallHint />);

    expect(screen.getByText(/在浏览器打开/)).toBeInTheDocument();
  });

  it('已从桌面图标独立窗口运行时不展示引导', () => {
    setUserAgent(UA_IOS_SAFARI);
    standaloneMatch = true;
    render(<PwaInstallHint />);

    expect(screen.queryByText(/添加到主屏幕/)).not.toBeInTheDocument();
  });

  it('iOS standalone 标记为 true 时不展示引导', () => {
    setUserAgent(UA_IOS_SAFARI);
    setIOSStandalone(true);
    render(<PwaInstallHint />);

    expect(screen.queryByText(/添加到主屏幕/)).not.toBeInTheDocument();
  });

  it('用户关闭后不再展示', () => {
    setUserAgent(UA_IOS_SAFARI);
    window.localStorage.setItem('lx-pwa-install-dismissed', '1');
    render(<PwaInstallHint />);

    expect(screen.queryByText(/添加到主屏幕/)).not.toBeInTheDocument();
  });

  it('Chrome/Edge 触发 beforeinstallprompt 时展示安装按钮并可触发安装', async () => {
    render(<PwaInstallHint />);

    const event = new Event('beforeinstallprompt');
    const prompt = jest.fn().mockResolvedValue(undefined);
    Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome: 'accepted' }) });
    act(() => {
      window.dispatchEvent(event);
    });

    const button = await screen.findByRole('button', { name: '安装到桌面' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

import '@arco-design/web-react/dist/css/arco.css';
import './globals.css';
import './arco-overrides.css';
import Providers from './providers';
import TitleSync from '@/components/TitleSync';
import type { Metadata, Viewport } from 'next';

/**
 * iOS 添加到主屏幕后的启动画面（白底 + 居中 Logo）。
 * iOS 只认带 media 精确匹配的 link，尺寸取主流 iPhone / iPad 逻辑分辨率 × 像素比。
 */
const APPLE_SPLASH: Array<{ width: number; height: number; ratio: number }> = [
  { width: 750, height: 1334, ratio: 2 },
  { width: 828, height: 1792, ratio: 2 },
  { width: 1125, height: 2436, ratio: 3 },
  { width: 1170, height: 2532, ratio: 3 },
  { width: 1179, height: 2556, ratio: 3 },
  { width: 1206, height: 2622, ratio: 3 },
  { width: 1242, height: 2688, ratio: 3 },
  { width: 1284, height: 2778, ratio: 3 },
  { width: 1290, height: 2796, ratio: 3 },
  { width: 1536, height: 2048, ratio: 2 },
  { width: 1668, height: 2388, ratio: 2 },
  { width: 2048, height: 2732, ratio: 2 },
];

const appleStartupImages = APPLE_SPLASH.map(({ width, height, ratio }) => ({
  url: `/splash/apple-splash-${width}x${height}.png`,
  media: `(device-width: ${width / ratio}px) and (device-height: ${height / ratio}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: portrait)`,
}));

export const metadata: Metadata = {
  title: '雷犀管理系统',
  description: '考勤 · 算薪 · 员工管理',
  applicationName: '雷犀管理系统',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: '雷犀系统',
    statusBarStyle: 'default',
    startupImage: appleStartupImages,
  },
  icons: {
    icon: '/icons/icon-192x192.png',
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // 不做 maximumScale / userScalable 限制：禁用缩放违反 WCAG 2.1 SC 1.4.4 (AA)。
  // 文本必须可放大至 200% 而不丢失内容；iOS 聚焦自动放大改由输入框 16px 字号解决（见 globals.css）。
  themeColor: '#2e6f8e',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* 首帧防闪烁：解析本地主题，在 React 挂载前写入 html[data-theme] */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var k='lx_theme_mode';var m=localStorage.getItem(k);if(m!=='dark'&&m!=='light'&&m!=='system')m='system';var t=(m&&m!=='system')?m:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.setAttribute('data-theme',t);if(t==='dark'){document.addEventListener('DOMContentLoaded',function(){document.body.classList.add('arco-theme-dark')})}}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <TitleSync />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

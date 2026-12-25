import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '雷犀管理系统',
    short_name: '雷犀系统',
    description: '考勤 · 算薪 · 员工管理',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#2e6f8e',
    icons: [
      {
        src: '/icons/icon-192x192.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        src: '/icons/icon-512x512.png',
        sizes: '512x512',
        type: 'image/png',
      },
      {
        src: '/icons/icon-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    // 安装到桌面后，右键/长按图标可直接进入打卡页（配合默认 30 天保持登录实现一键打卡）
    shortcuts: [
      {
        name: '打卡',
        short_name: '打卡',
        description: '上班 / 下班打卡',
        url: '/attendance/mine?tab=punch',
        icons: [{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: '我的考勤',
        short_name: '考勤',
        description: '打卡、排班、补卡申请',
        url: '/attendance/mine',
        icons: [{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  };
}

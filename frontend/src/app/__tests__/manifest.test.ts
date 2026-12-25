import manifest from '@/app/manifest';

describe('PWA manifest', () => {
  it('包含打卡快捷入口，安装到桌面后可直接进入打卡页', () => {
    const m = manifest();
    expect(m.name).toBe('雷犀管理系统');
    const punch = (m.shortcuts ?? []).find((s) => s.name === '打卡');
    expect(punch?.url).toBe('/attendance/mine?tab=punch');
  });
});

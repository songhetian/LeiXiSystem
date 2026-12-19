'use client';

import { useEffect, useState } from 'react';
import { Tabs, Empty } from '@arco-design/web-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/hooks/use-app-state';

/**
 * 合并页的页内 Tab 容器。
 *
 * 页面合并成 13 个入口后，一组相关页面（如「考勤日报 / 月报 / 统计 / 申请审计」）
 * 共享同一个侧栏入口，靠这里切换。
 *
 * 关键行为：
 * - **URL 是真值**：`?tab=monthly` 决定当前 Tab，刷新/收藏/通知链接都能回到同一视图；
 *   用 `router.replace` 换 Tab，不新增页签、不产生历史记录噪音。
 * - **懒挂载 + 访问过就保活**：进页面只请求当前 Tab；切走再切回保留筛选条件
 *   （数据本身还有 SWR 缓存，不会重复打接口）。
 * - **按权限裁剪 Tab**：只有「角色权限」没有「用户管理」权限的人，进来只看到他有的那个。
 */

export interface MergedTab {
  key: string;
  label: string;
  /** 缺省视为登录即可见 */
  permission?: string;
  render: () => React.ReactNode;
}

export interface MergedTabsProps {
  tabs: MergedTab[];
  /** 无任何 Tab 权限时的空态文案 */
  emptyText?: string;
}

export default function MergedTabs({ tabs, emptyText = '当前账号没有可访问的内容' }: MergedTabsProps) {
  const router = useRouter();
  const pathname = usePathname() || '/';
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];

  const visible = tabs.filter((tab) => !tab.permission || permissions.includes(tab.permission));

  const requested = searchParams.get('tab');
  const active = visible.find((tab) => tab.key === requested)?.key ?? visible[0]?.key;

  // 访问过的 Tab 保持挂载：来回切不丢筛选条件与滚动位置
  const [visited, setVisited] = useState<string[]>([]);
  useEffect(() => {
    if (!active) return;
    setVisited((prev) => (prev.includes(active) ? prev : [...prev, active]));
  }, [active]);

  const handleChange = (key: string) => {
    // 切 Tab 只保留 tab 参数：筛选条件（status / departmentId 等）由各 Tab 自己写进 URL，
    // 若连同旧 Tab 的条件一起带过去，会被新 Tab 的 useUrlFilters 读走导致筛选串页
    router.replace(`${pathname}?tab=${encodeURIComponent(key)}`, { scroll: false });
  };

  if (visible.length === 0) {
    return (
      <div className="lx-merged-empty">
        <Empty description={emptyText} />
      </div>
    );
  }

  return (
    <div className="lx-merged-tabs">
      <Tabs activeTab={active} onChange={handleChange} type="line">
        {visible.map((tab) => (
          <Tabs.TabPane key={tab.key} title={tab.label}>
            {visited.includes(tab.key) || tab.key === active ? tab.render() : null}
          </Tabs.TabPane>
        ))}
      </Tabs>
    </div>
  );
}

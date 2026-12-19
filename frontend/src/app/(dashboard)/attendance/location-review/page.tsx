import { redirect } from 'next/navigation';

/**
 * 已合并进「/attendance/punch-settings」，旧地址保留重定向：
 * 书签、通知里的历史链接、后端生成的通知 path 都不会 404。
 */
export default function Page() {
  redirect('/attendance/punch-settings?tab=location-review');
}

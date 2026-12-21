/**
 * 通知类型展示元数据 —— 单一来源。
 *
 * 顶栏下拉（components/NotificationDropdown.tsx）与通知中心列表页
 * （features/notification/pages/list.tsx）共用。此前两处各自维护映射，
 * 同一业务类型在两个界面颜色不一致（考勤一处紫一处绿、系统一处橙一处灰）。
 *
 * color 为 Arco `<Tag>` 预设色名；新增类型必须在此登记。
 */
export interface NotificationTypeMeta {
  label: string;
  color: string;
}

export const NOTIFICATION_TYPE_META: Record<string, NotificationTypeMeta> = {
  approval: { label: '审批', color: 'arcoblue' },
  /** 审批超时提醒（approval-reminder.service.ts 的独立 type，曾漏登记 → 界面露出 approval_overdue 原始码） */
  approval_overdue: { label: '审批超时', color: 'red' },
  payslip: { label: '薪资', color: 'green' },
  system: { label: '系统', color: 'orange' },
  attendance: { label: '考勤', color: 'purple' },
  broadcast: { label: '公告', color: 'orangered' },
  notice: { label: '通知', color: 'gray' },
};

/**
 * 未登记类型的兜底：**必须给中文**。
 *
 * 直接回显 type 原始码（如 `approval_overdue`）会让中文后台里冒出一串英文，
 * 用户既看不懂也不知道该找谁；宁可退化成中性的「通知」。
 */
const UNKNOWN_TYPE_META: NotificationTypeMeta = { label: '通知', color: 'gray' };

export function notificationTypeMeta(type?: string | null): NotificationTypeMeta {
  if (!type) return UNKNOWN_TYPE_META;
  return NOTIFICATION_TYPE_META[type] ?? UNKNOWN_TYPE_META;
}

/** 通知可跳转的业务对象（后端写入 relatedType/relatedId 时才有） */
export interface NotificationRef {
  type: string;
  relatedType?: string | null;
  relatedId?: number | null;
}

/**
 * 通知 → 业务页面路径。
 *
 * 通知条目不跳转等于「只能看不能办」——用户看到「审批已超时」还得自己找菜单。
 * 后端各业务落库时的 relatedType 是这里的唯一依据（见 approval.service /
 * vacation.service / payroll.service / broadcast.service）；没有关联对象时
 * 按 type 退到该业务的列表页，仍无对应页面则返回 undefined（点击只标已读）。
 */
export function notificationTargetPath(item: NotificationRef): string | undefined {
  const relatedId = item.relatedId ?? undefined;
  switch (item.relatedType) {
    case 'approval_instance':
      // 审批实例详情：动态路由
      return relatedId ? `/approval/instances/${relatedId}` : '/approval/mine?tab=todo';
    case 'approval_overdue':
      // 超时提醒是「一批待办」的汇总，没有单一实例，回待办列表
      return '/approval/mine?tab=todo';
    case 'leave_record':
      return '/attendance/vacation?tab=leave';
    case 'payroll_run':
      // 工资条发布通知的接收人是员工，跳「我的工资条」
      return '/payroll/my-payslips';
    case 'broadcast':
      return '/broadcasts';
  }

  switch (item.type) {
    case 'approval':
    case 'approval_overdue':
      return '/approval/mine?tab=todo';
    case 'attendance':
      return '/attendance/vacation?tab=leave';
    case 'payslip':
      return '/payroll/my-payslips';
    case 'broadcast':
      return '/broadcasts';
    default:
      return undefined;
  }
}


/** 通知状态变更广播：通知中心与顶栏下拉共享，避免一边已读另一边角标还停在旧数字 */
export const NOTIFICATION_REFRESH_EVENT = 'notification:refresh';

export type NotificationRefreshSource = 'page' | 'dropdown';

export function notifyNotificationChanged(source: NotificationRefreshSource): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(NOTIFICATION_REFRESH_EVENT, { detail: { source } }),
  );
}

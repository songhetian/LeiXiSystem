import request from '@/lib/request';

/** 首页「待办事项」条目（服务端按 approval:todo:view 权限裁剪，无权限为 []） */
export interface DashboardTodoItem {
  id: number;
  instanceId: number;
  title: string;
  createdAt: string;
}

/** 首页「最新通知」条目 */
export interface DashboardNotificationItem {
  id: number;
  title: string;
  type: string;
  read: boolean;
  createdAt: string;
}

/** 首页「我的申请进度」条目 */
export interface DashboardSubmissionItem {
  id: number;
  title: string;
  status: string;
  createdAt: string;
}

/** 首页「本周考勤概览」（无员工档案时为 null） */
export interface DashboardMyWeek {
  workDays: number;
  lateDays: number;
  absentDays: number;
  avgWorkHours: number;
}

/**
 * 部门筛选上下文：前端据此限定部门下拉的可选范围，并显示当前口径。
 * `appliedIds === null` 表示全公司（未筛选）。
 */
export interface DashboardDepartmentScope {
  all: boolean;
  visibleIds: number[];
  appliedIds: number[] | null;
}

/** 首页「今日考勤异常」条目（管理员首屏直接处理） */
export interface DashboardExceptionItem {
  id: number;
  employeeId: number;
  employeeName: string;
  departmentName: string | null;
  status: string;
  lateMinutes: number;
  earlyMinutes: number;
  missingIn: boolean;
  missingOut: boolean;
}

export interface DashboardStats {
  employeeCount: number;
  attendanceCount: number;
  todayLateCount: number;
  monthOvertimeHours: number;
  pendingApprovals: number;
  /**
   * 后端目前恒为 null（薪资核算未接入统计接口），工作台已不再展示该字段；
   * 保留声明是为了兼容接口出参，取到非空值前不要拿它渲染金额。
   */
  monthlySalary: number | null;
  employeeId: number | null;
  /** 待办前 4 条：无权限/异常时为 []（服务端静默降级，避免 403 噪音）；旧后端无此字段 */
  todoTop?: DashboardTodoItem[] | null;
  /** 最新 3 条通知；异常时为 []；旧后端无此字段 */
  notificationTop?: DashboardNotificationItem[] | null;
  /** 最近 3 条我的申请；异常时为 []；旧后端无此字段 */
  mySubmissionsTop?: DashboardSubmissionItem[] | null;
  /** 本周考勤概览：无员工档案为 null，无日报为全 0；旧后端无此字段 */
  myWeek?: DashboardMyWeek | null;
  /** 今日考勤异常前 5 条；旧后端无此字段 */
  todayExceptions?: DashboardExceptionItem[] | null;
  /** 部门筛选上下文；旧后端无此字段（按全公司处理） */
  departmentScope?: DashboardDepartmentScope | null;
}

export interface DashboardStatsResult {
  code: number;
  message?: string;
  data?: DashboardStats;
}

export interface DepartmentStat {
  id: number;
  name: string;
  count: number;
}

export interface AttendanceTrendPoint {
  date: string;
  present: number;
  absent: number;
  late: number;
  leave: number;
}

export const dashboardApi = {
  /** 不传 departmentId = 全公司（受限用户为其可见范围） */
  getStats(departmentId?: number): Promise<DashboardStatsResult> {
    return request.get('/dashboard/stats', {
      params: departmentId ? { departmentId } : undefined,
    });
  },
  getDepartmentStats(
    departmentId?: number,
  ): Promise<{ code: number; message?: string; data?: DepartmentStat[] }> {
    return request.get('/dashboard/department-stats', {
      params: departmentId ? { departmentId } : undefined,
    });
  },
  getAttendanceTrend(
    days = 7,
    departmentId?: number,
  ): Promise<{ code: number; message?: string; data?: AttendanceTrendPoint[] }> {
    return request.get('/dashboard/attendance-trend', {
      params: departmentId ? { days, departmentId } : { days },
    });
  },
};

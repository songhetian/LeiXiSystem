import request from '@/lib/request';

// ========== 考勤申请聚合审计（批次六） ==========

export interface AttendanceAuditRow {
  recordType: 'leave' | 'overtime';
  id: number;
  employeeId: number;
  employeeName: string;
  employeeNo: string;
  departmentId: number | null;
  departmentName: string;
  businessTypeName: string;
  status: string;
  approvalInstanceId: number | null;
  approvalNote: string | null;
  createdAt: string;
  reason: string | null;
  startDate: string | null;
  endDate: string | null;
  days: number | null;
  overtimeDate: string | null;
  hours: number | null;
}

export interface AttendanceAuditParams {
  page?: number;
  pageSize?: number;
  status?: string;
  recordType?: string;
  departmentId?: number;
  keyword?: string;
  vacationTypeId?: number;
  startDate?: string;
  endDate?: string;
}

export interface AttendanceAuditResult {
  code: number;
  message?: string;
  data?: {
    list: AttendanceAuditRow[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== 考勤日报 ==========

/**
 * 考勤日报行：字段以后端 Prisma 原始出参为准（`employee` / `shift` 嵌套）。
 * 早期前端按扁平字段（employeeNo/date/checkIn/workHours）读取，与接口实际结构不符，
 * 导致工号、姓名、日期、打卡时间整列空白，导出也是空列。
 */
export interface DailyRecord {
  id: number;
  employeeId: number;
  /** 工作日（Date 序列化串） */
  workDate: string;
  shiftId?: number | null;
  firstPunch?: string | null;
  lastPunch?: string | null;
  punchCount?: number;
  lateMinutes?: number;
  earlyMinutes?: number;
  absentMinutes?: number;
  overtimeMinutes?: number;
  /** 外出时长（分钟）：围栏外打卡且有已通过的外出审批时计入 */
  outingMinutes?: number;
  /** 出差时长（分钟）：围栏外打卡且有已通过的出差审批时计入 */
  tripMinutes?: number;
  leaveDays?: string | number;
  unpaidLeaveDays?: string | number;
  status: string;
  makeupReason?: string | null;
  employee?: {
    id?: number;
    employeeNo: string;
    name: string;
    department?: { id: number; name: string } | null;
  } | null;
  shift?: { id: number; name: string; startTime?: string; endTime?: string } | null;
}

export interface DailyListParams {
  page?: number;
  pageSize?: number;
  employeeId?: number;
  departmentId?: number;
  startDate?: string;
  endDate?: string;
  status?: string;
}

export interface DailyListResult {
  code: number;
  message?: string;
  data?: {
    list: DailyRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

export interface RecalcParams {
  employeeId?: number;
  startDate: string;
  endDate: string;
}

export interface RecalcResult {
  code: number;
  message?: string;
  data?: {
    /** 后端 /attendance/daily/recalc 返回的实际重算条数字段名是 count */
    count: number;
    taskId?: number;
  };
}

// ========== 考勤月报 ==========

export interface MonthlyRecordEmployee {
  id: number;
  employeeNo: string;
  name: string;
  department: { id: number; name: string };
}

export interface MonthlyRecord {
  id: number;
  employeeId: number;
  employeeNo: string;
  employeeName: string;
  departmentName: string;
  month: string;
  workDays: number;
  normalDays: number;
  abnormalDays: number;
  leaveDays: number;
  absentDays: number;
  overtimeHours: number;
  /** 加班按日类型拆分（小时）：算薪分别取 1.5 / 2 / 3 倍 */
  overtimeWeekdayHours?: number;
  overtimeWeekendHours?: number;
  overtimeHolidayHours?: number;
  totalWorkHours: number;
  lateCount: number;
  earlyCount: number;
  leaveMinutes: number;
  /** 其中无薪假分钟数：只有无薪假会取消全勤奖 */
  unpaidLeaveMinutes?: number;
  /** 休息天数（含法定节假日），钉钉月报同字段 */
  restDays?: number;
  /** 应出勤天数（含请假/旷工，不含休息日）与出勤率（百分比） */
  shouldWorkDays?: number;
  attendanceRate?: number;
  /** 迟到累计折算的旷工天数（独立字段，不并入 absentDays） */
  lateToAbsentDays?: number;
  /** 当月累计工作时长（分钟） */
  workMinutes?: number;
  /** 外出时长（小时）：汇总自日报 outingMinutes */
  outingHours?: number;
  /** 出差时长（小时）：汇总自日报 tripMinutes */
  tripHours?: number;
  /** 严重迟到 / 旷工迟到：是 lateCount 的子集，不叠加计数 */
  seriousLateCount?: number;
  seriousLateMinutes?: number;
  absentLateCount?: number;
  /** 上班缺卡 / 下班缺卡次数（钉钉分两列） */
  missingInCount?: number;
  missingOutCount?: number;
  /** 加班按「补偿方式 × 日类型」分桶（来自已批加班申请） */
  compTimeWeekdayHours?: number;
  compTimeWeekendHours?: number;
  compTimeHolidayHours?: number;
  overtimePayWeekdayHours?: number;
  overtimePayWeekendHours?: number;
  overtimePayHolidayHours?: number;
  /** 请假按假期类型分桶的明细 */
  leaveDetails?: MonthlyLeaveDetail[];
  status: string;
  confirmedBy?: number | null;
  confirmedAt?: string | null;
  employee?: MonthlyRecordEmployee;
}

/** 月报请假明细（按假期类型分桶） */
export interface MonthlyLeaveDetail {
  vacationTypeCode: string;
  vacationTypeName: string;
  minutes: number;
  days: number;
  unit: 'day' | 'hour' | string;
  unpaidMinutes: number;
}

/** 逐日格视图：每人每天一格 + 当天事件（钉钉「考勤结果」列） */
export interface DailyGridCell {
  date: string;
  status: string | null;
  text: string;
  lateMinutes?: number;
  earlyMinutes?: number;
  workMinutes?: number;
  events: string[];
}

export interface DailyGridRow {
  employeeId: number;
  employeeNo: string;
  name: string;
  departmentName: string | null;
  summary: {
    workDays: number;
    restDays: number;
    workMinutes: number;
    lateCount: number;
    seriousLateCount: number;
    absentLateCount: number;
    absentDays: number;
    missingInCount: number;
    missingOutCount: number;
    overtimeHours: number;
  };
  days: DailyGridCell[];
}

export interface DailyGridResult {
  code: number;
  message?: string;
  data?: { month: string; dates: string[]; rows: DailyGridRow[] };
}

/** 调休分来源余额（ADR-0044） */
export interface CompTimeSourceBalance {
  source: string;
  accruedDays: number;
  usedDays: number;
  balanceDays: number;
}

/** 调休余额（总额 + 分来源明细，ADR-0044） */
export interface CompTimeBalance {
  accruedHours: number;
  usedHours: number;
  balanceHours: number;
  bySource?: CompTimeSourceBalance[];
  overtimeRecords: { date: string; hours: number }[];
  leaveRecords: { date: string; typeName: string; hours: number }[];
}

/** 加班补偿覆盖规则（ADR-0044）：部门/员工，字段为空表示跟随上级 */
export interface OvertimeRuleRow {
  id: number;
  scope: 'department' | 'employee';
  targetId: number;
  targetName: string;
  parentId?: number | null;
  departmentId?: number | null;
  compensationMode: 'keep' | 'auto_comp_time' | 'auto_overtime_pay' | null;
  overtimeRate: number | null;
  weekdayRate: number | null;
  weekendRate: number | null;
  holidayRate: number | null;
  remark?: string | null;
  updatedBy?: number | null;
  updatedAt?: string;
}

export interface OvertimeRulesResult {
  global: {
    overtimeRate: number | null;
    overtimeWeekdayRate: number | null;
    overtimeWeekendRate: number | null;
    overtimeHolidayRate: number | null;
    overtimeCompensationMode: string | null;
    overtimeKeepExpireAction: string | null;
    resignPendingAction: string | null;
    compTimeCashoutRate: number | null;
    compTimeCashableSources: string | null;
  };
  departments: OvertimeRuleRow[];
  employees: OvertimeRuleRow[];
  options?: {
    departments: { id: number; name: string; parentId?: number | null }[];
    employees: { id: number; name: string; employeeNo: string; departmentId: number }[];
    employeeTotal?: number;
  };
}

/** 员工覆盖目标搜索分页结果 */
export interface OvertimeRuleEmployeeOptionsResult {
  list: { id: number; name: string; employeeNo: string; departmentId: number }[];
  total: number;
  page: number;
  pageSize: number;
}

/** 休假额度变动流水（含调休来源分账明细） */
export interface BalanceChangeRow {
  id: number;
  employeeId: number;
  changeType: string;
  amount: string | number;
  balanceBefore: string | number;
  balanceAfter: string | number;
  reason?: string | null;
  source?: string | null;
  sourceBreakdown?: Record<string, number> | null;
  referenceType?: string | null;
  referenceId?: number | null;
  createdAt?: string;
  balance?: { vacationType?: { id: number; code: string; name: string } | null } | null;
}

export interface OvertimeRuleUpsertDto {
  compensationMode?: 'keep' | 'auto_comp_time' | 'auto_overtime_pay' | null;
  overtimeRate?: number | null;
  weekdayRate?: number | null;
  weekendRate?: number | null;
  holidayRate?: number | null;
  remark?: string | null;
}

/** 离职结算单（ADR-0044） */
export interface ResignSettlementDetailSource {
  source: string;
  accruedDays: number;
  usedDays: number;
  balanceDays: number;
  cashable: boolean;
  cashoutDays: number;
  cashoutAmount: number;
  clearedDays: number;
}

export interface ResignSettlement {
  id: number;
  employeeId: number;
  resignDate: string;
  settledAt: string;
  overtimePayHours: number | string;
  cashoutDays: number | string;
  cashoutAmount: number | string;
  clearedDays: number | string;
  detail?: {
    pendingAction?: string;
    cashoutRate?: number;
    cashableSources?: string[];
    sources?: ResignSettlementDetailSource[];
  } | null;
  settledBy?: number | null;
}

/** 考勤组（钉钉式「一组共享默认班次的人」） */
export interface AttendanceGroup {
  id: number;
  code: string;
  name: string;
  departmentId?: number | null;
  department?: { id: number; name: string } | null;
  shiftId?: number | null;
  shift?: { id: number; name: string; startTime: string; endTime: string } | null;
  leaderId?: number | null;
  /** 轮转班次序列（钉钉「排班周期」）：按周期依次轮换，为空则整组用默认班次 */
  rotationShiftIds?: number[] | null;
  rotationCycleDays?: number;
  status: string;
  description?: string | null;
  employeeCount?: number;
}

export interface MonthlyListParams {
  page?: number;
  pageSize?: number;
  employeeId?: number;
  departmentId?: number;
  month?: string;
  status?: string;
}

export interface MonthlyGenerateResult {
  code: number;
  message?: string;
  data?: {
    count?: number;
  };
}

export interface MonthlyConfirmResult {
  code: number;
  message?: string;
}

export interface MonthlyListResult {
  code: number;
  message?: string;
  data?: {
    list: MonthlyRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== 班次管理 ==========

export interface Shift {
  id: number;
  name: string;
  startTime: string;
  endTime: string;
  isNextDay: boolean;
  restDuration?: number;
  lateThreshold?: number;
  earlyThreshold?: number;
  useGlobalThreshold?: boolean;
  color?: string;
  departmentId?: number | null;
  department?: { id: number; name: string } | null;
  description?: string;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ShiftCreateDto {
  name: string;
  startTime: string;
  endTime: string;
  isNextDay?: boolean;
  restDuration?: number;
  lateThreshold?: number;
  earlyThreshold?: number;
  useGlobalThreshold?: boolean;
  color?: string;
  departmentId?: number | null;
  description?: string;
  isActive?: boolean;
}

export interface ShiftUpdateDto extends Partial<ShiftCreateDto> {}

export interface ShiftListResult {
  code: number;
  message?: string;
  data?: {
    list: Shift[];
    total: number;
  };
}

export interface ShiftResult {
  code: number;
  message?: string;
  data?: Shift;
}

// ========== 排班管理 ==========

export interface Schedule {
  id: number;
  employeeId: number;
  shiftId: number;
  workDate: string;
  employee?: {
    id: number;
    employeeNo: string;
    name: string;
  };
  shift?: Shift;
}

export interface ScheduleCreateDto {
  employeeId: number;
  shiftId: number;
  workDate: string;
}

export interface ScheduleUpdateDto {
  employeeId?: number;
  shiftId?: number;
  workDate?: string;
}

export interface ScheduleBatchDto {
  items: ScheduleCreateDto[];
}

export interface ScheduleListParams {
  page?: number;
  pageSize?: number;
  employeeId?: number;
  startDate?: string;
  endDate?: string;
}

export interface ScheduleListResult {
  code: number;
  message?: string;
  data?: {
    list: Schedule[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// 部门×月份排班矩阵：返回部门在职员工 + 范围内排班（含班次）
export interface ScheduleMatrixEmployee {
  id: number;
  employeeNo: string;
  name: string;
  departmentId: number;
}

export interface ScheduleMatrixParams {
  departmentId?: number;
  startDate?: string;
  endDate?: string;
}

export interface ScheduleMatrixResult {
  code: number;
  message?: string;
  data?: {
    employees: ScheduleMatrixEmployee[];
    schedules: Schedule[];
  };
}

export interface ScheduleResult {
  code: number;
  message?: string;
  data?: Schedule & {
    /** 保存成功但因月报已确认等原因未能重算日报的天数（>0 时前端需提示） */
    recalcSkipped?: number;
  };
}

export interface BatchResult {
  code: number;
  message?: string;
  data?: {
    count: number;
    /** 批量写入成功但未重算日报的条数（月报已确认时后端跳过重算） */
    recalcSkipped?: number;
  };
}

// ========== 打卡设备管理 ==========

export interface PunchDevice {
  id: number;
  name: string;
  deviceNo: string;
  ipAddress: string;
  port: number;
  apiKey?: string;
  enabled: boolean;
  lastSyncTime?: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PunchDeviceCreateDto {
  name: string;
  deviceNo: string;
  ipAddress: string;
  port?: number;
  apiKey?: string;
  enabled?: boolean;
}

export interface PunchDeviceUpdateDto {
  name?: string;
  deviceNo?: string;
  ipAddress?: string;
  port?: number;
  apiKey?: string;
  enabled?: boolean;
}

export interface PunchDeviceListResult {
  code: number;
  message?: string;
  data?: {
    list: PunchDevice[];
    total: number;
  };
}

export interface PunchDeviceResult {
  code: number;
  message?: string;
  data?: PunchDevice;
}

// ========== 休假额度 ==========

export interface VacationType {
  id: number;
  code: string;
  name: string;
  baseDays?: number;
  /** 有薪假（年假/病假等）不取消全勤奖；无薪假（事假等）取消 */
  isPaid?: boolean;
  enabled?: boolean;
  sortOrder?: number;
  carryOverRatio?: number | null;
  carryOverMaxDays?: number | null;
  seniorityRule?: { minYears?: number; maxYears?: number; days: number }[] | null;
  /** 月假额度：12 个元素，依次对应 1~12 月的每日额度（单位天）；null/缺省表示非月假类型 */
  monthlyDays?: number[] | null;
}

export interface VacationTypeCreateDto {
  code: string;
  name: string;
  baseDays?: number;
  isPaid?: boolean;
  enabled?: boolean;
  sortOrder?: number;
  carryOverRatio?: number | null;
  carryOverMaxDays?: number | null;
  seniorityRule?: { minYears?: number; maxYears?: number; days: number }[] | null;
  monthlyDays?: number[] | null;
}

export interface VacationBalance {
  id: number;
  employeeId: number;
  vacationTypeId: number;
  year: number;
  /** 抵扣月份（1~12）；月假类型按月建额度，非月假为 0 表示全年额度 */
  month: number;
  totalDays: number;
  usedDays: number;
  vacationType: VacationType;
  employee?: {
    id: number;
    employeeNo: string;
    name: string;
    department?: { id: number; name: string } | null;
  };
}

export interface BalanceListResult {
  code: number;
  message?: string;
  data?: {
    list: VacationBalance[];
    total: number;
  };
}

// ========== 请假记录 ==========

export interface LeaveRecord {
  id: number;
  employeeId: number;
  vacationTypeId: number;
  startDate: string;
  endDate: string;
  days: number;
  /** 抵扣月份（1~12），月假类型请假必填 */
  month?: number | null;
  reason: string;
  status: 'pending' | 'approving' | 'approved' | 'rejected' | 'cancelled';
  vacationType?: VacationType;
  employee?: {
    id: number;
    employeeNo: string;
    name: string;
  };
}

export interface LeaveCreateDto {
  employeeId: number;
  vacationTypeId: number;
  startDate: string;
  endDate: string;
  days: number;
  /** 抵扣月份（1~12），月假类型必填 */
  month?: number;
  reason: string;
}

export interface LeaveListParams {
  page?: number;
  pageSize?: number;
  employeeId?: number;
  status?: string;
  /** 按请假开始日期过滤（YYYY-MM-DD） */
  startDate?: string;
  /** 按请假结束日期过滤（YYYY-MM-DD） */
  endDate?: string;
}

export interface LeaveListResult {
  code: number;
  message?: string;
  data?: {
    list: LeaveRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== 加班记录 ==========

/** 加班补偿方式：转调休 / 转加班费 / pending 保留待选（ADR-0042/0043） */
export type OvertimeCompensation = 'comp_time' | 'overtime_pay' | 'pending';

export interface OvertimeRecord {
  id: number;
  employeeId: number;
  overtimeDate: string;
  startTime: string;
  endTime: string;
  hours: number;
  compensation?: OvertimeCompensation;
  reason?: string;
  status: 'pending' | 'approving' | 'approved' | 'rejected' | 'cancelled';
  employee?: {
    id: number;
    employeeNo: string;
    name: string;
  };
}

export interface OvertimeCreateDto {
  employeeId: number;
  overtimeDate: string;
  startTime: string;
  endTime: string;
  hours: number;
  compensation?: OvertimeCompensation;
  reason?: string;
}

export interface OvertimeListParams {
  page?: number;
  pageSize?: number;
  employeeId?: number;
  status?: string;
}

export interface OvertimeListResult {
  code: number;
  message?: string;
  data?: {
    list: OvertimeRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== 考勤统计（月假，员工×月份） ==========

export interface AttendanceStatRow {
  employeeId: number;
  employeeNo: string;
  name: string;
  departmentId: number | null;
  departmentName: string;
  /** 应休天数 */
  totalDays: number;
  /** 已休天数 */
  usedDays: number;
  /** 剩余天数 */
  remainingDays: number;
  /** 加班时长（小时） */
  overtimeHours: number;
}

export interface AttendanceStatParams {
  year?: number;
  month?: number;
  departmentId?: number;
  employeeId?: number;
  keyword?: string;
}

export interface AttendanceStatResult {
  code: number;
  message?: string;
  data?: {
    rows: AttendanceStatRow[];
    total: number;
  };
}

// ========== 补卡申请 ==========

// 补卡类型值域与后端 punch-makeup-type.ts 保持一致：
// 领域规则 C3 只有上班卡（当日首次打卡）/ 下班卡（当日最后一次打卡）两种。
export type PunchMakeupType = 'check_in' | 'check_out';

export interface PunchMakeupRecord {
  id: number;
  employeeId: number;
  employeeName?: string;
  punchDate: string;
  punchType: PunchMakeupType;
  originalTime?: string;
  makeupTime?: string;
  reason: string;
  status: 'pending' | 'approving' | 'approved' | 'rejected';
  approvalInstanceId?: number | null;
  approverId?: number | null;
  approvedAt?: string | null;
  approvalNote?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface MakeupCreateDto {
  punchDate: string;
  punchType: PunchMakeupType;
  originalTime?: string;
  makeupTime?: string;
  reason: string;
}

export interface MakeupListParams {
  page?: number;
  pageSize?: number;
  employeeId?: number;
  status?: string;
  startDate?: string;
  endDate?: string;
}

export interface MakeupListResult {
  code: number;
  message?: string;
  data?: {
    list: PunchMakeupRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== 外勤申请（外出/出差） ==========

/** 外勤类型：outing 外出 / trip 出差 */
export type FieldWorkType = 'outing' | 'trip';

/** 外勤申请状态：与请假/补卡审批链一致 */
export type FieldWorkStatus = 'pending' | 'approving' | 'approved' | 'rejected' | 'cancelled';

export interface FieldWorkRecord {
  id: number;
  employeeId: number;
  employeeName: string;
  employeeNo: string;
  departmentName: string;
  type: FieldWorkType;
  typeLabel: string;
  startTime: string;
  endTime: string;
  days: number;
  reason: string;
  status: FieldWorkStatus;
  statusLabel: string;
  approvalInstanceId?: number | null;
  approvedAt?: string | null;
  createdAt: string;
}

export interface FieldWorkListParams {
  page?: number;
  pageSize?: number;
  type?: FieldWorkType | string;
  status?: FieldWorkStatus | string;
  startDate?: string;
  endDate?: string;
  employeeId?: number;
}

export interface FieldWorkListResult {
  code: number;
  message?: string;
  data?: {
    list: FieldWorkRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

export interface FieldWorkCreateDto {
  type: FieldWorkType;
  /** 开始时间，含时分：YYYY-MM-DD HH:mm */
  startTime: string;
  /** 结束时间，含时分：YYYY-MM-DD HH:mm */
  endTime: string;
  reason: string;
}

export interface FieldWorkResult {
  code: number;
  message?: string;
  data?: FieldWorkRecord;
}

// ========== 管理员改卡与修改记录 ==========

/** 改卡后的打卡结果：正常 / 外出 / 出差 */
export type PunchModifyResult = 'normal' | 'outing' | 'trip';

export interface AdminModifyPunchDto {
  employeeId: number;
  /** 工作日 YYYY-MM-DD */
  workDate: string;
  punchType: 'in' | 'out';
  /** 新打卡时间 HH:mm */
  newTime: string;
  result: PunchModifyResult;
  reason: string;
  note?: string;
}

export interface PunchModificationRecord {
  id?: number;
  employeeId?: number;
  employeeName: string;
  employeeNo: string;
  workDate: string;
  punchType: 'in' | 'out' | string;
  newPunchTime: string;
  result: PunchModifyResult | string;
  reason: string;
  note?: string | null;
  operatorName: string;
  createdAt: string;
}

export interface PunchModificationListParams {
  employeeId?: number;
  startDate?: string;
  endDate?: string;
  page?: number;
  pageSize?: number;
}

export interface PunchModificationListResult {
  code: number;
  message?: string;
  data?: {
    list: PunchModificationRecord[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== 公司考勤报表导出 ==========

export interface CompanyReportExportParams {
  startDate: string;
  endDate: string;
  departmentId?: number;
}

// ========== 打卡 ==========

/**
 * 打卡位置上报（ADR-0027）：全部可选。
 * 浏览器拿不到定位时整包省略，由后端按内网 IP 兜底判定。
 */
export interface PunchLocationPayload {
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  /** 位置异常时员工填写的原因（后端 2020 错误后补传） */
  locationNote?: string;
  /** 打卡地址文本（可选，用于报表留证） */
  address?: string;
}

/** 后端返回的位置判定结论（只展示，不参与迟到/早退计算） */
export interface PunchLocationResult {
  status: 'normal' | 'network' | 'suspicious' | 'outside' | 'unavailable' | 'home';
  distanceMeters?: number | null;
  accuracy?: number | null;
  needsReview?: boolean;
  message: string;
  /** 本次打卡命中的居家/异地办公授权 */
  remoteWork?: { type: string; typeLabel: string } | null;
}

/** 当前生效的居家/异地办公授权（打卡页展示标记） */
export interface ActiveRemoteWork {
  id: number;
  type: 'home' | 'remote';
  typeLabel: string;
  scopeType: 'employee' | 'department';
  startTime: string;
  endTime: string;
  city?: string | null;
  address?: string | null;
}

/** 居家/异地办公授权记录（管理页） */
export interface RemoteWorkRecord {
  id: number;
  scopeType: 'employee' | 'department';
  scopeLabel: string;
  employeeId?: number | null;
  employeeName?: string | null;
  employeeNo?: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  type: 'home' | 'remote';
  typeLabel: string;
  startTime: string;
  endTime: string;
  city?: string | null;
  address?: string | null;
  note?: string | null;
  status: string;
  /** 按生效时间段推导的展示状态：active/upcoming/expired/cancelled */
  effectiveStatus: 'active' | 'upcoming' | 'expired' | 'cancelled';
  effectiveStatusLabel: string;
  createdAt: string;
}

export interface RemoteWorkListParams {
  page?: number;
  pageSize?: number;
  scopeType?: string;
  type?: string;
  status?: string;
  effectiveStatus?: string;
}

export interface RemoteWorkCreateDto {
  scopeType: 'employee' | 'department';
  employeeId?: number;
  departmentId?: number;
  type: 'home' | 'remote';
  startTime: string;
  endTime: string;
  city?: string;
  address?: string;
  note?: string;
}

export interface PunchResult {
  status: string;
  clockInTime?: string;
  clockOutTime?: string;
  shiftName?: string;
  lateMinutes?: number;
  earlyMinutes?: number;
  workHours?: number;
  /** 本次写入的打卡记录 ID（位置异常待审时用于补充说明） */
  logId?: number | null;
  location?: PunchLocationResult;
}

/** 启用中的打卡点（公司电子围栏） */
export interface PunchFence {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  radius: number;
  networkCidrs?: string | null;
}

export interface PunchTodayResult {
  code: number;
  message?: string;
  data?: {
    id: number;
    /** 账号未绑定员工档案（纯系统账号）时后端返回的标记 */
    noEmployeeProfile?: boolean;
    firstPunch?: string | null;
    lastPunch?: string | null;
    punchCount: number;
    lateMinutes: number;
    earlyMinutes: number;
    status: string;
    shift?: { id: number; name: string; startTime: string; endTime: string; isNextDay: boolean; color?: string; isRest?: boolean } | null;
    hasSchedule?: boolean;
    isRestDay?: boolean;
    /** 位置策略：office 需在围栏内 / home 居家免检 / any 外勤免检 */
    punchPolicy?: 'office' | 'home' | 'any';
    locations?: PunchFence[];
    /** 当前生效的居家/异地办公授权 */
    remoteWork?: ActiveRemoteWork | null;
    clockIn?: { allowed: boolean; message: string };
    clockOut?: { allowed: boolean; message: string };
  } | null;
}

// ========== 考勤设置 ==========

/**
 * 考勤设置（仅含后端实际被业务消费的 5 项）。
 * 其余预留项（年假/病假/加班/补卡开关/通知开关等）已从后端注册表与数据库清理。
 */
export interface AttendanceSettings {
  lateThreshold: number;
  earlyThreshold: number;
  earlyClockInMinutes: number;
  seriousLateMinutes: number;
  absentLateMinutes: number;
  lateToAbsentCount: number;
  makeupDaysLimit: number;
  makeupMonthlyLimit: number;
  /** 统一加班费倍率（ADR-0044）：默认 1.5，1 = 正常工资，0 = 不计加班费 */
  overtimeRate: number;
  /** 日类型可选覆盖（ADR-0043 → ADR-0044）：为空（null）跟随统一倍率 */
  overtimeWeekdayRate: number | null;
  overtimeWeekendRate: number | null;
  overtimeHolidayRate: number | null;
  /** 加班补偿默认策略：keep 保留待选 / auto_comp_time 自动转调休 / auto_overtime_pay 自动转加班费 */
  overtimeCompensationMode: string;
  /** 保留待选超期（月报生成时）自动处理：comp_time / overtime_pay */
  overtimeKeepExpireAction: string;
  /** 离职时保留待选加班默认处理（ADR-0044）：overtime_pay 默认 / comp_time */
  resignPendingAction: string;
  /** 调休离职折现系数（ADR-0044）：默认 1.0 */
  compTimeCashoutRate: number;
  /** 离职可折现调休来源（逗号分隔，默认 overtime） */
  compTimeCashableSources: string;
}

// ========== 定位异常审核（ADR-0027 批次四） ==========

/** 一条待审/已审的定位异常打卡（含员工姓名与部门，便于人事判断） */
export interface LocationReviewRow {
  id: number;
  employeeNo: string;
  employeeName: string | null;
  departmentName: string | null;
  punchTime: string;
  punchType: string | null;
  deviceNo: string;
  /** 位置结论：suspicious / outside / unavailable 三种才进审核队列 */
  locationStatus: string;
  distanceMeters: number | null;
  accuracy: number | null;
  clientIp: string | null;
  locationNote: string | null;
  /** 审核态：pending 待审 / approved 已认可 / voided 已作废 */
  locationReviewStatus: string | null;
  locationReviewedBy: number | null;
  locationReviewedAt: string | null;
  locationReviewNote: string | null;
}

export interface LocationReviewListParams {
  page?: number;
  pageSize?: number;
  employeeNo?: string;
  locationStatus?: string;
  /** pending（默认）/ approved / voided / all */
  reviewStatus?: string;
  startDate?: string;
  endDate?: string;
}

export interface LocationReviewListResult {
  code: number;
  message?: string;
  data?: {
    list: LocationReviewRow[];
    total: number;
    page: number;
    pageSize: number;
  };
}

// ========== API ==========

export const attendanceApi = {
  // 日报
  getDailyList(params: DailyListParams = {}): Promise<DailyListResult> {
    return request.get('/attendance/daily', { params });
  },
  recalcDaily(params: RecalcParams): Promise<RecalcResult> {
    return request.post('/attendance/daily/recalc', params);
  },
  // 打卡导入（打卡机未安装时的过渡方案 / 模拟打卡）：CSV 表头：工号,打卡时间,设备号
  // 后端导入成功后会自动重算涉及日期范围的日报（recalculated 标记是否成功）
  importPunchLogs(csv: string): Promise<{
    code: number;
    message?: string;
    data?: {
      count?: number;
      skipped?: number;
      startDate?: string;
      endDate?: string;
      recalculated?: boolean;
    };
  }> {
    return request.post('/attendance/punch/import', { csv });
  },
  // 月报
  getMonthlyList(params: MonthlyListParams = {}): Promise<MonthlyListResult> {
    return request.get('/attendance/monthly', { params });
  },
  generateMonthly(data: { month: string; employeeId?: number }): Promise<MonthlyGenerateResult> {
    return request.post('/attendance/monthly/generate', data);
  },
  confirmMonthly(id: number): Promise<MonthlyConfirmResult> {
    return request.post(`/attendance/monthly/${id}/confirm`);
  },
  /**
   * 撤销确认：确认后的月报会锁住当月（再次生成会被后端拒绝），
   * 需要修正时必须先撤销确认回到草稿
   */
  unconfirmMonthly(id: number): Promise<MonthlyConfirmResult> {
    return request.post(`/attendance/monthly/${id}/unconfirm`);
  },
  /**
   * 月报导出 URL（供 window.open 直接下载 CSV）
   * 注意：导出走独立的报表接口，不经过 request 实例的拦截器
   */
  exportMonthlyUrl(month: string): string {
    return `/api/v1/reports/attendance-monthly/export?month=${month}`;
  },
  /** 逐日格视图（钉钉「考勤结果」列）：一次返回整月矩阵，不分页 */
  getDailyGrid(params: {
    month: string;
    departmentId?: number;
    employeeId?: number;
  }): Promise<DailyGridResult> {
    return request.get('/attendance/monthly/daily-grid', { params });
  },
  /** 调休余额（纯推导，不建余额表） */
  getCompTimeBalance(employeeId: number): Promise<{ code: number; message?: string; data?: CompTimeBalance }> {
    return request.get('/attendance/monthly/comp-time-balance', { params: { employeeId } });
  },
  // 考勤组
  getAttendanceGroups(params: {
    departmentId?: number;
    keyword?: string;
    status?: string;
  } = {}): Promise<{ code: number; data?: { list: AttendanceGroup[]; total: number } }> {
    return request.get('/attendance/groups', { params });
  },
  createAttendanceGroup(data: Partial<AttendanceGroup>): Promise<{ code: number; data?: AttendanceGroup }> {
    return request.post('/attendance/groups', data);
  },
  updateAttendanceGroup(
    id: number,
    data: Partial<AttendanceGroup>,
  ): Promise<{ code: number; data?: AttendanceGroup }> {
    return request.put(`/attendance/groups/${id}`, data);
  },
  removeAttendanceGroup(id: number): Promise<{ code: number }> {
    return request.delete(`/attendance/groups/${id}`);
  },
  getAttendanceGroupMembers(
    id: number,
  ): Promise<{ code: number; data?: { employees: { id: number; name: string; employeeNo: string }[] } }> {
    return request.get(`/attendance/groups/${id}/members`);
  },
  setAttendanceGroupMembers(
    id: number,
    employeeIds: number[],
  ): Promise<{ code: number; data?: { count: number } }> {
    return request.put(`/attendance/groups/${id}/members`, { employeeIds });
  },
  /** 按考勤组批量排班：选组 + 区间 + 星期，一次给整组排完 */
  batchScheduleByGroup(data: {
    groupId: number;
    shiftId?: number;
    startDate: string;
    endDate: string;
    weekdays?: number[];
  }): Promise<{
    code: number;
    data?: { count: number; employees: number; items: number; recalcSkipped?: number };
  }> {
    return request.post('/schedules/batch-by-group', data);
  },
  /** 导出排班明细（后端生成带水印 Excel，并记录导出审计日志） */
  exportSchedules(params: {
    startDate: string;
    endDate: string;
    departmentId?: number;
    keyword?: string;
  }): Promise<Blob> {
    return request.get('/schedules/export', { params, responseType: 'blob' });
  },
  // 班次
  getShiftList(): Promise<ShiftListResult> {
    return request.get('/shifts');
  },
  createShift(data: ShiftCreateDto): Promise<ShiftResult> {
    return request.post('/shifts', data);
  },
  updateShift(id: number, data: ShiftUpdateDto): Promise<ShiftResult> {
    return request.put(`/shifts/${id}`, data);
  },
  deleteShift(id: number): Promise<{ code: number; message?: string }> {
    return request.delete(`/shifts/${id}`);
  },
  // 排班
  getScheduleList(params: ScheduleListParams = {}): Promise<ScheduleListResult> {
    return request.get('/schedules', { params });
  },

  getScheduleMatrix(params: ScheduleMatrixParams = {}): Promise<ScheduleMatrixResult> {
    return request.get('/schedules/matrix', { params });
  },
  createSchedule(data: ScheduleCreateDto): Promise<ScheduleResult> {
    return request.post('/schedules', data);
  },
  getMyScheduleList(params: ScheduleListParams = {}): Promise<ScheduleListResult> {
    return request.get('/schedules/my', { params });
  },
  batchCreateSchedule(data: ScheduleBatchDto): Promise<BatchResult> {
    return request.post('/schedules/batch', data);
  },
  /** 批量清除排班：一次请求删除整天多条，避免逐条 DELETE 产生 N 次往返 */
  batchDeleteSchedules(ids: number[]): Promise<BatchResult> {
    // axios 的 DELETE 不走第二参数，需显式放在 config.data
    return request.delete('/schedules/batch', { data: { ids } });
  },
  updateSchedule(id: number, data: ScheduleUpdateDto): Promise<ScheduleResult> {
    return request.put(`/schedules/${id}`, data);
  },
  deleteSchedule(id: number): Promise<{ code: number; message?: string; data?: { recalcSkipped?: number } }> {
    return request.delete(`/schedules/${id}`);
  },
  // 打卡
  clockIn(payload?: PunchLocationPayload): Promise<{ code: number; message?: string; data?: PunchResult }> {
    return request.post('/attendance/punch/clock-in', payload ?? {});
  },
  clockOut(payload?: PunchLocationPayload): Promise<{ code: number; message?: string; data?: PunchResult }> {
    return request.post('/attendance/punch/clock-out', payload ?? {});
  },
  getTodayPunch(): Promise<PunchTodayResult> {
    return request.get('/attendance/punch/today');
  },
  selfSchedule(shiftId: number): Promise<{ code: number; message?: string; data?: any }> {
    return request.post('/attendance/punch/self-schedule', { shiftId });
  },
  /** 逆地理编码：坐标转文字地址（未配置地图 Key 时返回 null，不阻塞打卡） */
  reverseGeocode(latitude: number, longitude: number): Promise<{ code: number; message?: string; data?: { address: string | null } }> {
    return request.get('/attendance/punch/reverse-geocode', { params: { latitude, longitude } });
  },
  /** 位置异常待审打卡的事后补充说明 */
  supplementPunchNote(logId: number, note: string): Promise<{ code: number; message?: string; data?: { success: boolean } }> {
    return request.post('/attendance/punch/supplement-note', { logId, note });
  },
  getAvailableShifts(): Promise<{ code: number; message?: string; data?: Shift[] }> {
    return request.get('/shifts/available');
  },
  // 考勤设置
  getSettings(): Promise<{ code: number; message?: string; data?: AttendanceSettings }> {
    return request.get('/attendance/settings');
  },
  updateSettings(data: Partial<AttendanceSettings>): Promise<{ code: number; message?: string; data?: AttendanceSettings }> {
    return request.put('/attendance/settings', data);
  },
  // 加班补偿规则（ADR-0044）：全局 + 部门/员工覆盖
  getOvertimeRules(params?: { keyword?: string }): Promise<{ code: number; message?: string; data?: OvertimeRulesResult }> {
    return request.get('/attendance/overtime-rules', { params });
  },
  getOvertimeRuleEmployeeOptions(
    params: { keyword?: string; page?: number; pageSize?: number } = {},
  ): Promise<{ code: number; message?: string; data?: OvertimeRuleEmployeeOptionsResult }> {
    return request.get('/attendance/overtime-rules/employee-options', { params });
  },
  updateOvertimeRulesGlobal(
    data: Partial<Pick<AttendanceSettings,
      | 'overtimeRate'
      | 'overtimeWeekdayRate'
      | 'overtimeWeekendRate'
      | 'overtimeHolidayRate'
      | 'overtimeCompensationMode'
      | 'overtimeKeepExpireAction'
      | 'resignPendingAction'
      | 'compTimeCashoutRate'
      | 'compTimeCashableSources'
    >>,
  ): Promise<{ code: number; message?: string; data?: AttendanceSettings }> {
    return request.put('/attendance/overtime-rules/global', data);
  },
  upsertDepartmentOvertimeRule(
    id: number,
    data: OvertimeRuleUpsertDto,
  ): Promise<{ code: number; message?: string; data?: OvertimeRuleRow }> {
    return request.put(`/attendance/overtime-rules/department/${id}`, data);
  },
  upsertEmployeeOvertimeRule(
    id: number,
    data: OvertimeRuleUpsertDto,
  ): Promise<{ code: number; message?: string; data?: OvertimeRuleRow }> {
    return request.put(`/attendance/overtime-rules/employee/${id}`, data);
  },
  deleteOvertimeRule(
    scope: 'department' | 'employee',
    targetId: number,
  ): Promise<{ code: number; message?: string; data?: { deleted: number } }> {
    return request.delete(`/attendance/overtime-rules/${scope}/${targetId}`);
  },
  // 调休手工发放/调整（ADR-0044）
  grantCompTime(data: {
    employeeId: number;
    days: number;
    source: 'manual' | 'conversion' | 'reward' | 'other';
    reason: string;
    effectiveDate?: string;
  }): Promise<{ code: number; message?: string; data?: unknown }> {
    return request.post('/attendance/comp-time/grant', data);
  },
  // 离职结算（ADR-0044）
  getResignSettlement(employeeId: number): Promise<{
    code: number;
    message?: string;
    data?: { employee: any; settlement: ResignSettlement | null };
  }> {
    return request.get(`/employees/${employeeId}/resign-settlement`);
  },
  settleResignation(employeeId: number): Promise<{ code: number; message?: string; data?: ResignSettlement }> {
    return request.post(`/employees/${employeeId}/resign-settlement`);
  },
  // 打卡设备
  getPunchDeviceList(): Promise<PunchDeviceListResult> {
    return request.get('/attendance/punch/devices');
  },
  getPunchDevice(id: number): Promise<PunchDeviceResult> {
    return request.get(`/attendance/punch/devices/${id}`);
  },
  createPunchDevice(data: PunchDeviceCreateDto): Promise<PunchDeviceResult> {
    return request.post('/attendance/punch/devices', data);
  },
  updatePunchDevice(id: number, data: PunchDeviceUpdateDto): Promise<PunchDeviceResult> {
    return request.put(`/attendance/punch/devices/${id}`, data);
  },
  deletePunchDevice(id: number): Promise<{ code: number; message?: string }> {
    return request.delete(`/attendance/punch/devices/${id}`);
  },
  // 休假额度
  getBalanceList(params?: { employeeId?: number; year?: number; month?: number }): Promise<BalanceListResult> {
    return request.get('/vacation/balances', { params });
  },
  getMyBalances(params?: { year?: number; month?: number }): Promise<{ code: number; message?: string; data?: VacationBalance[] }> {
    return request.get('/vacation/balances/mine', { params });
  },
  /** 休假额度变动流水（可按员工筛选，用于调休台账展示） */
  getBalanceChanges(params: {
    employeeId?: number;
    vacationTypeId?: number;
    year?: number;
    changeType?: string;
    page?: number;
    pageSize?: number;
  } = {}): Promise<{ code: number; message?: string; data?: { list: BalanceChangeRow[]; total: number; page: number; pageSize: number } }> {
    return request.get('/vacation/balance-changes', { params });
  },
  // 假期类型设置
  getVacationTypes(): Promise<{ code: number; message?: string; data?: VacationType[] }> {
    return request.get('/vacation/types');
  },
  createVacationType(data: VacationTypeCreateDto): Promise<{ code: number; message?: string; data?: VacationType }> {
    return request.post('/vacation/types', data);
  },
  updateVacationType(id: number, data: Partial<VacationTypeCreateDto>): Promise<{ code: number; message?: string; data?: VacationType }> {
    return request.put(`/vacation/types/${id}`, data);
  },
  deleteVacationType(id: number): Promise<{ code: number; message?: string }> {
    return request.delete(`/vacation/types/${id}`);
  },
  // 请假
  getLeaveList(params: LeaveListParams = {}): Promise<LeaveListResult> {
    return request.get('/leave-records', { params });
  },
  getMyLeaves(params: { page?: number; pageSize?: number; vacationType?: string; status?: string } = {}): Promise<LeaveListResult> {
    return request.get('/leave-records/mine', { params });
  },
  createLeave(data: LeaveCreateDto): Promise<{ code: number; message?: string; data?: LeaveRecord }> {
    return request.post('/leave-records', data);
  },
  submitLeave(id: number): Promise<{ code: number; message?: string }> {
    return request.post(`/leave-records/${id}/submit`);
  },
  // 加班
  getOvertimeList(params: OvertimeListParams = {}): Promise<OvertimeListResult> {
    return request.get('/overtime-records', { params });
  },
  getMyOvertimes(): Promise<OvertimeListResult> {
    return request.get('/overtime-records/mine');
  },
  createOvertime(data: OvertimeCreateDto): Promise<{ code: number; message?: string; data?: OvertimeRecord }> {
    return request.post('/overtime-records', data);
  },
  submitOvertime(id: number): Promise<{ code: number; message?: string }> {
    return request.post(`/overtime-records/${id}/submit`);
  },
  chooseOvertimeCompensation(
    id: number,
    compensation: 'comp_time' | 'overtime_pay',
  ): Promise<{ code: number; message?: string; data?: { compensation: string } }> {
    return request.post(`/overtime-records/${id}/compensation`, { compensation });
  },
  // 考勤统计（月假，员工×月份）
  getAttendanceStatistics(params: AttendanceStatParams = {}): Promise<AttendanceStatResult> {
    return request.get('/vacation/statistics', { params });
  },
  // 考勤申请聚合审计（批次六）
  getAuditList(params: AttendanceAuditParams): Promise<AttendanceAuditResult> {
    return request.get('/attendance/audit', { params });
  },
  // 定位异常审核（ADR-0027 批次四）
  getLocationReviewList(params: LocationReviewListParams = {}): Promise<LocationReviewListResult> {
    return request.get('/attendance/punch/location-review', { params });
  },
  approveLocationReview(id: number, note?: string): Promise<{ code: number; message?: string; data?: LocationReviewRow }> {
    return request.post(`/attendance/punch/location-review/${id}/approve`, { note });
  },
  voidLocationReview(id: number, note: string): Promise<{ code: number; message?: string; data?: LocationReviewRow }> {
    return request.post(`/attendance/punch/location-review/${id}/void`, { note });
  },
  // 补卡申请
  getMakeupList(params: MakeupListParams = {}): Promise<MakeupListResult> {
    return request.get('/attendance/punch/makeup', { params });
  },
  getMakeupDetail(id: number): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.get(`/attendance/punch/makeup/${id}`);
  },
  createMakeup(data: MakeupCreateDto): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.post('/attendance/punch/makeup', data);
  },
  updateMakeup(id: number, data: Partial<MakeupCreateDto>): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.put(`/attendance/punch/makeup/${id}`, data);
  },
  deleteMakeup(id: number): Promise<{ code: number; message?: string; data?: { success: boolean } }> {
    return request.delete(`/attendance/punch/makeup/${id}`);
  },
  submitMakeup(id: number): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.post(`/attendance/punch/makeup/${id}/submit`);
  },
  // 外勤申请（外出/出差）
  listFieldWorks(params: FieldWorkListParams = {}): Promise<FieldWorkListResult> {
    return request.get('/attendance/field-work', { params });
  },
  createFieldWork(data: FieldWorkCreateDto): Promise<FieldWorkResult> {
    return request.post('/attendance/field-work', data);
  },
  submitFieldWork(id: number): Promise<FieldWorkResult> {
    return request.post(`/attendance/field-work/${id}/submit`);
  },
  cancelFieldWork(id: number): Promise<FieldWorkResult> {
    return request.post(`/attendance/field-work/${id}/cancel`);
  },
  // 居家/异地办公授权（管理员/HR 按员工或部门设置）
  listRemoteWorks(params: RemoteWorkListParams = {}): Promise<{ code: number; message?: string; data?: { list: RemoteWorkRecord[]; total: number; page: number; pageSize: number } }> {
    return request.get('/attendance/remote-works', { params });
  },
  createRemoteWork(data: RemoteWorkCreateDto): Promise<{ code: number; message?: string; data?: RemoteWorkRecord }> {
    return request.post('/attendance/remote-works', data);
  },
  cancelRemoteWork(id: number): Promise<{ code: number; message?: string; data?: { success: boolean } }> {
    return request.post(`/attendance/remote-works/${id}/cancel`, {});
  },
  removeRemoteWork(id: number): Promise<{ code: number; message?: string; data?: { success: boolean } }> {
    return request.delete(`/attendance/remote-works/${id}`);
  },
  // 管理员改卡与修改记录
  adminModifyPunch(data: AdminModifyPunchDto): Promise<{ code: number; message?: string; data?: unknown }> {
    return request.post('/attendance/punch/admin-modify', data);
  },
  listPunchModifications(params: PunchModificationListParams = {}): Promise<PunchModificationListResult> {
    return request.get('/attendance/punch/modifications', { params });
  },
  // 公司考勤报表（xlsx 二进制）：保持与普通请求相同的 Cookie / CSRF 鉴权头
  exportCompanyReport(params: CompanyReportExportParams): Promise<Blob> {
    return request.get('/attendance/report/company-export', { params, responseType: 'blob' });
  },
};

export const punchMakeupApi = {
  list(params: { page?: number; pageSize?: number; status?: string; startDate?: string; endDate?: string } = {}): Promise<MakeupListResult> {
    return request.get('/attendance/punch/makeup', { params });
  },
  detail(id: number): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.get(`/attendance/punch/makeup/${id}`);
  },
  create(data: MakeupCreateDto): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.post('/attendance/punch/makeup', data);
  },
  update(id: number, data: { punchDate?: string; punchType?: PunchMakeupType; originalTime?: string; makeupTime?: string; reason?: string }): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.put(`/attendance/punch/makeup/${id}`, data);
  },
  remove(id: number): Promise<{ code: number; message?: string; data?: { success: boolean } }> {
    return request.delete(`/attendance/punch/makeup/${id}`);
  },
  submit(id: number): Promise<{ code: number; message?: string; data?: PunchMakeupRecord }> {
    return request.post(`/attendance/punch/makeup/${id}/submit`);
  },
};

// ========== 考勤异常（异常规则 + 异常记录） ==========

export interface ExceptionRule {
  id: number;
  name: string;
  type: string;
  description?: string | null;
  departmentId?: number | null;
  threshold: number;
  thresholdMax?: number | null;
  autoResolve: boolean;
  autoResolveType?: string | null;
  deductMinutes: number;
  status: string;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ExceptionRuleCreateDto {
  name: string;
  type: string;
  description?: string;
  departmentId?: number | null;
  threshold?: number;
  thresholdMax?: number | null;
  autoResolve?: boolean;
  autoResolveType?: string | null;
  deductMinutes?: number;
  status?: string;
  sortOrder?: number;
}

export interface ExceptionRuleUpdateDto extends Partial<ExceptionRuleCreateDto> {}

export interface ExceptionRecord {
  id: number;
  employeeId: number;
  workDate: string;
  type: string;
  description?: string | null;
  status: string;
  resolveType?: string | null;
  deductMinutes?: number | null;
  handledBy?: number | null;
  handledAt?: string | null;
  remark?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ExceptionCreateDto {
  employeeId: number;
  workDate: string;
  type: string;
  description?: string;
  deductMinutes?: number;
  resolveType?: string;
}

export interface ExceptionListParams {
  status?: string;
  type?: string;
  employeeId?: number;
  workDate?: string;
}

export interface ExceptionHandleDto {
  status: string;
  remark?: string;
  handledBy?: number;
}

export interface ExceptionRuleListResult {
  code: number;
  message?: string;
  data?: { list: ExceptionRule[]; total: number };
}

export interface ExceptionListResult {
  code: number;
  message?: string;
  data?: { list: ExceptionRecord[]; total: number };
}

export interface ExceptionResult {
  code: number;
  message?: string;
  data?: ExceptionRecord;
}

export const exceptionApi = {
  /** 异常规则列表 */
  getExceptionRules(): Promise<ExceptionRuleListResult> {
    return request.get('/attendance/exception-rules');
  },
  /** 异常规则列表（别名） */
  listExceptionRules(): Promise<ExceptionRuleListResult> {
    return request.get('/attendance/exception-rules');
  },
  createExceptionRule(data: ExceptionRuleCreateDto): Promise<{ code: number; message?: string; data?: ExceptionRule }> {
    return request.post('/attendance/exception-rules', data);
  },
  updateExceptionRule(id: number, data: ExceptionRuleUpdateDto): Promise<{ code: number; message?: string; data?: ExceptionRule }> {
    return request.put(`/attendance/exception-rules/${id}`, data);
  },
  toggleExceptionRule(id: number): Promise<{ code: number; message?: string; data?: ExceptionRule }> {
    return request.patch(`/attendance/exception-rules/${id}/toggle`);
  },
  deleteExceptionRule(id: number): Promise<{ code: number; message?: string }> {
    return request.delete(`/attendance/exception-rules/${id}`);
  },
  /** 异常记录列表 */
  listExceptions(params: ExceptionListParams = {}): Promise<ExceptionListResult> {
    return request.get('/attendance/exceptions', { params });
  },
  createException(data: ExceptionCreateDto): Promise<ExceptionResult> {
    return request.post('/attendance/exceptions', data);
  },
  handleException(id: number, body: ExceptionHandleDto): Promise<{ code: number; message?: string; data?: ExceptionRecord }> {
    return request.put(`/attendance/exceptions/${id}/status`, body);
  },
  deleteException(id: number): Promise<{ code: number; message?: string }> {
    return request.delete(`/attendance/exceptions/${id}`);
  },
};

// ========== 扣款规则 ==========

export interface DeductionRule {
  id: number;
  name: string;
  type: string;
  method: string;
  amount?: number | null;
  percentage?: number | null;
  multiplier?: number | null;
  leaveType?: string | null;
  enabled: boolean;
  description?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface DeductionRuleCreateDto {
  name: string;
  type: string;
  method: string;
  amount?: number | null;
  percentage?: number | null;
  multiplier?: number | null;
  leaveType?: string | null;
  enabled?: boolean;
  description?: string;
}

export interface DeductionRuleUpdateDto extends Partial<DeductionRuleCreateDto> {}

export interface DeductionRuleListResult {
  code: number;
  message?: string;
  data?: { list: DeductionRule[]; total: number };
}

export interface DeductionRuleResult {
  code: number;
  message?: string;
  data?: DeductionRule;
}

export const deductionApi = {
  listDeductionRules(): Promise<DeductionRuleListResult> {
    return request.get('/attendance/deduction-rules');
  },
  createDeductionRule(data: DeductionRuleCreateDto): Promise<DeductionRuleResult> {
    return request.post('/attendance/deduction-rules', data);
  },
  updateDeductionRule(id: number, data: DeductionRuleUpdateDto): Promise<DeductionRuleResult> {
    return request.put(`/attendance/deduction-rules/${id}`, data);
  },
  deleteDeductionRule(id: number): Promise<{ code: number; message?: string }> {
    return request.delete(`/attendance/deduction-rules/${id}`);
  },
};

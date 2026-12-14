'use client';

import { memo, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  Table,
  Button,
  Select,
  Modal,
  Tag,
  DatePicker,
  Message,
  Space,
  Input,
  Switch,
  Typography,
  type TableColumnProps,
} from '@arco-design/web-react';
import { IconLeft, IconRight, IconRefresh, IconPlus, IconSearch, IconExclamationCircleFill } from '@arco-design/web-react/icon';
import PageContainer from '@/components/PageContainer';
import { PermissionGate } from '@/components/PermissionGate';
import { useThrottle } from '@/hooks/use-throttle';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { useCachedData } from '@/hooks/use-cached-data';
import EmployeeSelect from '@/components/EmployeeSelect';
import {
  attendanceApi,
  type Schedule,
  type Shift,
  type LeaveRecord,
  type ScheduleCreateDto,
  type ScheduleMatrixEmployee,
} from '@/services/attendance';
import { useDepartments } from '@/hooks/use-departments';
import {
  planBatchApply,
  parseScheduleImportRows,
  batchConfirmMessage,
  filterSchedulesForEmployees,
  summarizeImport,
  formatBatchFailure,
  mergeUpsertItems,
  type BatchPlan,
} from '@/features/attendance/lib/schedule-plan';
import { buildShiftLabels, shortShiftName } from '@/features/attendance/lib/shift-label';
import { pruneOverrides, scheduleKeys } from '@/features/attendance/lib/schedule-overrides';
import { usePermission } from '@/hooks/use-permission';
import { exportToExcel } from '@/lib/excel';
import { fullDayLeaveKeys, leaveDateKeys } from '@/lib/leave-days';
import { getContrastColor } from '@/lib/contrast';
import * as XLSX from 'xlsx';
import LoaderDots from '@/components/LoaderDots';

const { Text } = Typography;

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

/** 默认班次底色（当 shift.color 缺失时使用） */
const DEFAULT_SHIFT_COLOR = 'var(--lx-primary-weak)';

/** 印章值：数字 = 班次 ID，'clear' = 清除排班 */
type StampValue = number | 'clear';

/** 空数组兜底常量：data 为 null 时兜底，避免每次渲染生成新引用导致下游 useMemo 反复失效 */
const EMPTY: never[] = [];

/** 后端请假列表默认 pageSize 上限（超出部分会被静默截断） */
const LEAVE_PAGE_SIZE = 100;

/** 循环分页拉取区间内已审批请假，避免请假人数多时日历缺格 */
async function fetchApprovedLeaves(startDate: string, endDate: string): Promise<LeaveRecord[]> {
  const rows: LeaveRecord[] = [];
  let page = 1;
  while (true) {
    const res = await attendanceApi.getLeaveList({
      status: 'approved',
      startDate,
      endDate,
      page,
      pageSize: LEAVE_PAGE_SIZE,
    });
    if (res.code !== 0) throw new Error(res.message || '请假数据加载失败');
    const list = res.data?.list ?? [];
    rows.push(...list);
    const total = res.data?.total ?? 0;
    if (list.length === 0 || rows.length >= total) break;
    page += 1;
  }
  return rows;
}

/** 破坏性操作二次确认：返回 true 表示用户确认继续 */
function confirmAction(title: string, content: string): Promise<boolean> {
  return new Promise((resolve) => {
    Modal.confirm({
      title,
      content,
      okText: '继续',
      cancelText: '取消',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

/** 批量操作的中文文案（新建/更新/删除分别计数） */
function batchResultMessage(plan: BatchPlan, stamp: StampValue): string {
  const changed = plan.itemsToCreate.length + plan.toUpdate.length + plan.toDelete.length;
  const skipped = plan.skippedOnLeave > 0 ? `，跳过 ${plan.skippedOnLeave} 名请假员工` : '';
  if (stamp === 'clear') return `已清除当天 ${plan.toDelete.length} 条排班${skipped}`;
  return `已批量排班 ${changed} 人${skipped}`;
}

/** 弹窗来源 */
type ModalSource = 'cell' | 'header' | 'create';

/** 日报重算被跳过（当月月报已确认等）时明确提示，不能静默——用户会以为日报已同步 */
function warnRecalcSkipped(n?: number) {
  if (n && n > 0) {
    Message.warning(`有 ${n} 天的日报未重算（当月月报已确认），请先撤销月报确认后再修改排班`);
  }
}

interface CellModalState {
  visible: boolean;
  source: ModalSource;
  /** 'cell' 来源下固定的员工 */
  employeeId?: number;
  employeeName?: string;
  workDate: string;
  shiftId?: number;
  /** 是否已存在排班（用于显示“删除”按钮） */
  existingId?: number | null;
}

// ============ 工具函数 ============

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function fmtDate(year: number, month0: number, day: number): string {
  return `${year}-${pad2(month0 + 1)}-${pad2(day)}`;
}

function getDaysInMonth(year: number, month0: number): number {
  return new Date(year, month0 + 1, 0).getDate();
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 将任意的日期值归一化为 `YYYY-MM-DD`。
 * 后端 workDate 返回的是完整 datetime 字符串（如 `2026-08-21T00:00:00.000Z`），
 * 与日历单元格的 `YYYY-MM-DD` 键不一致会导致排班无法匹配显示，此处统一归一化。
 */
function dateOnly(s?: string): string {
  if (!s) return '';
  if (DATE_RE.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return fmtDate(d.getFullYear(), d.getMonth(), d.getDate());
}

export default function ScheduleCalendarPage() {
  const { can } = usePermission();
  const canManage = can('attendance:manage');

  // 月份视图（year + month0）
  const today = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());

  // 基础数据
  const { departments } = useDepartments();
  const [selectedDeptId, setSelectedDeptId] = useState<number | undefined>(undefined);
  const [batchLoading, setBatchLoading] = useState(false);
  const [keyword, setKeyword] = useState('');

  // 印章模式
  const [stampMode, setStampMode] = useState(false);
  const [stampValue, setStampValue] = useState<StampValue | undefined>(undefined);

  // 弹窗
  const [modal, setModal] = useState<CellModalState>({
    visible: false,
    source: 'cell',
    workDate: '',
  });
  const [modalLoading, setModalLoading] = useState(false);

  // 表体横向滚动控制（用于固定底部长条，避免要滚到表格底部才能切换日期）
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const [hScroll, setHScroll] = useState({ scrollLeft: 0, scrollWidth: 0, clientWidth: 0 });
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);

  // 单格写入成功后的本地乐观值：key = `${employeeId}_${dateStr}`，null 表示该格已清除。
  // 避免每点一格就整表重新拉取（大表 + 全量请求会让表格反复闪 loading）。
  const [overrides, setOverrides] = useState<Record<string, Schedule | null>>({});
  const revalidateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // roving tabindex：整张「员工 × 日期」网格只留一个 Tab 停靠点。
  // 默认给每格都加 tabIndex=0，100 人 × 31 天就是 3100 个停靠点，
  // Tab 键要穿过整张表才能到达下一个控件；改为方向键在网格内移动、Tab 一键离开。
  const [activeCell, setActiveCell] = useState({ row: 0, col: 0 });
  const [activeHeadDay, setActiveHeadDay] = useState(1);

  // ============ 数据加载（useCachedData SWR 共享缓存） ============

  // 月份起止（YYYY-MM-DD 稳定字符串，作为排班/请假缓存 key 的一部分，切换月份自动重拉）
  const daysInMonth = useMemo(() => getDaysInMonth(viewYear, viewMonth), [viewYear, viewMonth]);
  const monthStart = useMemo(() => fmtDate(viewYear, viewMonth, 1), [viewYear, viewMonth]);
  const monthEnd = useMemo(
    () => fmtDate(viewYear, viewMonth, daysInMonth),
    [viewYear, viewMonth, daysInMonth],
  );

  // 月度排班矩阵：后端 /schedules/matrix 一次返回部门在职员工 + 区间内全部排班。
  // 不再用 /employees + /schedules 分页拼装——它们的 pageSize 上限（100 / 200）
  // 会在人多的公司里静默截断，导致日历缺格，点击“空”格实际会覆盖已有排班。
  const matrixKey = `attendance:schedule-matrix:${selectedDeptId ?? 'all'}:${monthStart}:${monthEnd}`;
  const {
    data: matrix,
    loading: matrixLoading,
    error: matrixError,
    revalidate: revalidateMatrix,
  } = useCachedData<{ employees: ScheduleMatrixEmployee[]; schedules: Schedule[] }>(
    matrixKey,
    async () => {
      const res = await attendanceApi.getScheduleMatrix({
        departmentId: selectedDeptId,
        startDate: monthStart,
        endDate: monthEnd,
      });
      if (res.code !== 0 || !res.data) throw new Error(res.message || '排班数据加载失败');
      return { employees: res.data.employees, schedules: res.data.schedules };
    },
  );

  // 班次列表
  const {
    data: shiftsData,
    loading: shiftsLoading,
    error: shiftsError,
    revalidate: revalidateShifts,
  } = useCachedData<Shift[]>(
    'attendance:shifts',
    async () => {
      const res = await attendanceApi.getShiftList();
      if (res.code === 0 && res.data) return res.data.list;
      throw new Error(res.message || '班次列表加载失败');
    },
  );

  // 当月已审批请假：后端默认 pageSize 上限 100，必须循环分页拉全量，
  // 否则请假人数一多，日历上的请假底色就会大面积缺失。
  const {
    data: leavesData,
    loading: leavesLoading,
    error: leavesError,
    revalidate: revalidateLeaves,
  } = useCachedData<LeaveRecord[]>(
    `attendance:leaves-approved:${monthStart}:${monthEnd}`,
    () => fetchApprovedLeaves(monthStart, monthEnd),
  );

  const employees = matrix?.employees ?? EMPTY;
  const shifts = shiftsData ?? EMPTY;
  const schedules = matrix?.schedules ?? EMPTY;
  const leaves = leavesData ?? EMPTY;

  // 首屏（还没有矩阵数据）显示加载态，避免先闪一下「当前部门暂无员工」
  const initialLoading = matrixLoading && matrix == null;
  // 页面内错误：统一用一个横幅 + 重试，不再只弹一次 toast
  const loadError = matrixError ?? leavesError ?? shiftsError;

  // ============ 派生数据 ============

  // 排班矩阵员工只含 id/employeeNo/name/departmentId（后端已按部门过滤），
  // 无 status 字段，无需再本地按部门/在职过滤，仅按搜索关键词过滤
  const filteredEmployees = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return employees;
    return employees.filter(
      (e) => e.name.toLowerCase().includes(kw) || e.employeeNo.toLowerCase().includes(kw),
    );
  }, [employees, keyword]);

  // 员工被搜索条件筛掉时，记录的活动格可能越界，渲染前统一夹到合法范围
  const focusRow = Math.min(activeCell.row, Math.max(0, filteredEmployees.length - 1));
  const focusCol = Math.min(activeCell.col, daysInMonth - 1);

  const shiftById = useMemo(() => {
    const m = new Map<number, Shift>();
    shifts.forEach((s) => m.set(s.id, s));
    return m;
  }, [shifts]);

  // 班次短名必须整批算：8 个班次叫「演示-xx」时，单个 slice(0,2) 会让每格都显示「演示」
  // （底色还可能重复，等于格子无信息）。规则与用例见 lib/shift-label.ts。
  const shiftLabels = useMemo(() => buildShiftLabels(shifts), [shifts]);

  /** key = `${employeeId}_${workDate}`；叠加本地乐观写入（overrides）后再进日历 */
  const scheduleMap = useMemo(() => {
    const m = new Map<string, Schedule>();
    schedules.forEach((s) => {
      if (!s || !s.workDate) return;
      // 班次ID优先从班次列表回填，确保排班块获得完整班次信息（含颜色）。
      // 列表接口内嵌的 shift 关系可能缺少 color，若存在则以列表匹配为准。
      const shift = shiftById.get(s.shiftId) ?? s.shift;
      m.set(`${s.employeeId}_${dateOnly(s.workDate)}`, shift ? { ...s, shift } : s);
    });
    Object.entries(overrides).forEach(([key, s]) => {
      if (s === null) m.delete(key);
      else {
        const shift = shiftById.get(s.shiftId) ?? s.shift;
        m.set(key, shift ? { ...s, shift } : s);
      }
    });
    return m;
  }, [schedules, shiftById, overrides]);

  /** key = `${employeeId}_${dateStr}`，仅包含已审批通过的请假（**展示用**，半天假也在此） */
  const leaveMap = useMemo(() => {
    const m = new Map<string, LeaveRecord>();
    leaves.forEach((l) => {
      if (l.status !== 'approved') return;
      leaveDateKeys(l.employeeId, l.startDate, l.endDate).forEach((k) => m.set(k, l));
    });
    return m;
  }, [leaves]);

  /**
   * 真正**禁止排班**的日期（只有整天假）。
   *
   * 展示与写入必须分开：半天假（days=0.5）当天员工下午照常上班，那天必须能排班，
   * 否则 PunchService 查不到排班，迟到早退判定直接失效。旧的实现用 leaveMap
   * 同时管展示与写入，半天假的人被整天跳过 —— 漏排比错排更难被发现。
   */
  const blockedLeaveKeys = useMemo(() => {
    const set = new Set<string>();
    leaves.forEach((l) => {
      if (l.status !== 'approved') return;
      fullDayLeaveKeys(l).forEach((k) => set.add(k));
    });
    return set;
  }, [leaves]);

  // 进入页面默认查看全部部门（selectedDeptId 为 undefined），
  // 不再自动选中部门列表第一项——那会让人误以为公司只有这一个部门的人。

  // 切换月份/部门后，本地乐观值属于旧视图，必须丢弃
  useEffect(() => {
    setOverrides({});
  }, [matrixKey]);

  // 卸载时清掉待触发的防抖刷新
  useEffect(
    () => () => {
      if (revalidateTimerRef.current) clearTimeout(revalidateTimerRef.current);
    },
    [],
  );

  /**
   * 刷新成功后裁剪乐观值：**只丢掉服务端这次已经能解释的那几条**。
   * 旧写法 `setOverrides({})` 会连"尚未被这次查询看到"的写入一起清掉，
   * 表现为连续点格时后点的格子闪回成空（判定逻辑见 lib/schedule-overrides.ts）。
   */
  const applyServerSchedules = useCallback(
    (data: { schedules: Schedule[] } | null) => {
      if (!data) return; // 拉取失败：全部保留，别把刚写入的排班抹掉
      const confirmed = scheduleKeys(data.schedules, dateOnly);
      setOverrides((prev) => pruneOverrides(prev, confirmed) as Record<string, Schedule | null>);
    },
    [],
  );

  /** 强制刷新排班与请假：导入/批量/弹窗保存成功后调用（绕过缓存） */
  const refetch = useCallback(async () => {
    await Promise.all([
      revalidateMatrix().then((data) => applyServerSchedules(data)),
      revalidateLeaves(),
    ]);
  }, [revalidateMatrix, revalidateLeaves, applyServerSchedules]);

  /**
   * 单格写入成功后的延迟刷新：连续打多个格子时合并成一次请求。
   * 刷新成功后再清掉本地乐观值，避免请求失败时界面「回退成旧排班」。
   */
  const scheduleRevalidate = useCallback(() => {
    if (revalidateTimerRef.current) clearTimeout(revalidateTimerRef.current);
    revalidateTimerRef.current = setTimeout(() => {
      // revalidate 失败时返回 null：此时不能动乐观值，否则用户刚点的格会凭空退回旧状态
      void revalidateMatrix().then((data) => applyServerSchedules(data));
    }, 800);
  }, [revalidateMatrix, applyServerSchedules]);

  /** 错误横幅重试：三份数据一起重拉 */
  const retryAll = useCallback(async () => {
    await Promise.all([revalidateMatrix(), revalidateLeaves(), revalidateShifts()]);
  }, [revalidateMatrix, revalidateLeaves, revalidateShifts]);

  /** 导出当月排班明细到 Excel：范围跟随当前筛选（部门 + 搜索词） */
  const handleExport = useCallback(() => {
    const empById = new Map<number, ScheduleMatrixEmployee>();
    employees.forEach((e) => empById.set(e.id, e));
    const visibleIds = new Set(filteredEmployees.map((e) => e.id));
    // 用 scheduleMap 而不是原始 schedules：导出结果与日历上看到的一致（含本地乐观写入）
    const rows = filterSchedulesForEmployees(Array.from(scheduleMap.values()), visibleIds).map(
      (s) => ({
        emp: empById.get(s.employeeId) ?? s.employee,
        shift: s.shift,
        workDate: dateOnly(s.workDate),
      }),
    );
    if (!exportToExcel(
      `排班_${viewYear}年${viewMonth + 1}月.xlsx`,
      '排班',
      [
        { title: '工号', value: (r) => r.emp?.employeeNo ?? '' },
        { title: '姓名', value: (r) => r.emp?.name ?? '' },
        { title: '日期', dataIndex: 'workDate' },
        { title: '班次', value: (r) => r.shift?.name ?? '' },
        { title: '班次时间', value: (r) => (r.shift ? `${r.shift.startTime}-${r.shift.endTime}${r.shift.isNextDay ? ' 次日' : ''}` : '') },
        { title: '颜色', value: (r) => r.shift?.color ?? '' },
      ],
      rows,
    )) {
      Message.info('当前筛选范围暂无排班数据');
    }
  }, [scheduleMap, employees, filteredEmployees, viewYear, viewMonth]);

  /** 触发文件选择框 */
  const handleImport = useCallback(() => {
    importInputRef.current?.click();
  }, []);

  /** 导出排班导入模板（示例日期用当前查看月份，避免用户照抄模板后被“不在当前月份”整批拦下） */
  const handleDownloadImportTemplate = useCallback(() => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['工号', '姓名', '日期', '班次'],
      ['E001', '张三', monthStart, '早班'],
      ['E002', '李四', monthStart, '晚班'],
    ]);
    ws['!cols'] = [{ wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 12 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '排班导入');
    XLSX.writeFile(wb, '排班导入模板.xlsx');
  }, [monthStart]);

  /** 解析排班导入 Excel 并批量写入 */
  const handleImportFile = useCallback(
    async (file: File) => {
      setImporting(true);
      try {
        const buf = await file.arrayBuffer();
        // cellDates: true 让日期单元格直接读成 Date，否则读到的是 Excel 序列号（如 46235），
        // 会被当成「日期格式错误」整批拒掉
        const wb = XLSX.read(buf, { cellDates: true });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

        const { items, errors } = parseScheduleImportRows(rows, employees, shifts, {
          startDate: monthStart,
          endDate: monthEnd,
        });

        if (items.length === 0) {
          Message.error(
            errors.length ? `没有可导入的有效数据：${errors.slice(0, 3).join('；')}` : '没有可导入的有效数据',
          );
          return;
        }
        // 导入实际是 upsert：同员工同日的已有排班会被静默覆盖，必须先让用户看到影响范围
        const summary = summarizeImport(items, scheduleMap);
        const overwriteText =
          summary.toOverwrite > 0
            ? `其中 ${summary.toOverwrite} 条会覆盖当天已有排班`
            : '';
        const ok = await confirmAction(
          '确认导入',
          `将导入 ${items.length} 条排班${overwriteText ? `，${overwriteText}` : ''}。是否继续？`,
        );
        if (!ok) return;

        const res = await attendanceApi.batchCreateSchedule({ items });
        if (res.code !== 0) {
          Message.error(res.message || '排班导入失败');
          return;
        }
        Message.success(
          `排班导入成功：${res.data?.count ?? items.length} 条${
            summary.toOverwrite > 0 ? `，覆盖 ${summary.toOverwrite} 条` : ''
          }`,
        );
        if (errors.length) {
          Message.warning(`忽略 ${errors.length} 条无效数据：${errors.slice(0, 3).join('；')}`);
        }
        await refetch();
      } catch {
        Message.error('导入失败，请检查文件格式');
      } finally {
        setImporting(false);
      }
    },
    [employees, shifts, monthStart, monthEnd, scheduleMap, refetch],
  );

  /**
   * 获取排班大表真正可横向滚动的容器。
   * Arco Table 在设置 scroll.x 后，横向溢出发生在 .arco-table-content-inner 上，
   * .arco-table-body 并不发生横向滚动，需统一从这里取滚动容器。
   */
  const getHScrollEl = useCallback((): HTMLElement | null => {
    const wrap = tableWrapRef.current;
    if (!wrap) return null;
    return (
      wrap.querySelector<HTMLElement>('.arco-table-content-inner') ??
      wrap.querySelector<HTMLElement>('.arco-table-body')
    );
  }, []);

  // 同步表格横向滚动状态
  const syncHScroll = useCallback(() => {
    const el = getHScrollEl();
    if (!el) return;
    setHScroll({
      scrollLeft: el.scrollLeft,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    });
  }, [getHScrollEl]);

  // 节流版：横向滚动时抑制高频 setHScroll（该表在日期较多时单元格数量大）
  const throttledSyncHScroll = useThrottle(syncHScroll, 80);

  useEffect(() => {
    // 单次绑定：bind() 返回 cleanup，无论何时成功绑定，最终都由 useEffect 的
    // cleanup 统一释放，避免 setTimeout 分支和即时分支各自添加 scroll 监听器
    // 后无人 removeEventListener 造成的累积泄漏（用户每次切月份/筛选时触发）。
    let cleanup: () => void = () => {};

    const bind = () => {
      const el = getHScrollEl();
      if (!el) return;
      const onScroll = () => throttledSyncHScroll();
      el.addEventListener('scroll', onScroll, { passive: true });
      syncHScroll();
      const ro = new ResizeObserver(syncHScroll);
      ro.observe(el);
      cleanup = () => {
        el.removeEventListener('scroll', onScroll);
        ro.disconnect();
      };
    };

    if (!getHScrollEl()) {
      // 数据/列数变化后表格可能尚未渲染，延迟绑定以确保拿到滚动容器
      // 注意：此分支 cleanup 只负责取消尚未触发的定时器；bind() 成功后会把
      // cleanup 重新赋值为「解绑监听 + 断开 ResizeObserver」，由 useEffect 统一调用
      const t = setTimeout(bind, 60);
      cleanup = () => {
        clearTimeout(t);
      };
    } else {
      bind();
    }
    return cleanup;
  }, [syncHScroll, getHScrollEl, throttledSyncHScroll, daysInMonth, filteredEmployees.length]);

  /** 固定长条：按比例(0~1)跳转到表格横向位置 */
  const handleHSeek = useCallback(
    (ratio: number) => {
      const el = getHScrollEl();
      if (!el) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      el.scrollLeft = Math.max(0, Math.min(1, ratio)) * max;
    },
    [getHScrollEl],
  );

  // ============ 月份导航 ============

  const goPrevMonth = useCallback(() => {
    setViewMonth((m: number) => {
      if (m === 0) {
        setViewYear((y: number) => y - 1);
        return 11;
      }
      return m - 1;
    });
  }, []);

  const goNextMonth = useCallback(() => {
    setViewMonth((m: number) => {
      if (m === 11) {
        setViewYear((y: number) => y + 1);
        return 0;
      }
      return m + 1;
    });
  }, []);

  // ============ 排班写入 ============

  /** 印章模式：对单个员工/日期应用印章（新建或更新或清除），采用本地乐观更新 */
  const applyStamp = useCallback(
    async (employeeId: number, dateStr: string, stamp: StampValue) => {
      const key = `${employeeId}_${dateStr}`;
      const existing = scheduleMap.get(key);
      // 只有**整天假**不允许排班；半天假当天下午仍要上班，必须能排
      if (blockedLeaveKeys.has(key)) {
        Message.warning('该员工当日为整天假，不能排班');
        return;
      }
      // 无变化直接跳过：印章与已有排班相同班次时不必再打 update 接口
      if (stamp !== 'clear' && existing && existing.shiftId === stamp) return;
      if (stamp === 'clear' && !existing) {
        // 静默返回会让用户以为清除没生效
        Message.info('该格本来就没有排班');
        return;
      }

      try {
        // savedId 用服务端返回的真实 ID，保证乐观值后续被点击删除时能命中记录
        let savedId = existing?.id;
        if (stamp === 'clear') {
          // 单格清除同样是破坏性操作，先让用户确认
          const ok = await confirmAction('清除排班', `将删除 ${dateStr} 的这条排班，此操作不可撤销。`);
          if (!ok) return;
          const res = await attendanceApi.deleteSchedule(existing!.id);
          if (res.code !== 0) {
            Message.error(res.message || '清除排班失败');
            return;
          }
          warnRecalcSkipped(res.data?.recalcSkipped);
        } else {
          const dto: ScheduleCreateDto = { employeeId, shiftId: stamp, workDate: dateStr };
          if (existing) {
            const res = await attendanceApi.updateSchedule(existing.id, dto);
            if (res.code !== 0 || !res.data) {
              Message.error(res.message || '排班失败');
              return;
            }
            savedId = res.data.id;
            warnRecalcSkipped(res.data.recalcSkipped);
          } else {
            const res = await attendanceApi.createSchedule(dto);
            if (res.code !== 0 || !res.data) {
              Message.error(res.message || '排班失败');
              return;
            }
            savedId = res.data.id;
            warnRecalcSkipped(res.data.recalcSkipped);
          }
        }
        // 本地乐观写入：立即反映到日历，稍后延迟刷新后端数据对齐
        setOverrides((prev) => {
          const next = { ...prev };
          if (stamp === 'clear') next[key] = null;
          else if (savedId !== undefined)
            next[key] = { id: savedId, employeeId, shiftId: stamp, workDate: dateStr };
          return next;
        });
        scheduleRevalidate();
      } catch {
        Message.error('操作失败，请重试');
      }
    },
    [scheduleMap, blockedLeaveKeys, scheduleRevalidate],
  );

  /** 批量操作：对某一天的全部（过滤后）员工应用印章 */
  const batchApplyDate = useCallback(
    async (dateStr: string, stamp: StampValue) => {
      if (filteredEmployees.length === 0) {
        Message.info('当前没有可排班的员工');
        return;
      }
      // 请假日员工跳过、并统计跳过人数；计划与确认文案抽到纯函数里便于单测
      const plan = planBatchApply(
        filteredEmployees,
        dateStr,
        stamp,
        scheduleMap,
        blockedLeaveKeys,
      );

      const changed = plan.itemsToCreate.length + plan.toUpdate.length + plan.toDelete.length;
      if (changed === 0) {
        Message.info(
          plan.skippedOnLeave > 0
            ? `无需变更（${plan.skippedOnLeave} 名员工当日请假，已跳过）`
            : '无需变更的排班',
        );
        return;
      }

      // 清除/覆盖是破坏性操作，先让用户看到影响范围
      const confirmText = batchConfirmMessage(plan, dateStr, stamp);
      if (confirmText) {
        const ok = await confirmAction(stamp === 'clear' ? '清除当日排班' : '覆盖当日排班', confirmText);
        if (!ok) return;
      }

      setBatchLoading(true);
      try {
        const tasks: { label: string; run: Promise<{ code: number; message?: string; recalcSkipped?: number }> }[] = [];
        // 新建与覆盖合并成一次 batch（后端事务内 upsert）：100 人 1 次往返、整批原子
        const upsertItems = mergeUpsertItems(plan);
        if (upsertItems.length > 0) {
          const overwriteCount = plan.toUpdate.length;
          tasks.push({
            label:
              overwriteCount > 0
                ? `排班 ${upsertItems.length} 人（含覆盖 ${overwriteCount} 人）`
                : `新增 ${upsertItems.length} 人`,
            run: attendanceApi
              .batchCreateSchedule({ items: upsertItems })
              .then((r) => ({ code: r.code, message: r.message, recalcSkipped: r.data?.recalcSkipped })),
          });
        }
        if (plan.toDelete.length > 0) {
          tasks.push({
            label: `清除 ${plan.toDelete.length} 条排班`,
            run: attendanceApi
              // 一次批量删除，避免「清除当日」按人数发 N 次 DELETE
              .batchDeleteSchedules(plan.toDelete)
              .then((r) => ({ code: r.code, message: r.message, recalcSkipped: r.data?.recalcSkipped })),
          });
        }
        const results = await Promise.allSettled(tasks.map((t) => t.run));
        const failedLabels: string[] = [];
        let recalcSkippedTotal = 0;
        results.forEach((r, i) => {
          if (r.status === 'rejected' || (r.status === 'fulfilled' && r.value.code !== 0)) {
            failedLabels.push(tasks[i].label);
          } else if (r.status === 'fulfilled') {
            recalcSkippedTotal += r.value.recalcSkipped ?? 0;
          }
        });
        if (failedLabels.length > 0) {
          Message.warning(formatBatchFailure(failedLabels));
        } else {
          Message.success(batchResultMessage(plan, stamp));
        }
        warnRecalcSkipped(recalcSkippedTotal);
        await refetch();
      } catch {
        Message.error('批量操作失败');
      } finally {
        setBatchLoading(false);
      }
    },
    [filteredEmployees, scheduleMap, blockedLeaveKeys, refetch],
  );

  // ============ 交互 ============

  const handleCellClick = useCallback(
    (employee: ScheduleMatrixEmployee, dateStr: string) => {
      // 只读用户点了没反应会以为功能坏了，需要明确说明
      if (!canManage) {
        Message.info('仅可查看排班，没有考勤管理权限');
        return;
      }
      const key = `${employee.id}_${dateStr}`;
      // 整天假直接提示（半天假允许排班，日历上仍会显示请假标记）
      if (blockedLeaveKeys.has(key)) {
        Message.warning('该员工当日为整天假，不能排班');
        return;
      }
      if (stampMode) {
        if (stampValue === undefined) {
          Message.info('请先在印章模式下选择班次');
          return;
        }
        applyStamp(employee.id, dateStr, stampValue);
      } else {
        const existing = scheduleMap.get(key);
        setModal({
          visible: true,
          source: 'cell',
          employeeId: employee.id,
          employeeName: `${employee.name}（${employee.employeeNo}）`,
          workDate: dateStr,
          shiftId: existing?.shiftId,
          existingId: existing?.id ?? null,
        });
      }
    },
    [canManage, blockedLeaveKeys, stampMode, stampValue, applyStamp, scheduleMap],
  );

  const handleHeaderClick = useCallback(
    (dateStr: string) => {
      if (!canManage) return;
      if (stampMode) {
        if (stampValue === undefined) {
          Message.info('请先选择班次后再点击表头进行批量排班');
          return;
        }
        batchApplyDate(dateStr, stampValue);
      } else {
        // 弹窗模式：打开批量排班弹窗
        setModal({
          visible: true,
          source: 'header',
          workDate: dateStr,
          shiftId: undefined,
          existingId: null,
        });
      }
    },
    [canManage, stampMode, stampValue, batchApplyDate],
  );

  const openCreateModal = useCallback(() => {
    // 新增排班默认落到「今天」，但仅限当前查看的月份内；否则退回当月 1 号，
    // 避免默认日期落在看不见的月份导致保存后日历毫无变化
    const todayStr = fmtDate(today.getFullYear(), today.getMonth(), today.getDate());
    setModal({
      visible: true,
      source: 'create',
      workDate: todayStr >= monthStart && todayStr <= monthEnd ? todayStr : monthStart,
      shiftId: undefined,
      existingId: null,
    });
  }, [monthStart, monthEnd, today]);

  const closeModal = useCallback(() => {
    setModal((m) => ({ ...m, visible: false }));
  }, []);

  const handleModalOk = useCallback(async () => {
    if (modal.source === 'header') {
      // 批量排班弹窗：shiftId 必填；提供“清除当日”由独立按钮处理
      if (modal.shiftId === undefined) {
        Message.error('请选择班次');
        return;
      }
      setModalLoading(true);
      try {
        await batchApplyDate(modal.workDate, modal.shiftId);
        closeModal();
      } finally {
        setModalLoading(false);
      }
      return;
    }

    // cell / create
    if (modal.shiftId === undefined) {
      Message.error('请选择班次');
      return;
    }
    if (modal.source === 'create' && modal.employeeId === undefined) {
      Message.error('请选择员工');
      return;
    }

    setModalLoading(true);
    try {
      const dto: ScheduleCreateDto = {
        employeeId: modal.employeeId!,
        shiftId: modal.shiftId,
        workDate: modal.workDate,
      };
      if (modal.existingId) {
        const res = await attendanceApi.updateSchedule(modal.existingId, dto);
        if (res.code !== 0) {
          Message.error(res.message || '保存失败');
          return;
        }
        warnRecalcSkipped(res.data?.recalcSkipped);
      } else {
        const res = await attendanceApi.createSchedule(dto);
        if (res.code !== 0) {
          Message.error(res.message || '保存失败');
          return;
        }
        warnRecalcSkipped(res.data?.recalcSkipped);
      }
      Message.success('保存成功');
      closeModal();
      await refetch();
    } catch {
      Message.error('保存失败');
    } finally {
      setModalLoading(false);
    }
  }, [modal, batchApplyDate, closeModal, refetch]);

  const handleModalDelete = useCallback(async () => {
    if (!modal.existingId) return;
    // 删除不可撤销：先确认再调用接口
    const ok = await confirmAction(
      '删除排班',
      `将删除 ${modal.employeeName ?? ''} 在 ${modal.workDate} 的排班，此操作不可撤销。`,
    );
    if (!ok) return;
    setModalLoading(true);
    try {
      const res = await attendanceApi.deleteSchedule(modal.existingId);
      if (res.code !== 0) {
        Message.error(res.message || '删除失败');
        return;
      }
      warnRecalcSkipped(res.data?.recalcSkipped);
      Message.success('已删除排班');
      closeModal();
      await refetch();
    } catch {
      Message.error('删除失败');
    } finally {
      setModalLoading(false);
    }
  }, [modal, closeModal, refetch]);

  /** 弹窗内批量清除当天 */
  const handleModalBatchClear = useCallback(async () => {
    if (modal.source !== 'header') return;
    setModalLoading(true);
    try {
      await batchApplyDate(modal.workDate, 'clear');
      closeModal();
    } finally {
      setModalLoading(false);
    }
  }, [modal, batchApplyDate, closeModal]);

  /**
   * 单元格键盘导航：方向键/Home/End 在同一「员工 × 日期」网格里移动焦点。
   * 焦点在格子内时，容器的左右键滚动逻辑必须让位（stopPropagation）。
   */
  const handleCellKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>, row: number, col: number) => {
      let nextRow = row;
      let nextCol = col;
      switch (e.key) {
        case 'ArrowLeft':
          nextCol = Math.max(0, col - 1);
          break;
        case 'ArrowRight':
          nextCol = Math.min(daysInMonth - 1, col + 1);
          break;
        case 'ArrowUp':
          nextRow = Math.max(0, row - 1);
          break;
        case 'ArrowDown':
          nextRow = Math.min(filteredEmployees.length - 1, row + 1);
          break;
        case 'Home':
          nextCol = 0;
          break;
        case 'End':
          nextCol = daysInMonth - 1;
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      setActiveCell({ row: nextRow, col: nextCol });
      const next = tableWrapRef.current?.querySelector<HTMLButtonElement>(
        `[data-cal-row="${nextRow}"][data-cal-col="${nextCol}"]`,
      );
      next?.focus();
      // jsdom 未实现 scrollIntoView，这里做可选调用避免测试环境报错
      next?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    },
    [daysInMonth, filteredEmployees.length],
  );

  // 员工按 id 索引：单元格回调用 id 找 record，避免把 record 对象塞进 memo 的 props
  const employeesById = useMemo(() => {
    const m = new Map<number, ScheduleMatrixEmployee>();
    employees.forEach((e) => m.set(e.id, e));
    return m;
  }, [employees]);

  /**
   * 传给单元格的三回调必须引用恒定（useStableCallback）：
   * 单元格是 React.memo，回调每次换新引用 = 2604 个子树全部重渲染，
   * memo 等于白加。三个回调内部读到的仍是最新闭包（employeesById/当前模式等）。
   */
  const activateCell = useStableCallback((employeeId: number, dateStr: string) => {
    const employee = employeesById.get(employeeId);
    if (employee) handleCellClick(employee, dateStr);
  });
  const focusCell = useStableCallback((row: number, col: number) => {
    setActiveCell({ row, col });
  });
  const navigateCell = useStableCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>, row: number, col: number) => {
      handleCellKeyDown(e, row, col);
    },
  );

  // ============ 表格 ============

  const columns = useMemo<TableColumnProps<ScheduleMatrixEmployee>[]>(() => {
    const cols: TableColumnProps<ScheduleMatrixEmployee>[] = [
      {
        title: '员工',
        dataIndex: 'name',
        key: 'employee',
        fixed: 'left',
        width: 140,
        align: 'left',
        render: (_v: unknown, record: ScheduleMatrixEmployee) => (
          <div>
            <div className="font-medium text-text-1">{record.name}</div>
            <div className="text-xs text-text-3">{record.employeeNo}</div>
          </div>
        ),
      },
    ];

    for (let day = 1; day <= daysInMonth; day++) {
      const dateObj = new Date(viewYear, viewMonth, day);
      const dateStr = fmtDate(viewYear, viewMonth, day);
      const weekday = dateObj.getDay();
      const isWeekend = weekday === 0 || weekday === 6;
      const isToday =
        dateStr ===
        fmtDate(today.getFullYear(), today.getMonth(), today.getDate());

      cols.push({
        title: (
          <div className="flex flex-col items-center leading-tight">
            <span className={`text-xs ${isWeekend ? 'text-danger' : 'text-text-3'}`}>
              {WEEKDAY_LABELS[weekday]}
            </span>
            <span
              className={`text-sm font-medium ${isWeekend ? 'text-danger' : 'text-text-1'} ${
                isToday ? 'cal-day-today' : ''
              }`}
            >
              {day}
            </span>
          </div>
        ),
        dataIndex: `d_${day}`,
        key: `d_${day}`,
        width: 52,
        align: 'center',
        // 周末底色走**列级 className**（Arco 用 cs() 合并），不能用 onHeaderCell 的
        // className —— 后者是 Object.assign 覆盖，会把 arco-table-th 整个顶掉，
        // 表头灰底/边框在那几格断开，.arco-table-th.cal-weekend-head 也永远匹配不到。
        className: isWeekend ? 'cal-weekend-head' : undefined,
        // td 内边距只能走 cellStyle：onCell 返回的 padding/style 会被 Arco 丢弃
        // （td.js 只 pick 事件与 onMouse*），52px 的列会被 16px 横向内边距吃掉一半。
        cellStyle: { padding: 0 },
        onHeaderCell: () => ({
          onClick: () => handleHeaderClick(dateStr),
          // 表头也是操作入口：键盘可聚焦，Enter/空格等同点击（onHeaderCell 的属性会整体透传到 th）
          tabIndex: canManage ? (day === activeHeadDay ? 0 : -1) : undefined,
          'aria-label': canManage ? `${dateStr} 对当前筛选的 ${filteredEmployees.length} 人批量排班` : undefined,
          'data-cal-head': day,
          onFocus: () => setActiveHeadDay(day),
          onKeyDown: (e: ReactKeyboardEvent<HTMLTableCellElement>) => {
            if (!canManage) return;
            if (e.key === 'Enter' || e.key === ' ') {
              // 空格默认会滚动页面，必须拦掉
              e.preventDefault();
              handleHeaderClick(dateStr);
              return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const target = day + (e.key === 'ArrowRight' ? 1 : -1);
              if (target < 1 || target > daysInMonth) return;
              setActiveHeadDay(target);
              tableWrapRef.current
                ?.querySelector<HTMLTableCellElement>(`[data-cal-head="${target}"]`)
                ?.focus();
            }
          },
          // 这里的 style 会覆盖 headerCellStyle（同一 Object.assign），
          // 所以 padding 必须写在这里，否则周末表头比其它表头高 16px。
          style: { padding: '4px 0', cursor: canManage ? 'pointer' : 'default', userSelect: 'none' },
          title: canManage ? `对当日当前筛选的 ${filteredEmployees.length} 人批量排班` : '',
        }),
        /**
         * td 上**不挂 onClick**：整格已被内部的 `<button class="cal-cell">` 覆盖，
         * button 自己 stopPropagation 后调用同一个处理函数。挂两处等于每格多一个
         * 每次都换引用的函数 prop，2604 个 td 全部要重新 diff，却没有任何额外能力。
         * 这里只留 cursor 与 title（都是原始值，稳定时才不引起 patch）。
         */
        onCell: (record: ScheduleMatrixEmployee) => ({
          cursor: canManage ? (stampMode ? 'crosshair' : 'pointer') : 'default',
          title: (() => {
            const schedule = scheduleMap.get(`${record.id}_${dateStr}`);
            if (schedule?.shift) {
              return `${schedule.shift.name} ${schedule.shift.startTime}-${schedule.shift.endTime}`;
            }
            const leave = leaveMap.get(`${record.id}_${dateStr}`);
            return leave ? `已请假：${leave.vacationType?.name || ''}` : '';
          })(),
        }),
        render: (_v: unknown, record: ScheduleMatrixEmployee, rowIndex?: number) => {
          const schedule = scheduleMap.get(`${record.id}_${dateStr}`);
          const leave = leaveMap.get(`${record.id}_${dateStr}`);
          const row = rowIndex ?? 0;
          // 只传原始值（不传 schedule/leave 对象）：对象每次重建都会让 memo 失效，
          // 2604 个单元格就会在"打开弹窗"这种无关变更里全部重渲染（实测 115ms）。
          return (
            <ScheduleCell
              employeeId={record.id}
              employeeName={record.name}
              dateStr={dateStr}
              row={row}
              col={day - 1}
              focusable={row === focusRow && day - 1 === focusCol}
              shiftName={schedule?.shift?.name}
              shiftColor={schedule?.shift?.color}
              shiftLabel={schedule ? shiftLabels.get(schedule.shiftId) : undefined}
              leaveLabel={leave ? leave.vacationType?.name || '请假' : null}
              leaveBlocksDay={blockedLeaveKeys.has(`${record.id}_${dateStr}`)}
              onActivate={activateCell}
              onFocusCell={focusCell}
              onNavigate={navigateCell}
            />
          );
        },
      });
    }
    return cols;
  }, [
    daysInMonth,
    viewYear,
    viewMonth,
    scheduleMap,
    shiftLabels,
    leaveMap,
    blockedLeaveKeys,
    stampMode,
    canManage,
    filteredEmployees.length,
    focusRow,
    focusCol,
    activeHeadDay,
    handleHeaderClick,
    activateCell,
    focusCell,
    navigateCell,
  ]);

  // ============ 渲染 ============

  return (
      <PageContainer >
        {/* 顶部工具栏：期间 / 数据工具 / 筛选 / 主操作 四组，用分隔线分区、主操作居右。
            月份显示与直选合并为一个 MonthPicker（原来粗体月份标签 + 选择器重复展示同一信息）。 */}
        <div className="cal-toolbar mb-3">
          <div className="cal-toolbar-group">
            <Button
              icon={<IconLeft />}
              onClick={goPrevMonth}
              disabled={matrixLoading}
              aria-label="上一月"
            />
            {/* 月份直选：翻十几个月时不用一格一格点箭头 */}
            <DatePicker.MonthPicker
              value={`${viewYear}-${pad2(viewMonth + 1)}`}
              format="YYYY年MM月"
              allowClear={false}
              style={{ width: 132 }}
              onChange={(v: string) => {
                if (!v) return;
                const [y, m] = v.split('-').map(Number);
                if (!y || !m) return;
                setViewYear(y);
                setViewMonth(m - 1);
              }}
            />
            <Button
              icon={<IconRight />}
              onClick={goNextMonth}
              disabled={matrixLoading}
              aria-label="下一月"
            />
            <Button
              onClick={() => {
                setViewYear(today.getFullYear());
                setViewMonth(today.getMonth());
              }}
              disabled={matrixLoading || (viewYear === today.getFullYear() && viewMonth === today.getMonth())}
            >
              回到今天
            </Button>
          </div>

          <div className="cal-toolbar-sep" aria-hidden="true" />

          {/* 数据工具：低频操作降级为文字按钮，与期间控件拉开视觉权重 */}
          <div className="cal-toolbar-group">
            <Button
              icon={<IconRefresh />}
              onClick={retryAll}
              loading={matrixLoading || leavesLoading || shiftsLoading}
              aria-label="刷新"
              title="刷新"
            />
            {/* 导入排班是考勤管理写操作：无权限不渲染（下载模板/导出为查看类，不受限） */}
            <PermissionGate code="attendance:manage">
              <Button type="text" onClick={handleImport} loading={importing}>
                导入
              </Button>
            </PermissionGate>
            <Button type="text" onClick={handleDownloadImportTemplate}>下载模板</Button>
            <Button type="text" onClick={handleExport}>导出 Excel</Button>
          </div>

          <div className="cal-toolbar-sep" aria-hidden="true" />

          {/* 筛选：部门 + 员工搜索 */}
          <div className="cal-toolbar-group">
            <Select
              value={selectedDeptId}
              onChange={(v: number | undefined) => setSelectedDeptId(v)}
              style={{ width: 170 }}
              placeholder="全部部门"
              showSearch
              allowClear
            >
              {departments.map((d) => (
                <Select.Option key={d.id} value={d.id}>
                  {d.name}
                </Select.Option>
              ))}
            </Select>
            <Input
              prefix={<IconSearch />}
              value={keyword}
              onChange={setKeyword}
              placeholder="搜索员工姓名/工号"
              style={{ width: 190 }}
              allowClear
            />
          </div>

          {/* 主操作：印章模式 + 新增排班，推到最右形成视觉锚点 */}
          <div className="cal-toolbar-group cal-toolbar-end">
            {/* 印章模式是批量写排班入口：无 attendance:manage 不渲染 */}
            <PermissionGate code="attendance:manage">
              <span className="cal-toolbar-label">印章模式</span>
              <Switch checked={stampMode} onChange={setStampMode} />
            </PermissionGate>
            {stampMode && (
              <Select
                value={stampValue}
                onChange={(v: StampValue) => setStampValue(v)}
                style={{ width: 190 }}
                placeholder="选择班次印章"
                allowClear
                showSearch
                filterOption={(input: string, option: any) =>
                  String(option?.children ?? option?.label ?? '')
                    .toLowerCase()
                    .includes(String(input).toLowerCase())
                }
              >
                {shifts.map((s) => (
                  <Select.Option key={s.id} value={s.id}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span
                        style={{
                          display: 'inline-block',
                          width: 10,
                          height: 10,
                          borderRadius: 2,
                          background: s.color || DEFAULT_SHIFT_COLOR,
                          border: '1px solid var(--lx-border-2)',
                        }}
                      />
                      {s.name}（{s.startTime}-{s.endTime}）
                    </span>
                  </Select.Option>
                ))}
                <Select.Option value="clear">
                  <span className="text-danger">清除排班</span>
                </Select.Option>
              </Select>
            )}
            {/* 新增排班是考勤管理写操作：无权限不渲染 */}
            <PermissionGate code="attendance:manage">
              {!stampMode && (
                <Button type="primary" icon={<IconPlus />} onClick={openCreateModal}>
                  新增排班
                </Button>
              )}
            </PermissionGate>
          </div>
        </div>

        {/* 模式提示 + 班次图例 */}
        <div className="cal-legend mb-3">
          <Text className="text-xs text-text-3">
            {stampMode
              ? `印章模式：${stampValue === undefined ? '请选择班次印章' : stampValue === 'clear' ? '点击单元格清除排班，点击表头清除当日当前筛选的排班' : `点击单元格排班，点击表头对当日当前筛选的 ${filteredEmployees.length} 人批量排班`}`
              : `弹窗模式：点击单元格编辑单人排班，点击表头对当日当前筛选的 ${filteredEmployees.length} 人批量排班`}
          </Text>
          <Space size={4} wrap>
            {shifts.slice(0, 10).map((s) => (
              <Tag
                key={s.id}
                size="small"
                style={{
                  margin: 0,
                  backgroundColor: s.color || DEFAULT_SHIFT_COLOR,
                  color: getContrastColor(s.color),
                  border: 'none',
                }}
              >
                {s.name}
              </Tag>
            ))}
            <Tag color="orange" size="small" style={{ margin: 0 }}>
              橙色底 = 已审批请假
            </Tag>
          </Space>
        </div>

        {/* 数据加载失败：页面内常驻横幅 + 重试（toast 一闪而过会让人以为真的没数据） */}
        {loadError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 mb-3 px-4 py-2.5 rounded-md border border-danger-2 bg-danger-light text-danger text-sm"
          >
            <span>{loadError}</span>
            <Button size="small" onClick={retryAll}>
              重试
            </Button>
          </div>
        )}

        {/* 日历表格（统一 Pro 卡片外壳） */}
        <div
          ref={tableWrapRef}
          className="bg-surface border border-border-1 rounded-md overflow-hidden shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
          tabIndex={0}
          role="region"
          aria-label="排班日历，可用左右方向键横向滚动"
          onKeyDown={(e) => {
            const el = getHScrollEl();
            if (!el) return;
            // 键盘用户无法拖动固定底部长条，这里用方向键横向浏览月份格子
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              el.scrollLeft += e.key === 'ArrowLeft' ? -120 : 120;
              syncHScroll();
            }
          }}
        >
          {initialLoading ? (
            <div className="py-16 flex justify-center">
              <LoaderDots text="正在加载排班数据" />
            </div>
          ) : matrix == null && matrixError ? (
            // 只有「从没成功加载过」才用错误占位；已有数据时后台刷新失败仍展示表格，
            // 否则一次网络抖动就会把整张表（和用户刚写入的排班）一起藏掉
            <div className="py-16 text-center text-text-3 text-sm">数据加载失败，请点击重试</div>
          ) : (
            <Table
              columns={columns}
              data={filteredEmployees}
              rowKey="id"
              loading={matrixLoading && filteredEmployees.length > 0}
              pagination={false}
              scroll={{ x: 140 + 52 * daysInMonth }}
              border={{ wrapper: true, cell: true }}
              size="small"
              hover={false}
              noDataElement={selectedDeptId === undefined ? '当前范围暂无员工' : '当前部门暂无员工'}
            />
          )}
        </div>

        {/* 固定底部横向滚动条：无需滚到表格底部即可切换日期 */}
        <HSyncBar
          // 弹窗/批处理时隐藏：滚动条是 fixed 层，曾用 z-[1100] 浮在遮罩(1001)之上，
          // 开着弹窗还能拖它改表格位置；而且那时本来就不该操作背后的表。
          visible={!modal.visible && !batchLoading && hScroll.scrollWidth > hScroll.clientWidth + 2}
          scrollLeft={hScroll.scrollLeft}
          scrollWidth={hScroll.scrollWidth}
          clientWidth={hScroll.clientWidth}
          onSeek={handleHSeek}
        />

        {batchLoading && (
          <div className="fixed inset-0 flex flex-col items-center justify-center bg-overlay-soft z-[1001]">
            <LoaderDots text="批量操作中..." />
          </div>
        )}

        {/* 排班编辑弹窗 */}
        <ScheduleEditModal
          modal={modal}
          shifts={shifts}
          monthStart={monthStart}
          monthEnd={monthEnd}
          modalLoading={modalLoading}
          affectedCount={filteredEmployees.length}
          onShiftChange={(v) => setModal((m) => ({ ...m, shiftId: v }))}
          onEmployeeChange={(id, name) =>
            setModal((m) => ({ ...m, employeeId: id, employeeName: name }))
          }
          onDateChange={(d) => setModal((m) => ({ ...m, workDate: d }))}
          onOk={handleModalOk}
          onCancel={closeModal}
          onDelete={handleModalDelete}
          onBatchClear={handleModalBatchClear}
        />

        {/* 导入用的隐藏文件选择器：之前只声明 ref 没渲染 input，导致「导入」按钮点了没反应 */}
        <input
          ref={importInputRef}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          aria-label="选择排班导入文件"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // 清空 value，允许再次选择同一个文件
            e.target.value = '';
            if (file) void handleImportFile(file);
          }}
        />
      </PageContainer>
  );
}

// ============ 弹窗子组件 ============

interface ScheduleEditModalProps {
  modal: CellModalState;
  shifts: Shift[];
  /** 当前查看月份区间：新增排班的日期不能选到看不见的月份 */
  monthStart: string;
  monthEnd: string;
  modalLoading: boolean;
  /** 批量排班的影响范围（当前筛选的员工数），横幅里直接展示 */
  affectedCount: number;
  onShiftChange: (v: number | undefined) => void;
  onEmployeeChange: (id: number | undefined, name?: string) => void;
  onDateChange: (date: string) => void;
  onOk: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onBatchClear: () => void;
}

function ScheduleEditModal({
  modal,
  shifts,
  monthStart,
  monthEnd,
  modalLoading,
  affectedCount,
  onShiftChange,
  onEmployeeChange,
  onDateChange,
  onOk,
  onCancel,
  onDelete,
  onBatchClear,
}: ScheduleEditModalProps) {
  const isCell = modal.source === 'cell';
  const isHeader = modal.source === 'header';
  const isCreate = modal.source === 'create';

  const title = isHeader
    ? `批量排班 · ${modal.workDate}`
    : isCreate
      ? '新增排班'
      : `编辑排班 · ${modal.workDate}`;

  return (
    <Modal
      visible={modal.visible}
      title={title}
      onOk={onOk}
      onCancel={onCancel}
      confirmLoading={modalLoading}
      okText={isHeader ? '批量排班' : '保存'}
      cancelText="取消"
      maskClosable={false}
      style={{ width: 520 }}
    >
      <div className="flex flex-col gap-4 pt-1">
        {/* 影响范围横幅：批量写操作的语义色提示，替代原来的灰色说明墙 */}
        {isHeader && (
          <div className="cal-modal-banner">
            <IconExclamationCircleFill />
            <span>
              将在 <b>{modal.workDate}</b> 对当前筛选的 <b>{affectedCount}</b> 名员工批量排班
              {affectedCount === 0 && '（当前没有可排班员工）'}，已有排班会被覆盖。
            </span>
          </div>
        )}

        {/* 单人排班上下文：姓名 + 日期，替代原来的两个禁用输入框 */}
        {isCell && (
          <div className="cal-modal-context">
            <span className="cal-modal-context-name">{modal.employeeName || '员工'}</span>
            <span className="cal-modal-context-date">{modal.workDate}</span>
          </div>
        )}

        {isCreate && (
          <>
            <FieldRow label="员工">
              <EmployeeSelect
                value={modal.employeeId}
                onChange={(v) => onEmployeeChange(v as number, undefined)}
                placeholder="搜索并选择员工"
              />
            </FieldRow>
            <FieldRow label="日期">
              <DatePicker
                style={{ width: '100%' }}
                value={modal.workDate}
                format="YYYY-MM-DD"
                disabledDate={(current) => {
                  const d = current.format('YYYY-MM-DD');
                  return d < monthStart || d > monthEnd;
                }}
                onChange={(dateString: string) => onDateChange(dateString)}
              />
            </FieldRow>
          </>
        )}

        {/* 班次：色块卡片网格替代下拉 —— 颜色 / 名称 / 时段直接可见，点选即定 */}
        <div className="flex flex-col gap-2">
          <span className="cal-shift-label">
            班次<span className="text-danger ml-0.5">*</span>
          </span>
          <div className="cal-shift-grid" aria-label="选择班次">
            {shifts.map((s) => {
              const active = modal.shiftId === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`cal-shift-chip${active ? ' cal-shift-chip--active' : ''}`}
                  aria-pressed={active}
                  onClick={() => onShiftChange(s.id)}
                >
                  <span
                    className="cal-shift-dot"
                    style={{ background: s.color || DEFAULT_SHIFT_COLOR }}
                  />
                  <span className="cal-shift-name">{s.name}</span>
                  <span className="cal-shift-time">
                    {s.startTime}-{s.endTime}
                    {s.isNextDay ? ' 次日' : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 危险操作与主流程隔离：分隔线 + 左下角，右下角留给 取消/保存 */}
        {((isCell && modal.existingId) || isHeader) && (
          <div className="cal-modal-danger">
            {isCell && modal.existingId && (
              <Button type="text" status="danger" loading={modalLoading} onClick={onDelete}>
                删除该排班
              </Button>
            )}
            {isHeader && (
              <Button type="text" status="danger" loading={modalLoading} onClick={onBatchClear}>
                清除当日排班
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function FieldRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <label className="w-14 flex-shrink-0 text-right text-sm text-text-2">
        {label}
      </label>
      <div className="flex-1">{children}</div>
    </div>
  );
}

// ============ 固定底部横向滚动条 ============

interface HSyncBarProps {
  visible: boolean;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  onSeek: (ratio: number) => void;
}

/** 固定在视口底部的横向滚动条，镜像排班大表的横向位置 */
function HSyncBar({ visible, scrollLeft, scrollWidth, clientWidth, onSeek }: HSyncBarProps) {
  const draggingRef = useRef(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  if (!visible || clientWidth <= 0 || scrollWidth <= clientWidth) return null;

  const max = scrollWidth - clientWidth;
  const ratio = max > 0 ? scrollLeft / max : 0;
  const barWidth = Math.max(48, (clientWidth / scrollWidth) * 420);
  const offset = clamp(422 - barWidth) * ratio;

  const seekFromEvent = (clientX: number, rectLeft: number) => {
    const track = 422;
    const x = Math.max(0, Math.min(track, clientX - rectLeft));
    onSeek(x / track);
  };

  return (
    <div
      ref={barRef}
      className="fixed bottom-3 left-1/2 -translate-x-1/2"
      // z-index 必须低于 Arco 遮罩(1001)，否则弹窗打开时这条浮在遮罩之上
      style={{ zIndex: 'var(--lx-z-dropdown)' } as React.CSSProperties}
      aria-hidden="true"
      onPointerDown={(e) => {
        // setPointerCapture：快速拖动时指针移出长条不再中断拖拽，
        // 把后续 pointermove 事件持续锁在本元素上直到 pointerup
        e.currentTarget.setPointerCapture?.(e.pointerId);
        draggingRef.current = true;
        const rect = barRef.current?.getBoundingClientRect();
        if (rect) seekFromEvent(e.clientX, rect.left);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) {
          const rect = barRef.current?.getBoundingClientRect();
          if (rect) seekFromEvent(e.clientX, rect.left);
        }
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
    >
      <div
        className="h-2 rounded-full bg-overlay-strong border border-border-1 shadow-md flex items-center"
        style={{ width: 422, cursor: 'pointer' }}
      >
        <div
          className="h-2 rounded-full bg-brand"
          style={{
            width: barWidth,
            transform: `translateX(${offset}px)`,
            pointerEvents: 'none',
          }}
        />
      </div>
    </div>
  );
}

function clamp(n: number): number {
  return Math.max(0, n);
}

// ============ 单元格 ============

interface ScheduleCellProps {
  employeeId: number;
  employeeName: string;
  dateStr: string;
  row: number;
  col: number;
  /** 是否 roving tabindex 的当前停靠格（同一时刻只有一格为 true） */
  focusable: boolean;
  shiftName?: string;
  shiftColor?: string;
  /** 已算好的短名（见 lib/shift-label.ts），避免格子里再算一次 */
  shiftLabel?: string;
  /** 请假类型名；null 表示未请假（半天假也在此，仅作标记） */
  leaveLabel: string | null;
  /** 当天是否为**整天假**：只有这种情况才把格子画成"请假"、不允许排班 */
  leaveBlocksDay?: boolean;
  onActivate: (employeeId: number, dateStr: string) => void;
  onFocusCell: (row: number, col: number) => void;
  onNavigate: (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    row: number,
    col: number,
  ) => void;
}

/**
 * 排班日历的一格。
 *
 * 抽成 memo 子组件是为了让「与某格无关的变更」不再重渲染它：整表 84 人 × 31 天
 * = 2604 格，之前打开编辑弹窗（只改 modal 状态）也要把全部格子重新 reconcile，
 * 实测一次点击到下一帧 115ms。props 全是原始值，memo 的浅比较才有效。
 */
const ScheduleCell = memo(function ScheduleCell({
  employeeId,
  employeeName,
  dateStr,
  row,
  col,
  focusable,
  shiftName,
  shiftColor,
  shiftLabel,
  leaveLabel,
  leaveBlocksDay,
  onActivate,
  onFocusCell,
  onNavigate,
}: ScheduleCellProps) {
  // 半天假不算"整天被占"：那天可能已排班，画成请假会把排班盖掉
  const showLeave = !!leaveLabel && (leaveBlocksDay || !shiftName);
  const label = leaveBlocksDay
    ? `${employeeName} ${dateStr} 整天请假`
    : shiftName
      ? `${employeeName} ${dateStr} ${shiftName}`
      : leaveLabel
        ? `${employeeName} ${dateStr} ${leaveLabel}（半天）`
        : `${employeeName} ${dateStr} 未排班`;

  let content: JSX.Element;
  if (showLeave) {
    // 请假优先：请假日用浅橙底，避免与班次底色冲突
    content = (
      <div
        className="w-full h-full flex items-center justify-center"
        style={{ background: 'var(--lx-warning-light)' }}
      >
        <Tag color="orange" size="small" style={{ margin: 0, fontSize: 12 }}>
          请假
        </Tag>
      </div>
    );
  } else if (shiftName) {
    content = (
      <div
        className="cal-sched w-full h-full flex items-center justify-center"
        style={{ background: shiftColor || DEFAULT_SHIFT_COLOR, borderRadius: 4 }}
      >
        <span style={{ fontSize: 12, fontWeight: 500, color: getContrastColor(shiftColor) }}>
          {shiftLabel ?? (shiftName ? shortShiftName(shiftName) : '-')}
        </span>
      </div>
    );
  } else {
    content = <span className="text-text-4 text-xs">-</span>;
  }

  // 整格是一个原生 button：可用 Tab 聚焦、方向键在格间移动、Enter/空格等同点击
  return (
    <button
      type="button"
      data-cal-row={row}
      data-cal-col={col}
      aria-label={label}
      className="cal-cell"
      tabIndex={focusable ? 0 : -1}
      onFocus={() => onFocusCell(row, col)}
      onClick={(e) => {
        // td 上还挂着 onClick，这里阻止冒泡避免一次点击触发两次操作
        e.stopPropagation();
        onActivate(employeeId, dateStr);
      }}
      onKeyDown={(e) => onNavigate(e, row, col)}
    >
      {content}
    </button>
  );
});

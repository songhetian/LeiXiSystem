'use client';

import { notifyError } from '@/lib/request';
import { useState, useMemo, useRef } from 'react';
import { Message, Modal, Button, Table, Empty } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import ProTable, { ProTableColumn, ProTableToolbarAction } from '@/components/ProTable';
import StatusTag from '@/components/StatusTag';
import DataState from '@/components/DataState';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';
import { useCachedData } from '@/hooks/use-cached-data';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { useDepartments } from '@/hooks/use-departments';
import {
  attendanceApi,
  DailyRecord,
  DailyListResult,
  DailyListParams,
  PunchModificationListResult,
  PunchModificationRecord,
} from '@/services/attendance';
import { SearchFieldConfig } from '@/components/SearchForm';
import { usePermission } from '@/hooks/use-permission';
import { exportPagedExcel } from '@/lib/fetch-all';
import { formatDate, formatDateTime, todayStr, getTzParts } from '@/lib/format';
import { getApiErrorMessage } from '@/lib/api-error';
import { downloadBlob } from '@/lib/download';
import { parsePunchImportRows, buildPunchImportCsv } from '@/features/attendance/lib/punch-import';

/**
 * 日报状态：与后端 AttendanceDailyStatus 枚举一一对应。
 * 漏掉的枚举会原样吐英文（late_early / half_absent…），业务方读不懂。
 */
const statusMap: Record<string, { label: string; color: string }> = {
  normal: { label: '正常', color: 'green' },
  late: { label: '迟到', color: 'red' },
  early: { label: '早退', color: 'red' },
  late_early: { label: '迟到+早退', color: 'red' },
  absent: { label: '旷工', color: 'orangered' },
  half_absent: { label: '半天旷工', color: 'orangered' },
  abnormal: { label: '异常', color: 'gold' },
  makeup: { label: '补卡', color: 'arcoblue' },
  leave: { label: '请假', color: 'purple' },
  holiday: { label: '节假日出勤', color: 'purple' },
  weekend: { label: '周末出勤', color: 'gray' },
};

const statusOptions = Object.entries(statusMap).map(([value, { label }]) => ({ value, label }));

const baseSearchFields: SearchFieldConfig[] = [
  // 后端只接受 employeeId：此前用「工号」文本框，填了也被接口忽略，筛选看起来毫无反应
  { key: 'employeeId', label: '员工', type: 'employee', placeholder: '搜索姓名或工号', span: 4 },
  { key: 'startDate', label: '开始日期', type: 'date', placeholder: '请选择日期', span: 4 },
  { key: 'endDate', label: '结束日期', type: 'date', placeholder: '请选择日期', span: 4 },
  {
    key: 'status',
    label: '状态',
    type: 'select',
    placeholder: '请选择状态',
    options: statusOptions,
  },
];

/** 迟到/早退分钟数为 0 时展示 --，避免一眼看去全是 0 */
const minutesText = (v: number | null | undefined) => (v && v > 0 ? String(v) : '--');

/** 外出/出差时长：日报存分钟，展示换算成小时（保留 1~2 位小数） */
const minutesToHoursText = (v: number | null | undefined): string => {
  const minutes = Number(v ?? 0);
  if (!Number.isFinite(minutes) || minutes <= 0) return '--';
  return `${Number((minutes / 60).toFixed(2))}h`;
};

/** 导出用小时数值（数值单元格便于直接求和）；无数据留空 */
const minutesToHoursValue = (v: number | null | undefined): number | '' => {
  const minutes = Number(v ?? 0);
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  return Number((minutes / 60).toFixed(2));
};

const PUNCH_TYPE_LABEL: Record<string, string> = {
  in: '上班',
  out: '下班',
};

const MODIFY_RESULT_LABEL: Record<string, string> = {
  normal: '正常',
  outing: '外出',
  trip: '出差',
};

/** 默认导出区间：当前北京时间自然月 */
function currentMonthRange(): { startDate: string; endDate: string } {
  const { Y, M } = getTzParts(new Date());
  const lastDay = new Date(Date.UTC(Number(Y), Number(M), 0)).getUTCDate();
  return {
    startDate: `${Y}-${M}-01`,
    endDate: `${Y}-${M}-${String(lastDay).padStart(2, '0')}`,
  };
}

export default function AttendanceDailyPage() {
  const { can } = usePermission();
  const canManage = can('attendance:manage');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [exportingCompany, setExportingCompany] = useState(false);
  // 修改打卡弹窗
  const [modifyVisible, setModifyVisible] = useState(false);
  const [modifyTarget, setModifyTarget] = useState<DailyRecord | null>(null);
  const [modifyLoading, setModifyLoading] = useState(false);
  // 修改记录弹窗
  const [recordsVisible, setRecordsVisible] = useState(false);
  const [recordsPage, setRecordsPage] = useState(1);
  const [searchParams, setSearchParams] = useUrlFilters<Omit<DailyListParams, 'page' | 'pageSize'>>(
    {},
    { numberKeys: ['departmentId', 'employeeId'] },
  );
  const { departments } = useDepartments();

  // 部门维度筛选：后端 GET /attendance/daily 已支持 departmentId，这里补前端入口
  const searchFields = useMemo<SearchFieldConfig[]>(
    () => [
      // 部门放在最前：HR 最常用的口径是「按部门看今日/某日日报」，
      // 顺序控制折叠后首行可见字段 = 部门 / 员工 / 起止日期（状态折进「展开」）
      {
        key: 'departmentId',
        label: '部门',
        type: 'select',
        placeholder: '请选择部门',
        options: departments.map((d) => ({ value: d.id, label: d.name })),
      },
      ...baseSearchFields,
    ],
    [departments],
  );

  // SWR 缓存：以 页码/大小/筛选条件 为 key。同一查询在有效期内切回本页直接复用，不重复请求。
  const cacheKey = `attendance:daily:${JSON.stringify({ page, pageSize, search: searchParams })}`;
  const { data: result, loading, error, revalidate } = useCachedData<DailyListResult>(
    cacheKey,
    async () => {
      const res = await attendanceApi.getDailyList({ page, pageSize, ...searchParams });
      // 业务码非 0 视为失败，避免失败被渲染成「暂无日报数据」
      if (res.code !== 0) throw new Error(res.message || '考勤日报读取失败');
      return res;
    },
    { staleTime: 30_000 },
  );

  const data = result?.data?.list ?? [];
  const pagination = { current: page, pageSize, total: result?.data?.total ?? 0 };

  // 修改记录：按当前筛选的日期范围/员工查询，弹窗打开时才启用请求
  const recordsParams = useMemo(
    () => ({
      page: recordsPage,
      pageSize: 20,
      ...(searchParams.startDate ? { startDate: searchParams.startDate as string } : {}),
      ...(searchParams.endDate ? { endDate: searchParams.endDate as string } : {}),
      ...(searchParams.employeeId ? { employeeId: Number(searchParams.employeeId) } : {}),
    }),
    [recordsPage, searchParams],
  );
  const recordsKey = `attendance:punch-modifications:${JSON.stringify(recordsParams)}`;
  const {
    data: recordsRes,
    loading: recordsLoading,
    error: recordsError,
    revalidate: revalidateRecords,
  } = useCachedData<PunchModificationListResult>(
    recordsKey,
    async () => {
      const res = await attendanceApi.listPunchModifications(recordsParams);
      if (res.code !== 0) throw new Error(res.message || '修改记录读取失败');
      return res;
    },
    { staleTime: 0, enabled: recordsVisible },
  );
  const modificationRecords: PunchModificationRecord[] = recordsRes?.data?.list ?? [];

  const handleSearch = (values: Record<string, any>) => {
    setSearchParams(values);
    setPage(1);
  };

  const handleReset = () => {
    setSearchParams({});
    setPage(1);
  };

  // 导出 Excel：拉取符合当前筛选条件的全部日报
  const handleExport = async () => {
    // 统一入口：翻页取全量（后端 pageSize 上限 100）→ 导出 Excel → 统一空数据/失败提示
    await exportPagedExcel<DailyRecord>({
      fileName: `考勤日报_${todayStr()}.xlsx`,
      sheetName: '考勤日报',
      fetchPage: async (page, pageSize) => {
        const res = await attendanceApi.getDailyList({ page, pageSize, ...searchParams });
        if (res.code !== 0) throw new Error(res.message || '导出失败');
        return { list: res.data?.list ?? [], total: res.data?.total ?? 0 };
      },
      emptyMessage: '当前没有可导出的日报数据',
      errorMessage: '导出失败',
      columns: [
        // 导出口径与列表保持一致：字段是嵌套的 employee/shift，状态走 statusMap
        { title: '工号', value: (r: DailyRecord) => r.employee?.employeeNo ?? '' },
        { title: '姓名', value: (r: DailyRecord) => r.employee?.name ?? '' },
        { title: '部门', value: (r: DailyRecord) => r.employee?.department?.name ?? '' },
        { title: '日期', value: (r: DailyRecord) => formatDate(r.workDate, 'YYYY-MM-DD', '') },
        { title: '班次', value: (r: DailyRecord) => r.shift?.name ?? '' },
        { title: '上班打卡', value: (r: DailyRecord) => formatDate(r.firstPunch, 'HH:mm', '') },
        { title: '下班打卡', value: (r: DailyRecord) => formatDate(r.lastPunch, 'HH:mm', '') },
        { title: '迟到(分)', dataIndex: 'lateMinutes' },
        { title: '早退(分)', dataIndex: 'earlyMinutes' },
        { title: '外出时长(小时)', value: (r: DailyRecord) => minutesToHoursValue(r.outingMinutes) },
        { title: '出差时长(小时)', value: (r: DailyRecord) => minutesToHoursValue(r.tripMinutes) },
        // 加班不再从打卡推算（ADR-0041）：日报导出不含加班列，加班时长见月报/加班申请
        { title: '状态', value: (r: DailyRecord) => statusMap[r.status]?.label ?? r.status },
      ],
    });
  };

  // 导出公司考勤报表（xlsx 二进制）：按当前日期范围/部门，缺省用当前自然月
  const handleExportCompanyReport = async () => {
    const fallback = currentMonthRange();
    const startDate = (searchParams.startDate as string) || fallback.startDate;
    const endDate = (searchParams.endDate as string) || fallback.endDate;
    const departmentId = searchParams.departmentId ? Number(searchParams.departmentId) : undefined;
    setExportingCompany(true);
    try {
      const blob = await attendanceApi.exportCompanyReport({
        startDate,
        endDate,
        ...(departmentId ? { departmentId } : {}),
      });
      const fileName = `考勤报表_${startDate.replace(/-/g, '')}-${endDate.replace(/-/g, '')}.xlsx`;
      downloadBlob(blob, fileName);
      Message.success('公司考勤报表已导出');
    } catch (e) {
      notifyError(e, '导出失败');
    } finally {
      setExportingCompany(false);
    }
  };

  const openModifyModal = (record: DailyRecord) => {
    setModifyTarget(record);
    setModifyVisible(true);
  };

  const modifyInitialValues = useMemo(() => {
    if (!modifyTarget) return {};
    // 缺下班卡时默认改下班卡，否则默认改上班卡
    const punchType = modifyTarget.firstPunch && !modifyTarget.lastPunch ? 'out' : 'in';
    const sourceTime = punchType === 'out' ? modifyTarget.lastPunch : modifyTarget.firstPunch;
    return {
      punchType,
      newTime: sourceTime ? formatDate(sourceTime, 'HH:mm', '') : '',
      result: 'normal',
      reason: '',
      note: '',
    };
  }, [modifyTarget]);

  const modifyFormFields: FormFieldConfig[] = [
    {
      key: 'punchType',
      label: '打卡类型',
      type: 'select',
      required: true,
      options: [
        { value: 'in', label: '上班' },
        { value: 'out', label: '下班' },
      ],
    },
    {
      key: 'newTime',
      label: '新打卡时间',
      type: 'input',
      required: true,
      placeholder: 'HH:mm',
      rules: [{ pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: '时间格式应为 HH:mm' }],
    },
    {
      key: 'result',
      label: '打卡结果',
      type: 'select',
      required: true,
      options: [
        { value: 'normal', label: '正常' },
        { value: 'outing', label: '外出' },
        { value: 'trip', label: '出差' },
      ],
    },
    {
      key: 'reason',
      label: '修改原因',
      type: 'textarea',
      required: true,
      placeholder: '请输入修改原因',
    },
    {
      key: 'note',
      label: '备注',
      type: 'textarea',
      placeholder: '选填',
    },
  ];

  const handleModifySubmit = async (values: Record<string, any>) => {
    if (!modifyTarget) return;
    setModifyLoading(true);
    try {
      const res = await attendanceApi.adminModifyPunch({
        employeeId: modifyTarget.employeeId,
        workDate: formatDate(modifyTarget.workDate, 'YYYY-MM-DD', ''),
        punchType: values.punchType,
        newTime: values.newTime,
        result: values.result,
        reason: values.reason,
        ...(values.note ? { note: values.note } : {}),
      });
      if (res.code === 0) {
        Message.success('打卡记录已修改');
        setModifyVisible(false);
        await revalidate();
      } else {
        notifyError(res, '修改失败');
      }
    } catch (e) {
      notifyError(e, '修改失败');
    } finally {
      setModifyLoading(false);
    }
  };

  const openModifyRecords = () => {
    setRecordsPage(1);
    setRecordsVisible(true);
  };

  const handlePageChange = (page: number, pageSize: number) => {
    setPage(page);
    setPageSize(pageSize);
  };

  const runRecalc = async () => {
    // 重算范围按【北京时间】当月首末日构造：new Date(y, m, 1).toISOString() 会先把
    // 东八区月初零点换算成 UTC 再截断，得到的是上月末日（9/1 → '2026-08-31'），
    // 月末同理丢掉最后一天（9/30 → '2026-09-29'）。这里直接拼北京时间的日期串。
    const { Y, M } = getTzParts(new Date());
    const lastDay = new Date(Date.UTC(Number(Y), Number(M), 0)).getUTCDate();
    const startOfMonth = `${Y}-${M}-01`;
    const endOfMonth = `${Y}-${M}-${String(lastDay).padStart(2, '0')}`;

    try {
      const result = await attendanceApi.recalcDaily({
        startDate: startOfMonth,
        endDate: endOfMonth,
      });
      if (result.code === 0) {
        Message.success(`重新计算完成，更新 ${result.data?.count || 0} 条记录`);
        await revalidate();
      } else {
        notifyError(result, '计算失败');
      }
    } catch {
      Message.error('计算失败');
    }
  };

  // 重算会覆盖当月已生成的日报（含人工补卡后的结果），动手前把范围写清楚
  const handleRecalc = () => {
    const { Y, M } = getTzParts(new Date());
    const lastDay = new Date(Date.UTC(Number(Y), Number(M), 0)).getUTCDate();
    Modal.confirm({
      title: '重新计算日报',
      content: `将按排班与打卡重算北京时间 ${Y}-${M}-01 ~ ${Y}-${M}-${String(lastDay).padStart(2, '0')} 的日报，并覆盖现有计算结果。`,
      okText: '开始重算',
      cancelText: '取消',
      onOk: () => runRecalc(),
    });
  };

  // 模拟打卡：生成一条当前时间的打卡记录（等价于打卡机推一条数据）
  // 时间戳按展示时区（北京时间）拼装：宿主机时区不一定是 +08，用本地时间会打出偏移的打卡点
  const handleDemoPunch = async () => {
    const { Y, M, D, HH, mm, ss } = getTzParts(new Date());
    const ts = `${Y}-${M}-${D} ${HH}:${mm}:${ss}`;
    const csv = `工号,打卡时间,设备号\nE001,${ts},DEMO-001`;
    try {
      const result = await attendanceApi.importPunchLogs(csv);
      if (result.code === 0) {
        Message.success(`模拟打卡成功（E001 ${ts}），正在重算日报...`);
        await runRecalc();
      } else {
        notifyError(result, '模拟打卡失败');
      }
    } catch {
      Message.error('模拟打卡失败');
    }
  };

  /** 触发文件选择框（导入打卡 Excel/CSV） */
  const handleImportClick = () => importInputRef.current?.click();

  /** 下载打卡导入模板：打卡机未安装的过渡期，按模板填工号 + 打卡时间即可 */
  const handleDownloadTemplate = async () => {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.aoa_to_sheet([
      ['工号', '打卡时间', '设备号'],
      ['E001', `${todayStr()} 09:00:00`, 'IMPORT-001'],
      ['E002', `${todayStr()} 18:00:00`, 'IMPORT-001'],
    ]);
    ws['!cols'] = [{ wch: 12 }, { wch: 22 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '打卡导入');
    XLSX.writeFile(wb, '打卡记录导入模板.xlsx');
  };

  /** 解析导入的 Excel/CSV 打卡记录：写库后由后端自动重算对应日期日报 */
  const handleImportFile = async (file: File) => {
    setImporting(true);
    try {
      const buf = await file.arrayBuffer();
      const XLSX = await import('xlsx');
      // cellDates: true 让日期单元格直接读成 Date，否则读到的是 Excel 序列号
      const wb = XLSX.read(buf, { cellDates: true });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
      const { items, errors } = parsePunchImportRows(rows);
      if (items.length === 0) {
        Message.error(
          errors.length ? `没有可导入的有效数据：${errors.slice(0, 3).join('；')}` : '没有可导入的有效数据',
        );
        return;
      }
      const res = await attendanceApi.importPunchLogs(buildPunchImportCsv(items));
      if (res.code !== 0) {
        notifyError(res, '导入失败');
        return;
      }
      const data = res.data;
      const count = data?.count ?? 0;
      const skipped = data?.skipped ?? 0;
      const parts = [`新增 ${count} 条`];
      if (skipped > 0) parts.push(`跳过重复 ${skipped} 条`);
      if (data?.recalculated === false) {
        Message.warning(`打卡导入成功（${parts.join('，')}），但日报自动重算失败，请点击「重新计算」`);
      } else {
        Message.success(
          `打卡导入成功（${parts.join('，')}），已自动重算 ${data?.startDate ?? ''} ~ ${data?.endDate ?? ''} 日报`,
        );
      }
      if (errors.length) {
        Message.warning(`忽略 ${errors.length} 条无效数据：${errors.slice(0, 3).join('；')}`);
      }
      await revalidate();
    } catch {
      Message.error('导入失败，请检查文件格式');
    } finally {
      setImporting(false);
    }
  };

  const columns: ProTableColumn[] = [
    // 字段全部取后端真实出参：嵌套 employee / shift，打卡时间取 firstPunch / lastPunch
    { title: '工号', dataIndex: 'employeeNo', width: 100, render: (_: any, r: DailyRecord) => r.employee?.employeeNo ?? '--' },
    { title: '姓名', dataIndex: 'employeeName', width: 100, render: (_: any, r: DailyRecord) => r.employee?.name ?? '--' },
    { title: '部门', dataIndex: 'departmentName', width: 120, render: (_: any, r: DailyRecord) => r.employee?.department?.name ?? '--' },
    { title: '日期', dataIndex: 'workDate', width: 110, render: (v: string) => formatDate(v) },
    { title: '班次', dataIndex: 'shiftName', width: 100, render: (_: any, r: DailyRecord) => r.shift?.name ?? '--' },
    { title: '上班打卡', dataIndex: 'firstPunch', width: 100, render: (v: string | null) => formatDate(v, 'HH:mm', '--') },
    { title: '下班打卡', dataIndex: 'lastPunch', width: 100, render: (v: string | null) => formatDate(v, 'HH:mm', '--') },
    { title: '迟到(分)', dataIndex: 'lateMinutes', width: 90, align: 'center', render: (v: number) => minutesText(v) },
    { title: '早退(分)', dataIndex: 'earlyMinutes', width: 90, align: 'center', render: (v: number) => minutesText(v) },
    {
      title: '外出时长',
      dataIndex: 'outingMinutes',
      width: 100,
      align: 'center',
      render: (v: number) => minutesToHoursText(v),
    },
    {
      title: '出差时长',
      dataIndex: 'tripMinutes',
      width: 100,
      align: 'center',
      render: (v: number) => minutesToHoursText(v),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (value: string) => <StatusTag status={value} statusMap={statusMap} />,
    },
    ...(canManage
      ? ([
          {
            title: '操作',
            fixed: 'right',
            dataIndex: 'actions',
            width: 110,
            render: (_: any, record: DailyRecord) => (
              <Button type="text" size="small" onClick={() => openModifyModal(record)}>
                修改打卡
              </Button>
            ),
          },
        ] as ProTableColumn[])
      : []),
  ];

  // 导入打卡/模拟打卡/重算/改卡/修改记录是考勤管理写操作：无 attendance:manage 时不渲染（导出为查看类，不受限）
  const toolbar: ProTableToolbarAction[] = canManage
    ? [
        // 打卡机未安装时的过渡主入口：导入打卡 Excel 并自动重算日报
        { key: 'import', label: '导入打卡', type: 'primary', loading: importing, onClick: handleImportClick },
        { key: 'recalc', label: '重新计算', type: 'outline', onClick: handleRecalc },
        { key: 'modify-records', label: '修改记录', type: 'outline', onClick: openModifyRecords },
      ]
    : [];
  const secondaryActions: ProTableToolbarAction[] = [
    ...(canManage
      ? [
          { key: 'template', label: '下载模板', onClick: handleDownloadTemplate },
          // 模拟打卡保留为调试用次操作（写死 E001 当前时间一条记录）
          { key: 'demo-punch', label: '模拟打卡', onClick: handleDemoPunch },
        ]
      : []),
    {
      key: 'export-company',
      label: '导出公司考勤报表',
      loading: exportingCompany,
      onClick: handleExportCompanyReport,
      disabled: !can('attendance:view'),
    },
    { key: 'export', label: '导出 Excel', onClick: handleExport, disabled: !can('attendance:view') },
  ];

  return (
    <PageContainer>
      {/* 隐藏的文件选择器：由工具栏「导入打卡」触发 */}
      <input
        ref={importInputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        className="hidden"
        aria-label="选择打卡导入文件"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // 清空 value：同一文件再次选择也能触发 change
          e.target.value = '';
          if (file) void handleImportFile(file);
        }}
      />
      <ProTable
        columns={columns}
        data={data}
        rowKey="id"
        loading={loading}
        error={error}
        onRetry={revalidate}
        emptyElement={
          <Empty
            description={
              <div className="text-center">
                <p className="text-text-2 text-sm">暂无日报数据</p>
                <p className="text-text-3 text-xs mt-1">
                  日报由打卡与排班生成，可点击右上角「重新计算」生成
                </p>
              </div>
            }
          />
        }
        searchFields={searchFields}
        searchInitialValues={searchParams}
        searchColumn={4}
        onSearch={handleSearch}
        onReset={handleReset}
        toolbar={toolbar}
        secondaryActions={secondaryActions}
        pagination={pagination}
        onPageChange={handlePageChange}
      />

      {/* 管理员修改打卡：可改上下班卡时间与结果（正常/外出/出差），必填原因留痕 */}
      <ModalForm
        visible={modifyVisible}
        title={
          modifyTarget
            ? `修改打卡（${modifyTarget.employee?.name ?? ''} ${formatDate(modifyTarget.workDate, 'YYYY-MM-DD', '')}）`
            : '修改打卡'
        }
        fields={modifyFormFields}
        initialValues={modifyInitialValues}
        onOk={handleModifySubmit}
        onCancel={() => setModifyVisible(false)}
        confirmLoading={modifyLoading}
        okText="保存修改"
      />

      {/* 修改记录：展示管理员改卡留痕，按当前筛选日期范围/员工查询 */}
      <Modal
        title="打卡修改记录"
        visible={recordsVisible}
        onCancel={() => setRecordsVisible(false)}
        footer={null}
        style={{ width: 1000 }}
        autoFocus={false}
      >
        <DataState
          loading={recordsLoading}
          error={recordsError}
          onRetry={() => { void revalidateRecords(); }}
          isEmpty={!recordsLoading && !recordsError && modificationRecords.length === 0}
          emptyText="暂无修改记录"
        >
          <Table
            rowKey={(record: PunchModificationRecord) => String(record.id ?? `${record.employeeNo}-${record.workDate}-${record.createdAt}`)}
            size="small"
            border
            data={modificationRecords}
            pagination={{
              current: recordsPage,
              pageSize: 20,
              total: recordsRes?.data?.total ?? modificationRecords.length,
              showTotal: true,
              sizeCanChange: false,
              onChange: (p: number) => setRecordsPage(p),
            }}
            columns={[
              {
                title: '员工',
                dataIndex: 'employeeName',
                width: 140,
                render: (_: unknown, r: PunchModificationRecord) =>
                  r.employeeNo ? `${r.employeeName}（${r.employeeNo}）` : r.employeeName,
              },
              {
                title: '日期',
                dataIndex: 'workDate',
                width: 110,
                render: (v: string) => formatDate(v, 'YYYY-MM-DD', '-'),
              },
              {
                title: '类型',
                dataIndex: 'punchType',
                width: 80,
                render: (v: string) => PUNCH_TYPE_LABEL[v] ?? v,
              },
              { title: '新打卡时间', dataIndex: 'newPunchTime', width: 100 },
              {
                title: '结果',
                dataIndex: 'result',
                width: 80,
                render: (v: string) => MODIFY_RESULT_LABEL[v] ?? v,
              },
              { title: '原因', dataIndex: 'reason', width: 180, ellipsis: true },
              {
                title: '备注',
                dataIndex: 'note',
                width: 150,
                ellipsis: true,
                render: (v: string | null | undefined) => v || '--',
              },
              { title: '操作人', dataIndex: 'operatorName', width: 100 },
              {
                title: '时间',
                dataIndex: 'createdAt',
                width: 160,
                render: (v: string) => formatDateTime(v),
              },
            ]}
          />
        </DataState>
      </Modal>
    </PageContainer>
  );
}

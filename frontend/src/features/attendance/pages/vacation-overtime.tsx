'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { Message, Space, Button } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import ProTable, { ProTableColumn } from '@/components/ProTable';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';
import { attendanceApi, OvertimeRecord, OvertimeCreateDto } from '@/services/attendance';
import { employeeApi } from '@/services/employee';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';
import { getApiErrorMessage } from '@/lib/api-error';
import { exportToExcel } from '@/lib/excel';
import { todayStr, formatDate } from '@/lib/format';

const COMPENSATION_LABELS: Record<string, string> = {
  comp_time: '转调休',
  overtime_pay: '转加班费',
  pending: '待选择',
};

export default function VacationOvertimePage() {
  const { can } = usePermission();

  const [overtimePage, setOvertimePage] = useState(1);
  const [overtimePageSize, setOvertimePageSize] = useState(20);
  const [overtimeModalVisible, setOvertimeModalVisible] = useState(false);
  const [overtimeModalLoading, setOvertimeModalLoading] = useState(false);
  // 申请表单里的起止时间（用于实时预览本次加班时长）
  const [overtimeRange, setOvertimeRange] = useState<string[] | null>(null);
  // 补偿方式：决定审批通过后折算调休、进入加班费，还是保留待选（ADR-0042/0043）
  const [overtimeCompensation, setOvertimeCompensation] = useState<'comp_time' | 'overtime_pay' | 'pending'>('pending');

  // 个人信息 / 加班记录统一走 SWR 共享缓存
  const { data: myEmployee } = useCachedData('employee:me', async () => {
    const res = await employeeApi.getMe();
    if (res.code !== 0 || !res.data) throw new Error(res.message || '个人信息加载失败');
    return res.data;
  }, { staleTime: 5 * 60_000 });

  const {
    data: overtimesRes,
    loading: overtimeLoading,
    error: overtimesError,
    revalidate: revalidateOvertimes,
  } = useCachedData(
    `attendance:my-overtimes:${overtimePage}:${overtimePageSize}`,
    () => attendanceApi.getMyOvertimes(),
    { staleTime: 30_000 },
  );
  const overtimeData = overtimesRes?.data;
  const overtimes: OvertimeRecord[] = Array.isArray(overtimeData)
    ? overtimeData
    : (overtimeData?.list ?? []);
  const overtimePagination = {
    current: overtimePage,
    pageSize: overtimePageSize,
    total: overtimeData?.total ?? overtimes.length,
  };
  const overtimeError =
    overtimesError ??
    (overtimesRes && overtimesRes.code !== 0 ? overtimesRes.message || '获取加班记录失败' : null);

  const fetchOvertimes = (page = 1, pageSize = 20) => {
    if (page === overtimePage && pageSize === overtimePageSize) {
      return revalidateOvertimes();
    }
    setOvertimePage(page);
    setOvertimePageSize(pageSize);
    return Promise.resolve(null);
  };

  const getStatusTag = (status: string) => {
    // 状态列统一用公共 StatusTag（Arco Design Pro 标准），color 为语义色
    const map: Record<string, { label: string; color: string }> = {
      pending: { label: '待提交', color: 'default' },
      approving: { label: '审批中', color: 'info' },
      approved: { label: '已通过', color: 'success' },
      rejected: { label: '已拒绝', color: 'danger' },
      cancelled: { label: '已取消', color: 'default' },
    };
    return <StatusTag status={status} statusMap={map} />;
  };

  const handleAddOvertime = () => {
    setOvertimeRange(null);
    setOvertimeCompensation('pending');
    setOvertimeModalVisible(true);
  };

  const handleChooseCompensation = async (id: number, compensation: 'comp_time' | 'overtime_pay') => {
    try {
      const res = await attendanceApi.chooseOvertimeCompensation(id, compensation);
      if (res.code === 0) {
        Message.success(compensation === 'comp_time' ? '已选择转调休' : '已选择转加班费');
        fetchOvertimes(overtimePagination.current, overtimePagination.pageSize);
      } else {
        notifyError(res, '操作失败');
      }
    } catch (e) {
      notifyError(e, '操作失败');
    }
  };

  /** 起止时间 → 时长（小时，保留 1 位）；非法区间返回 null */
  const hoursOfRange = (range: string[] | null): number | null => {
    if (!range || range.length !== 2) return null;
    const [start, end] = range;
    if (!start || !end) return null;
    const deltaMs = new Date(end).getTime() - new Date(start).getTime();
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return null;
    return Math.round((deltaMs / 3600000) * 10) / 10;
  };
  const previewHours = hoursOfRange(overtimeRange);

  // 导出加班记录到 Excel
  const handleExportOvertime = async () => {
    const statusMap: Record<string, string> = {
      pending: '待提交', approving: '审批中', approved: '已通过', rejected: '已拒绝', cancelled: '已取消',
    };
    if (!(await exportToExcel(
      `加班记录_${todayStr()}.xlsx`,
      '加班记录',
      [
        // 后端返回的是 Date 序列化后的 ISO 串，必须按北京时间格式化，避免 ISO 原始串泄漏到表格
        { title: '加班日期', value: (r: OvertimeRecord) => formatDate(r.overtimeDate, 'YYYY-MM-DD') },
        { title: '开始时间', value: (r: OvertimeRecord) => formatDate(r.startTime, 'YYYY-MM-DD HH:mm') },
        { title: '结束时间', value: (r: OvertimeRecord) => formatDate(r.endTime, 'YYYY-MM-DD HH:mm') },
        { title: '时长(小时)', dataIndex: 'hours' },
        {
          title: '补偿方式',
          value: (r: OvertimeRecord) => COMPENSATION_LABELS[r.compensation ?? 'comp_time'] ?? '转调休',
        },
        { title: '原因', dataIndex: 'reason' },
        { title: '状态', value: (r: OvertimeRecord) => statusMap[r.status] ?? r.status },
      ],
      overtimes as OvertimeRecord[],
    ))) {
      Message.info('当前没有可导出的加班记录');
    }
  };

  const handleOvertimeSubmit = async (values: Record<string, any>) => {
    if (!myEmployee) {
      Message.error('未获取到员工信息');
      return;
    }
    setOvertimeModalLoading(true);
    try {
      const [start, end] = (values.timeRange ?? []) as [string, string];
      // 时长 = 结束 - 开始（支持跨天），精确到 0.1 小时；后端也会按起止时间重算并以此为准
      const hours = hoursOfRange([start, end]);
      if (!start || !end || hours === null) {
        Message.warning('请选择正确的加班开始与结束时间（结束时间需晚于开始时间）');
        return;
      }
      const dto: OvertimeCreateDto = {
        employeeId: myEmployee.id,
        overtimeDate: start.slice(0, 10),
        startTime: start,
        endTime: end,
        hours,
        // 未选时交给后端按系统默认策略兜底（保留待选 / 自动转调休 / 自动转加班费）
        ...(values.compensation ? { compensation: values.compensation } : {}),
        reason: values.reason,
      };
      const res = await attendanceApi.createOvertime(dto);
      if (res.code === 0) {
        Message.success('申请已提交，请等待审批');
        setOvertimeModalVisible(false);
        // 保留当前页，避免提交后列表跳回第 1 页
        fetchOvertimes(overtimePagination.current, overtimePagination.pageSize);
      } else {
        notifyError(res, '提交失败');
      }
    } catch (e) {
      Message.error('提交失败');
    } finally {
      setOvertimeModalLoading(false);
    }
  };

  const handleSubmitApproval = async (id: number) => {
    try {
      const res = await attendanceApi.submitOvertime(id);
      if (res.code === 0) {
        Message.success('已提交审批');
        // 保留当前页，避免提交后列表跳回第 1 页
        fetchOvertimes(overtimePagination.current, overtimePagination.pageSize);
      } else {
        notifyError(res, '提交失败');
      }
    } catch (e) {
      Message.error('提交失败');
    }
  };

  const overtimeColumns: ProTableColumn[] = [
    { title: '加班日期', dataIndex: 'overtimeDate', width: 120, render: (value: string) => formatDate(value, 'YYYY-MM-DD') },
    { title: '开始时间', dataIndex: 'startTime', width: 140, render: (value: string) => formatDate(value, 'YYYY-MM-DD HH:mm') },
    { title: '结束时间', dataIndex: 'endTime', width: 140, render: (value: string) => formatDate(value, 'YYYY-MM-DD HH:mm') },
    { title: '时长(小时)', dataIndex: 'hours', width: 100 },
    {
      title: '补偿方式',
      dataIndex: 'compensation',
      width: 110,
      render: (value: string) => COMPENSATION_LABELS[value ?? 'comp_time'] ?? '转调休',
    },
    { title: '原因', dataIndex: 'reason', width: 200, ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) => getStatusTag(value),
    },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      width: 200,
      render: (_: any, record: OvertimeRecord) => (
        <Space>
          {record.status === 'pending' && (
            <Button size="small" type="text" onClick={() => handleSubmitApproval(record.id)}>提交审批</Button>
          )}
          {record.status === 'approved' && record.compensation === 'pending' && (
            <>
              <Button size="small" type="text" onClick={() => handleChooseCompensation(record.id, 'comp_time')}>
                转调休
              </Button>
              <Button size="small" type="text" onClick={() => handleChooseCompensation(record.id, 'overtime_pay')}>
                转加班费
              </Button>
            </>
          )}
        </Space>
      ),
    },
  ];

  const overtimeFormFields: FormFieldConfig[] = [
    {
      key: 'timeRange',
      label: '加班时间',
      type: 'range',
      required: true,
      placeholder: '开始时间,结束时间（支持跨天）',
    },
    {
      key: 'compensation',
      label: '补偿方式',
      type: 'select',
      placeholder: '不选则按系统默认策略（保留待选）',
      options: [
        { label: '保留待选（月报确认前再决定，超期自动处理）', value: 'pending' },
        { label: '转调休（按 8 小时 = 1 天折算调休额度）', value: 'comp_time' },
        { label: '转加班费（按系统设置的加班费倍率计薪）', value: 'overtime_pay' },
      ],
    },
    { key: 'reason', label: '加班原因', type: 'textarea', placeholder: '请输入原因' },
  ];

  return (
    <PageContainer >
      <ProTable
        columns={overtimeColumns}
        data={overtimes}
        rowKey="id"
        loading={overtimeLoading}
        error={overtimeError}
        onRetry={() => fetchOvertimes(overtimePagination.current, overtimePagination.pageSize)}
        toolbar={[
          { key: 'add', label: '申请加班', type: 'primary', onClick: handleAddOvertime },
          { key: 'export', label: '导出 Excel', onClick: handleExportOvertime },
        ]}
        pagination={overtimePagination}
        onPageChange={(p, ps) => fetchOvertimes(p, ps)}
      />

      <ModalForm
        visible={overtimeModalVisible}
        title="申请加班"
        fields={overtimeFormFields}
        onOk={handleOvertimeSubmit}
        onCancel={() => setOvertimeModalVisible(false)}
        onValuesChange={(key, value) => {
          if (key === 'timeRange') setOvertimeRange(Array.isArray(value) ? value : null);
          if (key === 'compensation') {
            setOvertimeCompensation(
              value === 'overtime_pay' || value === 'comp_time' ? value : 'pending',
            );
          }
        }}
        confirmLoading={overtimeModalLoading}
        width={500}
        extra={
          overtimeRange && overtimeRange.length === 2 && overtimeRange[0] && overtimeRange[1] ? (
            <div className="rounded-lg border border-border-1 bg-bg-secondary px-3 py-2 text-xs leading-5 text-text-2">
              {previewHours !== null ? (
                <>
                  本次加班时长约 <span className="font-semibold text-brand tabular-nums">{previewHours}</span> 小时
                  <span className="text-text-4">
                    （按起止时间自动计算；
                    {overtimeCompensation === 'overtime_pay'
                      ? '审批通过后按系统设置的加班费倍率计薪，不折算调休'
                      : overtimeCompensation === 'pending'
                        ? '审批通过后保留待选，可在该月月报确认前选择转调休或转加班费，超期自动处理'
                        : '审批通过后按 8 小时 = 1 天折算调休额度，不计加班费'}
                    ）
                  </span>
                </>
              ) : (
                <span className="text-danger-text">结束时间需晚于开始时间</span>
              )}
            </div>
          ) : null
        }
      />
    </PageContainer>
  );
}

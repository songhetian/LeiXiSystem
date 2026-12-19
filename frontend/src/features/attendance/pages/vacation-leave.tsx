'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { Message, Space, Button } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import ProTable, { ProTableColumn } from '@/components/ProTable';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';
import { attendanceApi, LeaveRecord, LeaveCreateDto } from '@/services/attendance';
import { employeeApi } from '@/services/employee';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';
import { exportToExcel } from '@/lib/excel';
import { todayStr } from '@/lib/format';
import { isMonthlyDays } from '@/lib/vacation-type';

/** 请假表单的假期类型下拉项：monthlyDays 为 12 元素数组即月假 */
interface VacationTypeOption {
  id: number;
  name: string;
  monthlyDays: number[] | null;
}

const MONTH_OPTIONS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: `${i + 1} 月`,
}));

export default function VacationLeavePage() {
  const { can } = usePermission();

  const [leavePage, setLeavePage] = useState(1);
  const [leavePageSize, setLeavePageSize] = useState(20);
  const [leaveModalVisible, setLeaveModalVisible] = useState(false);
  const [leaveModalLoading, setLeaveModalLoading] = useState(false);

  // 表单中当前选中的假期类型：月假类型需额外展示「抵扣月份」
  const [selectedTypeId, setSelectedTypeId] = useState<number | null>(null);

  // 个人信息 / 假期类型 / 请假列表统一走 SWR 共享缓存（禁止页面内手写 setLoading 范式）
  const { data: myEmployee } = useCachedData('employee:me', async () => {
    const res = await employeeApi.getMe();
    if (res.code !== 0 || !res.data) throw new Error(res.message || '个人信息加载失败');
    return res.data;
  }, { staleTime: 5 * 60_000 });

  const { data: balancesRes, revalidate: revalidateBalances } = useCachedData(
    `attendance:my-balances:${new Date().getFullYear()}`,
    () => attendanceApi.getMyBalances({ year: new Date().getFullYear() }),
    { staleTime: 60_000 },
  );
  const vacationTypes: VacationTypeOption[] = (() => {
    const balances = balancesRes?.code === 0 && Array.isArray(balancesRes.data) ? balancesRes.data : [];
    return [...new Set(balances.map((b) => b.vacationType.id))].map((id) => {
      const b = balances.find((x) => x.vacationType.id === id)!;
      return {
        id: b.vacationType.id,
        name: b.vacationType.name,
        monthlyDays: b.vacationType.monthlyDays ?? null,
      };
    });
  })();

  const {
    data: leavesRes,
    loading: leaveLoading,
    error: leavesError,
    revalidate: revalidateLeaves,
  } = useCachedData(
    `attendance:my-leaves:${leavePage}:${leavePageSize}`,
    () => attendanceApi.getMyLeaves({ page: leavePage, pageSize: leavePageSize }),
    { staleTime: 30_000 },
  );
  const leavesData = leavesRes?.data;
  // 后端接口一致返回 {list,total,page,pageSize}；旧版可能返回裸数组，兜底保留。
  const leaves: LeaveRecord[] = Array.isArray(leavesData) ? leavesData : (leavesData?.list ?? []);
  const leavePagination = {
    current: leavePage,
    pageSize: leavePageSize,
    total: leavesData?.total ?? leaves.length,
  };
  const leaveError =
    leavesError ??
    (leavesRes && leavesRes.code !== 0 ? leavesRes.message || '获取请假记录失败' : null);

  const fetchLeaves = (page = 1, pageSize = 20) => {
    if (page === leavePage && pageSize === leavePageSize) {
      return revalidateLeaves();
    }
    setLeavePage(page);
    setLeavePageSize(pageSize);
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

  const handleAddLeave = () => {
    setSelectedTypeId(null);
    setLeaveModalVisible(true);
  };

  const handleCloseLeaveModal = () => {
    setLeaveModalVisible(false);
    setSelectedTypeId(null);
  };

  // 导出请假记录到 Excel
  const handleExportLeave = async () => {
    const statusMap: Record<string, string> = {
      pending: '待提交', approving: '审批中', approved: '已通过', rejected: '已拒绝', cancelled: '已取消',
    };
    if (!(await exportToExcel(
      `请假记录_${todayStr()}.xlsx`,
      '请假记录',
      [
        { title: '假期类型', value: (r: LeaveRecord) => r.vacationType?.name ?? '-' },
        { title: '开始日期', dataIndex: 'startDate' },
        { title: '结束日期', dataIndex: 'endDate' },
        { title: '天数', dataIndex: 'days' },
        { title: '原因', dataIndex: 'reason' },
        { title: '状态', value: (r: LeaveRecord) => statusMap[r.status] ?? r.status },
      ],
      leaves as LeaveRecord[],
    ))) {
      Message.info('当前没有可导出的请假记录');
    }
  };

  const handleLeaveSubmit = async (values: Record<string, any>) => {
    if (!myEmployee) {
      Message.error('未获取到员工信息');
      return;
    }
    setLeaveModalLoading(true);
    try {
      const start = new Date(values.startDate);
      const end = new Date(values.endDate);
      const days = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
      const dto: LeaveCreateDto = {
        employeeId: myEmployee.id,
        vacationTypeId: Number(values.vacationTypeId),
        startDate: values.startDate,
        endDate: values.endDate,
        days,
        ...(values.month ? { month: Number(values.month) } : {}),
        reason: values.reason,
      };
      const res = await attendanceApi.createLeave(dto);
      if (res.code === 0) {
        Message.success('申请已提交，请等待审批');
        handleCloseLeaveModal();
        // 保留当前页，避免提交后列表跳回第 1 页
        await revalidateLeaves();
        await revalidateBalances();
      } else {
        notifyError(res, '提交失败');
      }
    } catch (e) {
      Message.error('提交失败');
    } finally {
      setLeaveModalLoading(false);
    }
  };

  const handleSubmitApproval = async (id: number) => {
    try {
      const res = await attendanceApi.submitLeave(id);
      if (res.code === 0) {
        Message.success('已提交审批');
        // 保留当前页，避免提交后列表跳回第 1 页
        await revalidateLeaves();
      } else {
        notifyError(res, '提交失败');
      }
    } catch (e) {
      Message.error('提交失败');
    }
  };

  const leaveColumns: ProTableColumn[] = [
    { title: '假期类型', dataIndex: 'vacationTypeName', width: 120, render: (_: any, r: LeaveRecord) => r.vacationType?.name || '-' },
    { title: '开始日期', dataIndex: 'startDate', width: 120 },
    { title: '结束日期', dataIndex: 'endDate', width: 120 },
    { title: '天数', dataIndex: 'days', width: 80 },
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
      width: 140,
      render: (_: any, record: LeaveRecord) => (
        <Space>
          {record.status === 'pending' && (
            <Button size="small" type="text" onClick={() => handleSubmitApproval(record.id)}>提交审批</Button>
          )}
        </Space>
      ),
    },
  ];

  const selectedType = vacationTypes.find((t) => t.id === selectedTypeId);

  const leaveFormFields: FormFieldConfig[] = [
    {
      key: 'vacationTypeId',
      label: '假期类型',
      type: 'select',
      required: true,
      options: vacationTypes.map((t) => ({ value: String(t.id), label: t.name })),
    },
    // 月假不结转，只能抵扣当月，故必须显式选择抵扣月份
    ...(isMonthlyDays(selectedType?.monthlyDays)
      ? ([
          {
            key: 'month',
            label: '抵扣月份',
            type: 'select',
            required: true,
            placeholder: '请选择抵扣月份',
            options: MONTH_OPTIONS,
          },
        ] as FormFieldConfig[])
      : []),
    { key: 'startDate', label: '开始日期', type: 'input', required: true, placeholder: 'YYYY-MM-DD' },
    { key: 'endDate', label: '结束日期', type: 'input', required: true, placeholder: 'YYYY-MM-DD' },
    { key: 'reason', label: '请假原因', type: 'textarea', required: true, placeholder: '请输入原因' },
  ];

  return (
    <PageContainer >
      <ProTable
        columns={leaveColumns}
        data={leaves}
        rowKey="id"
        loading={leaveLoading}
        error={leaveError}
        onRetry={() => fetchLeaves(leavePagination.current, leavePagination.pageSize)}
        toolbar={[
          { key: 'add', label: '申请请假', type: 'primary', onClick: handleAddLeave },
          { key: 'export', label: '导出 Excel', onClick: handleExportLeave },
        ]}
        pagination={leavePagination}
        onPageChange={(p, ps) => fetchLeaves(p, ps)}
      />

      <ModalForm
        visible={leaveModalVisible}
        title="申请请假"
        fields={leaveFormFields}
        onOk={handleLeaveSubmit}
        onCancel={handleCloseLeaveModal}
        onValuesChange={(key, value) => {
          if (key === 'vacationTypeId') setSelectedTypeId(value ? Number(value) : null);
        }}
        confirmLoading={leaveModalLoading}
        width={500}
      />
    </PageContainer>
  );
}

'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { Message, Space, Button, Empty } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import ProTable, { ProTableColumn, ProTableToolbarAction } from '@/components/ProTable';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';
import { ConfirmButton } from '@/components/ConfirmButton';
import { SearchFieldConfig } from '@/components/SearchForm';
import {
  attendanceApi,
  FieldWorkCreateDto,
  FieldWorkListParams,
  FieldWorkListResult,
  FieldWorkRecord,
  FieldWorkType,
} from '@/services/attendance';
import { useCachedData } from '@/hooks/use-cached-data';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { getApiErrorMessage } from '@/lib/api-error';
import { formatDateTime } from '@/lib/format';
import { LEAVE_STATUS_MAP } from '@/features/attendance/lib/status-maps';

const TYPE_OPTIONS: { label: string; value: FieldWorkType }[] = [
  { label: '外出', value: 'outing' },
  { label: '出差', value: 'trip' },
];

const TYPE_LABEL: Record<string, string> = {
  outing: '外出',
  trip: '出差',
};

const STATUS_MAP = LEAVE_STATUS_MAP;

/** 外勤申请页：员工提交外出/出差申请，审批通过后围栏外打卡才可记为「外勤」 */
export default function FieldWorkPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchParams, setSearchParams] = useUrlFilters<Omit<FieldWorkListParams, 'page' | 'pageSize'>>(
    {},
    { numberKeys: ['employeeId'] },
  );

  const [modalVisible, setModalVisible] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);

  const cacheKey = `attendance:field-work:${JSON.stringify({ page, pageSize, search: searchParams })}`;
  const { data: res, loading, error, revalidate } = useCachedData<FieldWorkListResult>(
    cacheKey,
    async () => {
      const result = await attendanceApi.listFieldWorks({ page, pageSize, ...searchParams });
      if (result.code !== 0) throw new Error(result.message || '外勤申请读取失败');
      return result;
    },
    { staleTime: 30_000 },
  );

  const data = res?.data?.list ?? [];
  const pagination = {
    current: res?.data?.page ?? page,
    pageSize: res?.data?.pageSize ?? pageSize,
    total: res?.data?.total ?? 0,
  };

  const handleSearch = (values: Record<string, any>) => {
    setSearchParams(values);
    setPage(1);
  };

  const handleReset = () => {
    setSearchParams({});
    setPage(1);
  };

  const handlePageChange = (nextPage: number, nextPageSize: number) => {
    setPage(nextPage);
    setPageSize(nextPageSize);
  };

  const openCreate = () => setModalVisible(true);

  const handleCreate = async (values: Record<string, any>) => {
    setModalLoading(true);
    try {
      const dto: FieldWorkCreateDto = {
        type: values.type as FieldWorkType,
        startTime: values.startTime,
        endTime: values.endTime,
        reason: values.reason,
      };
      const result = await attendanceApi.createFieldWork(dto);
      if (result.code === 0) {
        Message.success('外勤申请已创建，请提交审批');
        setModalVisible(false);
        await revalidate();
      } else {
        notifyError(result, '创建失败');
      }
    } catch (e) {
      notifyError(e, '创建失败');
    } finally {
      setModalLoading(false);
    }
  };

  const handleSubmit = async (id: number) => {
    try {
      const result = await attendanceApi.submitFieldWork(id);
      if (result.code === 0) {
        Message.success('已提交审批');
        await revalidate();
      } else {
        notifyError(result, '提交失败');
      }
    } catch (e) {
      notifyError(e, '提交失败');
    }
  };

  const handleCancel = async (id: number) => {
    try {
      const result = await attendanceApi.cancelFieldWork(id);
      if (result.code === 0) {
        Message.success('已撤销');
        await revalidate();
      } else {
        notifyError(result, '撤销失败');
      }
    } catch (e) {
      notifyError(e, '撤销失败');
    }
  };

  const searchFields: SearchFieldConfig[] = [
    {
      key: 'type',
      label: '类型',
      type: 'select',
      placeholder: '请选择类型',
      options: TYPE_OPTIONS,
    },
    {
      key: 'status',
      label: '状态',
      type: 'select',
      placeholder: '请选择状态',
      options: [
        { label: '待提交', value: 'pending' },
        { label: '审批中', value: 'approving' },
        { label: '已通过', value: 'approved' },
        { label: '已拒绝', value: 'rejected' },
        { label: '已取消', value: 'cancelled' },
      ],
    },
    { key: 'startDate', label: '开始日期', type: 'date', placeholder: '请选择开始日期' },
    { key: 'endDate', label: '结束日期', type: 'date', placeholder: '请选择结束日期' },
  ];

  const formFields: FormFieldConfig[] = [
    {
      key: 'type',
      label: '类型',
      type: 'select',
      required: true,
      placeholder: '请选择外出或出差',
      options: TYPE_OPTIONS,
    },
    {
      key: 'startTime',
      label: '开始时间',
      type: 'input',
      required: true,
      placeholder: 'YYYY-MM-DD HH:mm',
      rules: [{ pattern: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, message: '格式应为 YYYY-MM-DD HH:mm' }],
    },
    {
      key: 'endTime',
      label: '结束时间',
      type: 'input',
      required: true,
      placeholder: 'YYYY-MM-DD HH:mm',
      rules: [{ pattern: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, message: '格式应为 YYYY-MM-DD HH:mm' }],
    },
    {
      key: 'reason',
      label: '事由',
      type: 'textarea',
      required: true,
      placeholder: '请输入外出/出差事由',
    },
  ];

  const columns: ProTableColumn[] = [
    {
      title: '类型',
      dataIndex: 'type',
      width: 90,
      render: (_: unknown, r: FieldWorkRecord) => r.typeLabel || TYPE_LABEL[r.type] || r.type,
    },
    {
      title: '开始时间',
      dataIndex: 'startTime',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: '结束时间',
      dataIndex: 'endTime',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    { title: '天数', dataIndex: 'days', width: 80, align: 'center' },
    { title: '事由', dataIndex: 'reason', width: 220, ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) => <StatusTag status={value} statusMap={STATUS_MAP} />,
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      width: 160,
      render: (_: unknown, record: FieldWorkRecord) => (
        <Space>
          {record.status === 'pending' && (
            <Button type="text" size="small" status="success" onClick={() => handleSubmit(record.id)}>
              提交审批
            </Button>
          )}
          {(record.status === 'pending' || record.status === 'approving') && (
            <ConfirmButton
              type="text"
              size="small"
              status="danger"
              title="撤销外勤申请"
              content="撤销后该申请将不再参与审批，确定撤销吗？"
              okText="确认撤销"
              onConfirm={() => handleCancel(record.id)}
            >
              撤销
            </ConfirmButton>
          )}
        </Space>
      ),
    },
  ];

  const toolbar: ProTableToolbarAction[] = [
    { key: 'add', label: '新建外勤申请', type: 'primary', onClick: openCreate },
  ];

  return (
    <PageContainer>
      <ProTable
        rowKey="id"
        columns={columns}
        data={data}
        loading={loading}
        error={error}
        onRetry={() => { void revalidate(); }}
        emptyElement={<Empty description="暂无外勤申请" />}
        searchFields={searchFields}
        searchInitialValues={searchParams}
        searchColumn={4}
        onSearch={handleSearch}
        onReset={handleReset}
        toolbar={toolbar}
        pagination={pagination}
        onPageChange={handlePageChange}
      />
      <ModalForm
        visible={modalVisible}
        title="新建外勤申请"
        fields={formFields}
        onOk={handleCreate}
        onCancel={() => setModalVisible(false)}
        confirmLoading={modalLoading}
        okText="创建"
      />
    </PageContainer>
  );
}

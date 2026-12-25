'use client';

import { useState } from 'react';
import { Button, Empty, Form, Input, Message, Modal, Radio, Select, Space, Tag } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import ProTable, { ProTableColumn, ProTableToolbarAction } from '@/components/ProTable';
import { ConfirmButton } from '@/components/ConfirmButton';
import { SearchFieldConfig } from '@/components/SearchForm';
import { notifyError } from '@/lib/request';
import { formatDateTime } from '@/lib/format';
import { useCachedData } from '@/hooks/use-cached-data';
import { useDepartments } from '@/hooks/use-departments';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { attendanceApi, RemoteWorkCreateDto, RemoteWorkListParams, RemoteWorkRecord } from '@/services/attendance';
import { employeeApi } from '@/services/employee';

const TYPE_OPTIONS = [
  { label: '居家办公', value: 'home' },
  { label: '异地办公', value: 'remote' },
];
const SCOPE_OPTIONS = [
  { label: '员工', value: 'employee' },
  { label: '部门', value: 'department' },
];
const TIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const EFFECTIVE_OPTIONS = [
  { label: '生效中', value: 'active' },
  { label: '未开始', value: 'upcoming' },
  { label: '已过期', value: 'expired' },
  { label: '已停用', value: 'cancelled' },
];
const EFFECTIVE_COLOR: Record<string, string> = {
  active: 'green',
  upcoming: 'arcoblue',
  expired: 'gray',
  cancelled: 'red',
};

/** 居家/异地办公授权：管理员/HR 按员工或部门设置生效时间段 */
export default function RemoteWorkPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchParams, setSearchParams] = useUrlFilters<Omit<RemoteWorkListParams, 'page' | 'pageSize'>>({});
  const { departments } = useDepartments();
  const [modalVisible, setModalVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formValues, setFormValues] = useState<{
    scopeType: 'employee' | 'department';
    employeeId?: number;
    departmentId?: number;
    type: 'home' | 'remote';
    startTime: string;
    endTime: string;
    city: string;
    address: string;
    note: string;
  }>({
    scopeType: 'employee',
    type: 'home',
    startTime: '',
    endTime: '',
    city: '',
    address: '',
    note: '',
  });

  const cacheKey = `attendance:remote-works:${JSON.stringify({ page, pageSize, search: searchParams })}`;
  const { data: res, loading, error, revalidate } = useCachedData<{
    code: number;
    message?: string;
    data?: { list: RemoteWorkRecord[]; total: number; page: number; pageSize: number };
  }>(
    cacheKey,
    async () => {
      const result = await attendanceApi.listRemoteWorks({ page, pageSize, ...searchParams });
      if (result.code !== 0) throw new Error(result.message || '居家/异地办公授权读取失败');
      return result;
    },
    { staleTime: 30_000 },
  );

  // 员工下拉：轻量选项接口不分页，避免 100 条上限截断在职员工
  const { data: employeesRes } = useCachedData<{
    code: number;
    message?: string;
    data?: Array<{ id: number; name: string; employeeNo: string; departmentId?: number }>;
  }>(
    'attendance:remote-works:employees',
    async () => {
      const result = await employeeApi.getOptions();
      if (result.code !== 0) throw new Error(result.message || '员工列表读取失败');
      return result;
    },
    { staleTime: 60_000 },
  );
  const employeeOptions = (employeesRes?.data ?? []).map((e) => ({
    label: `${e.name}（${e.employeeNo}）`,
    value: e.id,
  }));

  const data = res?.data?.list ?? [];
  const pagination = {
    current: res?.data?.page ?? page,
    pageSize: res?.data?.pageSize ?? pageSize,
    total: res?.data?.total ?? 0,
  };

  const openCreate = () => {
    setFormValues({
      scopeType: 'employee',
      employeeId: undefined,
      departmentId: undefined,
      type: 'home',
      startTime: '',
      endTime: '',
      city: '',
      address: '',
      note: '',
    });
    setModalVisible(true);
  };

  const handleCreate = async () => {
    const v = formValues;
    if (v.scopeType === 'employee' && !v.employeeId) {
      Message.warning('请选择员工');
      return;
    }
    if (v.scopeType === 'department' && !v.departmentId) {
      Message.warning('请选择部门');
      return;
    }
    if (!TIME_RE.test(v.startTime.trim()) || !TIME_RE.test(v.endTime.trim())) {
      Message.warning('时间格式应为 YYYY-MM-DD HH:mm');
      return;
    }
    if (v.endTime.trim() <= v.startTime.trim()) {
      Message.warning('结束时间必须晚于开始时间');
      return;
    }
    setSaving(true);
    try {
      const dto: RemoteWorkCreateDto = {
        scopeType: v.scopeType,
        employeeId: v.scopeType === 'employee' ? v.employeeId : undefined,
        departmentId: v.scopeType === 'department' ? v.departmentId : undefined,
        type: v.type,
        startTime: v.startTime.trim(),
        endTime: v.endTime.trim(),
        city: v.type === 'remote' ? v.city.trim() || undefined : undefined,
        address: v.type === 'remote' ? v.address.trim() || undefined : undefined,
        note: v.note.trim() || undefined,
      };
      const result = await attendanceApi.createRemoteWork(dto);
      if (result.code === 0) {
        Message.success('授权已保存');
        setModalVisible(false);
        await revalidate();
      } else {
        notifyError(result, '保存失败');
      }
    } catch (e) {
      notifyError(e, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (id: number) => {
    try {
      const result = await attendanceApi.removeRemoteWork(id);
      if (result.code === 0) {
        Message.success('授权已删除');
        await revalidate();
      } else {
        notifyError(result, '删除失败');
      }
    } catch (e) {
      notifyError(e, '删除失败');
    }
  };

  const handleCancel = async (id: number) => {
    try {
      const result = await attendanceApi.cancelRemoteWork(id);
      if (result.code === 0) {
        Message.success('授权已结束');
        await revalidate();
      } else {
        notifyError(result, '结束授权失败');
      }
    } catch (e) {
      notifyError(e, '结束授权失败');
    }
  };

  const searchFields: SearchFieldConfig[] = [
    { key: 'type', label: '办公类型', type: 'select', placeholder: '请选择类型', options: TYPE_OPTIONS },
    { key: 'scopeType', label: '授权范围', type: 'select', placeholder: '请选择范围', options: SCOPE_OPTIONS },
    { key: 'effectiveStatus', label: '生效状态', type: 'select', placeholder: '请选择状态', options: EFFECTIVE_OPTIONS },
  ];

  const columns: ProTableColumn[] = [
    {
      title: '办公类型',
      dataIndex: 'typeLabel',
      width: 100,
    },
    {
      title: '授权对象',
      dataIndex: 'scopeLabel',
      width: 180,
      render: (_: unknown, r: RemoteWorkRecord) =>
        r.scopeType === 'department' ? `部门：${r.departmentName || '-'}` : `员工：${r.employeeName || '-'}${r.employeeNo ? `（${r.employeeNo}）` : ''}`,
    },
    {
      title: '生效时间段',
      dataIndex: 'startTime',
      width: 300,
      render: (_: unknown, r: RemoteWorkRecord) => `${formatDateTime(r.startTime)} ~ ${formatDateTime(r.endTime)}`,
    },
    {
      title: '城市/地址',
      dataIndex: 'address',
      render: (_: unknown, r: RemoteWorkRecord) =>
        r.type === 'remote' ? [r.city, r.address].filter(Boolean).join(' ') || '未指定' : '不限',
    },
    { title: '备注', dataIndex: 'note', width: 160, ellipsis: true },
    {
      title: '状态',
      dataIndex: 'effectiveStatus',
      width: 100,
      render: (_: unknown, r: RemoteWorkRecord) => (
        <Tag color={EFFECTIVE_COLOR[r.effectiveStatus] ?? 'gray'}>{r.effectiveStatusLabel}</Tag>
      ),
    },
    {
      title: '操作',
      dataIndex: 'actions',
      fixed: 'right',
      width: 160,
      render: (_: unknown, record: RemoteWorkRecord) => (
        <Space>
          {(record.effectiveStatus === 'active' || record.effectiveStatus === 'upcoming') && (
            <ConfirmButton
              type="text"
              size="small"
              status="warning"
              title="结束授权"
              content="结束后该员工/部门将不再享受围栏外打卡授权，确定结束吗？"
              okText="确认结束"
              onConfirm={() => handleCancel(record.id)}
            >
              结束授权
            </ConfirmButton>
          )}
          <ConfirmButton
            type="text"
            size="small"
            status="danger"
            title="删除授权"
            content="删除后该授权记录将不可恢复，确定删除吗？"
            okText="确认删除"
            onConfirm={() => handleRemove(record.id)}
          >
            删除
          </ConfirmButton>
        </Space>
      ),
    },
  ];

  const toolbar: ProTableToolbarAction[] = [
    { key: 'add', label: '新增授权', type: 'primary', onClick: openCreate },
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
        emptyElement={<Empty description="暂无居家/异地办公授权" />}
        searchFields={searchFields}
        searchInitialValues={searchParams}
        onSearch={(values) => {
          setSearchParams(values);
          setPage(1);
        }}
        onReset={() => {
          setSearchParams({});
          setPage(1);
        }}
        toolbar={toolbar}
        pagination={pagination}
        onPageChange={(nextPage, nextPageSize) => {
          setPage(nextPage);
          setPageSize(nextPageSize);
        }}
      />

      <Modal
        title="新增居家/异地办公授权"
        visible={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={handleCreate}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        maskClosable={false}
        style={{ width: 520 }}
      >
        <Form layout="vertical">
          <Form.Item label="授权范围" required>
            <Radio.Group
              value={formValues.scopeType}
              onChange={(v) => setFormValues((p) => ({ ...p, scopeType: v }))}
              options={SCOPE_OPTIONS}
            />
          </Form.Item>
          {formValues.scopeType === 'employee' ? (
            <Form.Item label="员工" required>
              <Select
                showSearch
                allowClear
                placeholder="搜索并选择员工"
                value={formValues.employeeId}
                options={employeeOptions}
                onChange={(v) => setFormValues((p) => ({ ...p, employeeId: v }))}
                filterOption={(input, option) => String((option as { label?: string } | undefined)?.label ?? '').includes(input)}
              />
            </Form.Item>
          ) : (
            <Form.Item label="部门" required>
              <Select
                showSearch
                allowClear
                placeholder="选择部门"
                value={formValues.departmentId}
                options={departments.map((d) => ({ label: d.name, value: d.id }))}
                onChange={(v) => setFormValues((p) => ({ ...p, departmentId: v }))}
              />
            </Form.Item>
          )}
          <Form.Item label="办公类型" required>
            <Radio.Group
              value={formValues.type}
              onChange={(v) => setFormValues((p) => ({ ...p, type: v }))}
              options={TYPE_OPTIONS}
            />
          </Form.Item>
          <Form.Item label="开始时间" required>
            <Input
              placeholder="YYYY-MM-DD HH:mm"
              value={formValues.startTime}
              onChange={(v) => setFormValues((p) => ({ ...p, startTime: v }))}
            />
          </Form.Item>
          <Form.Item label="结束时间" required>
            <Input
              placeholder="YYYY-MM-DD HH:mm"
              value={formValues.endTime}
              onChange={(v) => setFormValues((p) => ({ ...p, endTime: v }))}
            />
          </Form.Item>
          {formValues.type === 'remote' && (
            <>
              <Form.Item label="指定城市（可选）">
                <Input
                  placeholder="如：上海市"
                  value={formValues.city}
                  onChange={(v) => setFormValues((p) => ({ ...p, city: v }))}
                />
              </Form.Item>
              <Form.Item label="指定地址（可选）">
                <Input
                  placeholder="如：浦东新区张江路 1 号"
                  value={formValues.address}
                  onChange={(v) => setFormValues((p) => ({ ...p, address: v }))}
                />
              </Form.Item>
            </>
          )}
          <Form.Item label="备注">
            <Input.TextArea
              rows={2}
              value={formValues.note}
              onChange={(v) => setFormValues((p) => ({ ...p, note: v }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}

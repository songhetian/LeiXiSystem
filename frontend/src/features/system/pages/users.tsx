'use client';

import { useState } from 'react';
import { Message, Modal, Space, Button, Tag, Form, Input, Radio, Checkbox, Select, Typography, Popconfirm } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import { PermissionGate } from '@/components/PermissionGate';
import { notifyError } from '@/lib/request';
import ProTable, { ProTableColumn, ProTableToolbarAction } from '@/components/ProTable';
import { SearchFieldConfig } from '@/components/SearchForm';
import { systemApi, SysUser, SysRole } from '@/services/system';
import { usePermission } from '@/hooks/use-permission';
import { useDepartments, usePositions } from '@/hooks/use-departments';
import { useCachedData } from '@/hooks/use-cached-data';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { formatDateTime } from '@/lib/format';

// 启用/停用状态统一走公共 StatusTag
const ENABLED_STATUS_MAP: Record<string, { label: string; color: string }> = {
  enabled: { label: '启用', color: 'success' },
  disabled: { label: '停用', color: 'default' },
};

interface UserListEnvelope {
  code: number;
  message?: string;
  data?: { list: SysUser[]; page: number; pageSize: number; total: number };
}

export default function SystemUsersPage() {
  const { can } = usePermission();
  const [pagination, setPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [searchParams, setSearchParams] = useUrlFilters<Record<string, any>>({});
  const { departments } = useDepartments();
  const { positions } = usePositions();

  // SWR 缓存：搜索/翻页参数编入 cacheKey，同参数复用缓存
  const cacheKey = `system:users:${pagination.current}:${pagination.pageSize}:${JSON.stringify(searchParams)}`;
  const { data: res, loading, error, revalidate } = useCachedData<UserListEnvelope>(
    cacheKey,
    async () => {
      const envelope = await systemApi.listUsers({
        page: pagination.current,
        pageSize: pagination.pageSize,
        ...searchParams,
      });
      // 业务码非 0 视为失败，避免被渲染成「暂无用户」
      if (envelope.code !== 0) throw new Error(envelope.message || '用户列表读取失败');
      return envelope;
    },
    { staleTime: 30_000 },
  );
  const data = res?.code === 0 && res.data ? res.data.list : [];
  const pageResult = res?.code === 0 && res.data
    ? { current: res.data.page, pageSize: res.data.pageSize, total: res.data.total }
    : pagination;

  // 角色参考数据：共享缓存，跨组件去重
  const { data: rolesRes } = useCachedData<{ code: number; data?: SysRole[] }>(
    'system:roles',
    () => systemApi.listRoles(),
    { staleTime: 60_000 },
  );
  const roles = rolesRes?.code === 0 && rolesRes.data ? rolesRes.data : [];

  // 新建/编辑 Modal
  const [editVisible, setEditVisible] = useState(false);
  const [editing, setEditing] = useState<SysUser | null>(null);
  const [formValues, setFormValues] = useState({ username: '', name: '', password: '', status: 'active' as string, roleIds: [] as number[], departmentId: undefined as number | undefined, positionId: undefined as number | undefined });
  const [formErrors, setFormErrors] = useState<{ username?: string; name?: string; password?: string; departmentId?: string }>({});
  const [saving, setSaving] = useState(false);

  // 分配角色 Modal
  const [roleVisible, setRoleVisible] = useState(false);
  const [roleTarget, setRoleTarget] = useState<SysUser | null>(null);
  const [roleIds, setRoleIds] = useState<number[]>([]);

  const handleSearch = (values: Record<string, any>) => {
    setSearchParams(values);
    setPagination((p) => ({ ...p, current: 1 }));
  };

  const handleReset = () => {
    setSearchParams({});
    setPagination((p) => ({ ...p, current: 1 }));
  };

  const handlePageChange = (page: number, pageSize: number) => {
    setPagination({ ...pageResult, current: page, pageSize });
  };

  const openCreate = () => {
    setEditing(null);
    setFormValues({ username: '', name: '', password: '', status: 'active', roleIds: [], departmentId: undefined, positionId: undefined });
    setFormErrors({});
    setEditVisible(true);
  };

  const openEdit = (record: SysUser) => {
    setEditing(record);
    setFormValues({ username: record.username, name: record.name, password: '', status: record.status, roleIds: record.roles.map((r) => r.id), departmentId: undefined, positionId: undefined });
    setFormErrors({});
    setEditVisible(true);
  };

  const validateForm = () => {
    const next: { username?: string; name?: string; password?: string; departmentId?: string } = {};
    if (!editing && !formValues.username.trim()) next.username = '请输入用户名';
    if (!formValues.name.trim()) next.name = '请输入姓名';
    if (!editing && !formValues.password) next.password = '请输入初始密码';
    if (!editing && !formValues.departmentId) next.departmentId = '请选择所属部门';
    setFormErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSave = async () => {
    if (saving) return;
    if (!validateForm()) return;
    setSaving(true);
    try {
      const res = editing
        ? await systemApi.updateUser(editing.id, {
            name: formValues.name,
            status: formValues.status,
            password: formValues.password || undefined,
          })
        : await systemApi.createUser({
            username: formValues.username,
            password: formValues.password,
            name: formValues.name,
            roleIds: formValues.roleIds,
            departmentId: formValues.departmentId!,
            positionId: formValues.positionId,
            status: formValues.status,
          });
      if (res.code === 0) {
        Message.success(editing ? '保存成功' : '创建成功');
        setEditVisible(false);
        revalidate();
      } else {
        notifyError(res, '保存失败');
      }
    } catch (e) {
      notifyError(e, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const openAssignRoles = (record: SysUser) => {
    setRoleTarget(record);
    setRoleIds(record.roles.map((r) => r.id));
    setRoleVisible(true);
  };

  const handleAssignRoles = async () => {
    if (!roleTarget) return;
    try {
      const res = await systemApi.assignUserRoles(roleTarget.id, roleIds);
      if (res.code === 0) {
        Message.success('角色已更新');
        setRoleVisible(false);
        revalidate();
      } else {
        notifyError(res, '分配失败');
      }
    } catch (e) {
      notifyError(e, '分配失败');
    }
  };

  const handleDelete = async (record: SysUser) => {
    try {
      const res = await systemApi.deleteUser(record.id);
      if (res.code === 0) {
        Message.success('用户已删除');
        revalidate();
      } else {
        notifyError(res, '删除失败');
      }
    } catch (e) {
      notifyError(e, '删除失败');
    }
  };

  const searchFields: SearchFieldConfig[] = [
    { key: 'keyword', label: '关键词', type: 'input', placeholder: '用户名/姓名' },
  ];

  const columns: ProTableColumn[] = [
    { title: '用户名', dataIndex: 'username', width: 120 },
    { title: '姓名', dataIndex: 'name', width: 120 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value: string) => <StatusTag status={value === 'active' ? 'enabled' : 'disabled'} statusMap={ENABLED_STATUS_MAP} />,
    },
    {
      title: '角色',
      dataIndex: 'roles',
      render: (value: { name: string }[]) =>
        (value || []).length
          ? (value as { name: string }[]).map((r) => <Tag key={r.name} color="arcoblue" style={{ marginRight: 4 }}>{r.name}</Tag>)
          : <span style={{ color: 'var(--lx-text-3)' }}>未分配</span>,
    },
    { title: '创建时间', dataIndex: 'createdAt', width: 180, render: (v: unknown) => formatDateTime(v) },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      // 操作列收窄：编辑 / 分配角色 / 删除三个小号文字按钮 220 足够，给列表主体让出宽度
      width: 220,
      render: (_: any, record: SysUser) => (
        // 按钮级权限：无 system:user:manage 时整组写操作不渲染（编辑含重置密码，分配角色走独立弹窗）
        <PermissionGate code="system:user:manage">
          <Space>
            <Button size="small" type="text" onClick={() => openEdit(record)}>编辑</Button>
            <Button size="small" type="text" onClick={() => openAssignRoles(record)}>分配角色</Button>
            <Popconfirm
              title="确定删除该用户吗？"
              content={`删除后「${record.name}」将无法登录系统。`}
              okText="删除"
              cancelText="取消"
              onOk={() => handleDelete(record)}
            >
              <Button size="small" type="text" status="danger">删除</Button>
            </Popconfirm>
          </Space>
        </PermissionGate>
      ),
    },
  ];

  // 工具栏为配置数组，无权限时返回空数组让「新建用户」整体不渲染
  const toolbar: ProTableToolbarAction[] = can('system:user:manage')
    ? [{ key: 'add', label: '新建用户', type: 'primary', onClick: openCreate }]
    : [];

  return (
    <PageContainer >
      <ProTable
        columns={columns}
        data={data}
        rowKey="id"
        loading={loading}
        error={error}
        onRetry={revalidate}
        searchFields={searchFields}
        searchInitialValues={searchParams}
        onSearch={handleSearch}
        onReset={handleReset}
        toolbar={toolbar}
        pagination={pageResult}
        onPageChange={handlePageChange}
      />

      {/* 新建/编辑（含重置密码与角色分配） */}
      <Modal
        title={editing ? '编辑用户' : '新建用户'}
        visible={editVisible}
        onCancel={() => setEditVisible(false)}
        onOk={handleSave}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        maskClosable={false}
        style={{ width: 480 }}
      >
        <Form layout="vertical">
          <Form.Item label="用户名" required validateStatus={formErrors.username ? 'error' : undefined} help={formErrors.username}>
            <Input
              value={formValues.username}
              disabled={!!editing}
              placeholder="登录账号"
              onChange={(v) => setFormValues((p) => ({ ...p, username: v }))}
            />
          </Form.Item>
          <Form.Item label="姓名" required validateStatus={formErrors.name ? 'error' : undefined} help={formErrors.name}>
            <Input
              value={formValues.name}
              placeholder="真实姓名"
              onChange={(v) => setFormValues((p) => ({ ...p, name: v }))}
            />
          </Form.Item>
          <Form.Item
            label={editing ? '重置密码（留空不修改）' : '初始密码'}
            required={!editing}
            validateStatus={formErrors.password ? 'error' : undefined}
            help={formErrors.password}
          >
            <Input.Password
              value={formValues.password}
              placeholder={editing ? '留空保持原密码' : '请输入初始密码'}
              onChange={(v) => setFormValues((p) => ({ ...p, password: v }))}
            />
          </Form.Item>
          <Form.Item label="状态">
            <Radio.Group
              value={formValues.status}
              onChange={(v) => setFormValues((p) => ({ ...p, status: v }))}
              options={[
                { label: '启用', value: 'active' },
                { label: '停用', value: 'disabled' },
              ]}
            />
          </Form.Item>
          {!editing && (
            <>
              <Form.Item
                label="所属部门"
                required
                validateStatus={formErrors.departmentId ? 'error' : undefined}
                help={formErrors.departmentId}
              >
                <Select
                  value={formValues.departmentId}
                  placeholder="选择员工所属部门"
                  onChange={(v) => setFormValues((p) => ({ ...p, departmentId: v }))}
                  options={departments.map((d) => ({ label: d.name, value: d.id }))}
                  allowClear
                />
              </Form.Item>
              <Form.Item label="岗位">
                <Select
                  value={formValues.positionId}
                  placeholder="选择岗位（可选）"
                  onChange={(v) => setFormValues((p) => ({ ...p, positionId: v }))}
                  options={positions.map((x) => ({ label: x.name, value: x.id }))}
                  allowClear
                />
              </Form.Item>
            </>
          )}
          <Form.Item label="分配角色">
            <Checkbox.Group
              value={formValues.roleIds}
              onChange={(val) => setFormValues((p) => ({ ...p, roleIds: (val as number[]) || [] }))}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              {roles.map((r) => (
                <Checkbox key={r.id} value={r.id}>
                  {r.name}（{r.code}）
                </Checkbox>
              ))}
            </Checkbox.Group>
          </Form.Item>
        </Form>
      </Modal>

      {/* 分配角色 */}
      <Modal
        title={`分配角色：${roleTarget?.name || ''}`}
        visible={roleVisible}
        onCancel={() => setRoleVisible(false)}
        onOk={handleAssignRoles}
        okText="保存"
        cancelText="取消"
        style={{ width: 480 }}
      >
        <Space style={{ marginBottom: 16 }}>
          <Checkbox
            indeterminate={roleIds.length > 0 && roleIds.length < roles.length}
            checked={roles.length > 0 && roleIds.length === roles.length}
            onChange={(checked) => setRoleIds(checked ? roles.map((r) => r.id) : [])}
          >
            全选
          </Checkbox>
          <Typography.Text type="secondary">已选 {roleIds.length} / {roles.length} 个角色</Typography.Text>
        </Space>
        <Checkbox.Group
          value={roleIds}
          onChange={(val) => setRoleIds((val as number[]) || [])}
          style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          {roles.map((r) => (
            <Checkbox key={r.id} value={r.id}>
              {r.name}
              <span style={{ color: 'var(--lx-text-3)', marginLeft: 8 }}>{r.code}</span>
            </Checkbox>
          ))}
        </Checkbox.Group>
      </Modal>
    </PageContainer>
  );
}
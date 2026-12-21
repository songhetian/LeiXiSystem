'use client';

import { useState, useMemo, useRef, useEffect } from 'react';
import {
  Message,
  Modal,
  Space,
  Button,
  Form,
  Input,
  Select,
  Empty,
  Switch,
  Checkbox,
} from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import ProTable, { ProTableColumn } from '@/components/ProTable';
import StatusTag from '@/components/StatusTag';
import { PermissionGate } from '@/components/PermissionGate';
import { systemApi, SysDepartment } from '@/services/system';
import { employeeApi, Employee } from '@/services/employee';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';
import { notifyError } from '@/lib/request';
import { formatDate } from '@/lib/format';

const { TextArea } = Input;

/**
 * 部门管理。
 * 岗位管理由「组织与岗位」页的独立 Tab 承载（organization.tsx），
 * 这里不再自带 Tabs——否则会变成 Tab 套 Tab，且「岗位管理」出现两次。
 */
export default function SystemDepartmentsPage() {
  return (
    <PageContainer>
      <DepartmentManager />
    </PageContainer>
  );
}

// ====== 部门管理（描述 / 启停 / 回收站 / 恢复）======
function DepartmentManager() {
  const { can } = usePermission();
  const [showDeleted, setShowDeleted] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [createVisible, setCreateVisible] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [isEdit, setIsEdit] = useState(false);
  const [editItem, setEditItem] = useState<SysDepartment | null>(null);
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  // 部门负责人候选（Employee.id）：首屏取 20 条在职员工，输入关键字远程搜索，
  // 不再一次性翻页拉全量员工。
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const employeesLoadedRef = useRef(false);
  const employeeSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const searchEmployees = async (keyword?: string) => {
    setEmployeesLoading(true);
    try {
      const res = await employeeApi.getList({
        page: 1,
        pageSize: 20,
        status: 'active',
        keyword: keyword?.trim() || undefined,
      });
      setEmployees((res.data?.list ?? []) as Employee[]);
    } catch (e) {
      // 无 employee:view 权限时不阻塞部门编辑，只是选不了负责人
      notifyError(e, '加载员工列表失败，暂时无法设置部门负责人');
    } finally {
      setEmployeesLoading(false);
    }
  };

  const ensureEmployees = () => {
    if (employeesLoadedRef.current) return;
    employeesLoadedRef.current = true;
    void searchEmployees();
  };

  const handleEmployeeSearch = (keyword: string) => {
    if (employeeSearchTimerRef.current) clearTimeout(employeeSearchTimerRef.current);
    employeeSearchTimerRef.current = setTimeout(() => {
      void searchEmployees(keyword);
    }, 300);
  };

  useEffect(() => {
    return () => {
      if (employeeSearchTimerRef.current) clearTimeout(employeeSearchTimerRef.current);
    };
  }, []);

  // SWR 共享缓存：以 showDeleted 编入 cacheKey，切换显示回收站时自动复用历史缓存/重新请求
  const cacheKey = `system:departments:${showDeleted}`;
  const fetcher = useMemo(
    () => () =>
      systemApi.listDepartments(showDeleted).then((res) => {
        if (res.code === 0 && res.data) return res.data;
        throw new Error(res.message || '获取部门列表失败');
      }),
    [showDeleted],
  );
  const { data: list, loading, error, revalidate } = useCachedData<SysDepartment[]>(cacheKey, fetcher, {
    staleTime: 30_000,
  });

  const activeList = (list || []).filter((d) => !d.deletedAt);
  const recycleList = (list || []).filter((d) => d.deletedAt);
  const sourceList = showDeleted ? recycleList : activeList;
  const pagedList = sourceList.slice((page - 1) * pageSize, page * pageSize);

  const handleShowDeletedChange = (checked: boolean) => {
    setShowDeleted(checked);
    setPage(1);
  };

  const openCreate = () => {
    setIsEdit(false);
    setEditItem(null);
    form.resetFields();
    void ensureEmployees();
    setCreateVisible(true);
  };

  const openEdit = (item: SysDepartment) => {
    setIsEdit(true);
    setEditItem(item);
    void ensureEmployees();
    form.setFieldsValue({
      name: item.name,
      parentId: item.parentId,
      managerId: item.managerId ?? undefined,
      description: item.description || '',
    });
    setEditVisible(true);
  };

  const handleSubmit = async () => {
    const values = await form.validate();
    setSubmitting(true);
    try {
      if (isEdit && editItem) {
        const res = await systemApi.updateDepartment(editItem.id, {
          name: values.name,
          parentId: values.parentId ?? null,
          managerId: values.managerId ?? null,
          description: values.description || '',
        });
        if (res.code === 0) {
          Message.success('更新成功');
          setEditVisible(false);
          revalidate();
        } else {
          notifyError(res, '更新失败');
        }
      } else {
        const res = await systemApi.createDepartment({
          name: values.name,
          parentId: values.parentId,
          managerId: values.managerId ?? undefined,
          description: values.description || '',
        });
        if (res.code === 0) {
          Message.success('创建成功');
          setCreateVisible(false);
          revalidate();
        } else {
          notifyError(res, '创建失败');
        }
      }
    } catch (e) {
      notifyError(e, '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  // 启停部门（同步所属员工状态由后端/历史沿用，此处仅更新部门状态）
  const handleStatusToggle = (dept: SysDepartment, next: boolean) => {
    const action = next ? '启用' : '停用';
    Modal.confirm({
      title: `${action}部门`,
      content: `确定要${action}部门「${dept.name}」吗？`,
      okText: '确定',
      cancelText: '取消',
      onOk: async () => {
        try {
          const res = await systemApi.updateDepartment(dept.id, { status: next ? 'active' : 'inactive' });
          if (res.code === 0) {
            Message.success(`部门已${action}`);
            revalidate();
          } else {
            notifyError(res, '操作失败');
          }
        } catch (e) {
          notifyError(e, '操作失败');
        }
      },
    });
  };

  const handleDelete = (dept: SysDepartment) => {
    Modal.confirm({
      title: '移入回收站',
      content: `确定将部门「${dept.name}」移入回收站吗？删除后可随时恢复。`,
      okText: '确定',
      cancelText: '取消',
      onOk: async () => {
        try {
          const res = await systemApi.deleteDepartment(dept.id);
          if (res.code === 0) {
            Message.success('已移至回收站');
            revalidate();
          } else {
            notifyError(res, '删除失败');
          }
        } catch (e) {
          notifyError(e, '删除失败');
        }
      },
    });
  };

  const handleRestore = (dept: SysDepartment) => {
    Modal.confirm({
      title: '恢复部门',
      content: `确定要恢复部门「${dept.name}」吗？恢复后部门将重新投入使用。`,
      okText: '确定',
      cancelText: '取消',
      onOk: async () => {
        try {
          const res = await systemApi.restoreDepartment(dept.id);
          if (res.code === 0) {
            Message.success('部门已恢复');
            revalidate();
          } else {
            notifyError(res, '恢复失败');
          }
        } catch (e) {
          notifyError(e, '恢复失败');
        }
      },
    });
  };

  const parentOptions = (activeList)
    .filter((d) => !editItem || d.id !== editItem.id)
    .map((d) => ({ label: d.name, value: d.id }));

  // 候选人只取在职员工；若当前负责人已离职（不在候选里），把历史负责人补进选项，
  // 否则 Arco Select 会把裸 ID 显示成"3"这种数字。
  const managerOptions = useMemo(() => {
    const opts = employees.map((e) => ({ label: `${e.name}（${e.employeeNo}）`, value: e.id }));
    const current = editItem?.manager;
    if (current && !opts.some((o) => o.value === current.id)) {
      opts.unshift({ label: `${current.name}（${current.employeeNo}）`, value: current.id });
    }
    return opts;
  }, [employees, editItem]);

  const columns: ProTableColumn[] = [
    {
      title: '部门名称',
      dataIndex: 'name',
      width: 220,
      ellipsis: true,
      // 部门名称可能很长（如「客服部-红旗 双立人 珐宝-…」），单行省略并保留完整 title，
      // 避免文字溢出当前列与「负责人」列重叠
      render: (v: string) => (
        <span
          title={v}
          style={{
            display: 'block',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {v}
        </span>
      ),
    },
    {
      title: '负责人',
      dataIndex: 'manager',
      width: 110,
      // 负责人是审批链「部门主管」节点的解析依据：列表里要能一眼看出有没有设、是谁
      render: (_: unknown, row: SysDepartment) => {
        if (!row.manager) {
          return <span style={{ color: 'var(--lx-text-3)' }}>未设置</span>;
        }
        return <span title={`工号 ${row.manager.employeeNo}`}>{row.manager.name}</span>;
      },
    },
    {
      title: '职责描述',
      dataIndex: 'description',
      // 不给 width 又不给 ellipsis 时，该列在 table-layout:fixed 下只能吃剩余宽度：
      // 1366@125%（内容区约 797px）时会被压到 65px 左右，长描述直接压到「在册人数」上。
      ellipsis: true,
      render: (v: string | null) => <span title={v || '-'}>{v || '-'}</span>,
    },
    {
      title: '在册人数',
      dataIndex: 'employeeCount',
      width: 90,
      render: (v: number) => (v == null ? 0 : v),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (_: any, row: SysDepartment) => {
        if (row.deletedAt) {
          return <StatusTag status="destroyed" statusMap={{ destroyed: { label: '已销毁', color: 'danger' } }} />;
        }
        // 按钮级权限：启停是写操作，无 department:manage 时不渲染开关
        return (
          <PermissionGate code="department:manage">
            <Switch
              size="small"
              checked={row.status === 'active'}
              checkedText="启用"
              uncheckedText="停用"
              onChange={(checked) => handleStatusToggle(row, Boolean(checked))}
            />
          </PermissionGate>
        );
      },
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 110,
      render: (v: string) => formatDate(v),
    },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      width: 120,
      render: (_: any, row: SysDepartment) => {
        if (row.deletedAt) {
          // 按钮级权限：恢复是写操作，无 department:manage 时不渲染
          return (
            <PermissionGate code="department:manage">
              <Button size="mini" type="text" status="success" onClick={() => handleRestore(row)}>
                恢复
              </Button>
            </PermissionGate>
          );
        }
        // 按钮级权限：无 department:manage 时编辑/删除整组不渲染
        return (
          <PermissionGate code="department:manage">
            <Space>
              <Button size="mini" type="text" onClick={() => openEdit(row)}>
                编辑
              </Button>
              <Button size="mini" type="text" status="danger" onClick={() => handleDelete(row)}>
                删除
              </Button>
            </Space>
          </PermissionGate>
        );
      },
    },
  ];

  return (
    <div className="department-list">
      <div className="pro-toolbar pro-toolbar-wrap pro-toolbar-rounded mb-3">
        <div className="flex items-center gap-6 text-sm text-text-1">
          <span>
            活跃部门：<span className="text-text-1 font-medium">{activeList.length}</span>
          </span>
          <Checkbox checked={showDeleted} onChange={handleShowDeletedChange}>
            显示回收站（已删除）
          </Checkbox>
        </div>
      </div>

      {/* 列表统一 ProTable：loading/error 内聚；「新增部门」挪入表格工具栏；回收站空态走 emptyElement */}
      <ProTable
        columns={columns}
        data={pagedList}
        rowKey="id"
        loading={loading}
        error={error}
        onRetry={revalidate}
        pagination={{ current: page, pageSize, total: sourceList.length }}
        onPageChange={(nextPage, nextPageSize) => {
          setPage(nextPage);
          setPageSize(nextPageSize);
        }}
        toolbar={
          can('department:manage')
            ? [{ key: 'create-department', label: '新增部门', onClick: openCreate }]
            : []
        }
        emptyElement={showDeleted ? <Empty description="回收站暂无已删除部门" /> : undefined}
      />

      <Modal
        title={isEdit ? '编辑部门' : '新增部门'}
        visible={isEdit ? editVisible : createVisible}
        onOk={handleSubmit}
        onCancel={() => {
          isEdit ? setEditVisible(false) : setCreateVisible(false);
        }}
        confirmLoading={submitting}
        okText="确定"
        cancelText="取消"
      >
        <Form form={form} layout="vertical">
          <Form.Item label="部门名称" field="name" rules={[{ required: true, message: '请输入部门名称' }]}>
            <Input placeholder="请输入部门名称" />
          </Form.Item>
          <Form.Item label="上级部门" field="parentId">
            <Select placeholder="不选则为顶级部门" allowClear options={parentOptions} />
          </Form.Item>
          <Form.Item
            label="部门负责人"
            field="managerId"
            extra="审批流程中的「部门主管」节点按此人生效；未设置时该节点无人可审。"
          >
            <Select
              placeholder={employeesLoading ? '正在加载员工…' : '请选择部门负责人'}
              allowClear
              showSearch
              filterOption={false}
              onSearch={handleEmployeeSearch}
              loading={employeesLoading}
              options={managerOptions}
            />
          </Form.Item>
          <Form.Item label="职责描述" field="description">
            <TextArea placeholder="请输入部门主要职责描述" rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

// ====== 工具函数 ======
export function buildTree(list: SysDepartment[]): any[] {
  const map = new Map<number, any>();
  list.forEach((item) => {
    map.set(item.id, { key: item.id, title: item.name, children: [] });
  });
  const roots: any[] = [];
  list.forEach((item) => {
    const node = map.get(item.id)!;
    if (item.parentId && map.has(item.parentId)) {
      map.get(item.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  });
  return roots;
}
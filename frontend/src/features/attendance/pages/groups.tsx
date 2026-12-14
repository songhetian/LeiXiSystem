'use client';

import { useCallback, useMemo, useState } from 'react';
import {
  Button,
  Card,
  DatePicker,
  Empty,
  Form,
  Input,
  InputNumber,
  Message,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from '@arco-design/web-react';
import { IconDelete, IconEdit, IconPlus, IconRefresh } from '@arco-design/web-react/icon';
import type { ColumnProps } from '@arco-design/web-react/es/Table';
import PageContainer from '@/components/PageContainer';
import { useCachedData } from '@/hooks/use-cached-data';
import { useDepartments } from '@/hooks/use-departments';
import { attendanceApi, type AttendanceGroup, type Shift } from '@/services/attendance';

/**
 * 考勤组管理（ADR-0030）。
 *
 * 为什么需要这一页：公司真实钉钉报表里「客服部」下面同时存在 6 个考勤组
 * （林内销售部 / 雀巢 / POP / 林内自营 / 剑灵科技 / 童年时光），
 * 部门树只能表达一条主维度，而排班、加班、统计都按考勤组走。
 * 因此考勤组独立成页：建组 → 设默认班次 → 挂成员 → 按组一键排班。
 */
export default function AttendanceGroupsPage() {
  const [keyword, setKeyword] = useState('');
  const [editing, setEditing] = useState<AttendanceGroup | null>(null);
  const [form] = Form.useForm();
  const [modalVisible, setModalVisible] = useState(false);
  const [scheduleVisible, setScheduleVisible] = useState(false);
  const [scheduleForm] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const { departments } = useDepartments();

  const fetcher = useCallback(
    () =>
      attendanceApi
        .getAttendanceGroups({ keyword: keyword || undefined })
        .then((res) => (res.code === 0 && res.data ? res.data.list : []))
        .catch(() => [] as AttendanceGroup[]),
    [keyword],
  );
  const { data: groups, loading, revalidate } = useCachedData<AttendanceGroup[]>(
    `attendance:groups:${keyword}`,
    fetcher,
  );

  const shiftFetcher = useCallback(
    () => attendanceApi.getShiftList().then((res) => (res.code === 0 && res.data ? res.data.list : [])),
    [],
  );
  const { data: shifts } = useCachedData<Shift[]>('attendance:shifts:options', shiftFetcher);

  const rows = useMemo(() => groups ?? [], [groups]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    setModalVisible(true);
  };

  const openEdit = (record: AttendanceGroup) => {
    setEditing(record);
    form.setFieldsValue({
      code: record.code,
      name: record.name,
      departmentId: record.departmentId ?? undefined,
      shiftId: record.shiftId ?? undefined,
      rotationShiftIds: record.rotationShiftIds ?? [],
      rotationCycleDays: record.rotationCycleDays ?? 1,
      description: record.description ?? '',
      status: record.status,
    });
    setModalVisible(true);
  };

  const submit = async () => {
    const values = await form.validate();
    setSubmitting(true);
    try {
      const res = editing
        ? await attendanceApi.updateAttendanceGroup(editing.id, values)
        : await attendanceApi.createAttendanceGroup(values);
      if (res.code === 0) {
        Message.success(editing ? '考勤组已更新' : '考勤组已创建');
        setModalVisible(false);
        await revalidate();
      }
    } catch (e) {
      // 后端已带中文提示（编码重复等），直接展示比泛化文案更有用
      Message.error((e as { message?: string })?.message || '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (record: AttendanceGroup) => {
    try {
      const res = await attendanceApi.removeAttendanceGroup(record.id);
      if (res.code === 0) {
        Message.success('考勤组已删除，成员已解绑');
        await revalidate();
      }
    } catch (e) {
      Message.error((e as { message?: string })?.message || '删除失败');
    }
  };

  const submitSchedule = async () => {
    const values = await scheduleForm.validate();
    setSubmitting(true);
    try {
      const [start, end] = values.range as [string, string];
      const res = await attendanceApi.batchScheduleByGroup({
        groupId: values.groupId,
        shiftId: values.shiftId,
        startDate: start,
        endDate: end,
        weekdays: values.weekdays,
      });
      if (res.code === 0) {
        Message.success(
          `已为 ${res.data?.employees ?? 0} 人排班 ${res.data?.count ?? 0} 条（区间内按所选星期）`,
        );
        setScheduleVisible(false);
      }
    } catch (e) {
      Message.error((e as { message?: string })?.message || '排班失败');
    } finally {
      setSubmitting(false);
    }
  };

  const columns: ColumnProps<AttendanceGroup>[] = [
    { title: '编码', dataIndex: 'code', width: 140 },
    { title: '名称', dataIndex: 'name', width: 180 },
    {
      title: '所属部门',
      width: 140,
      render: (_: unknown, record) => record.department?.name ?? '—',
    },
    {
      title: '默认班次',
      width: 200,
      render: (_: unknown, record) =>
        record.shift ? `${record.shift.name}（${record.shift.startTime}-${record.shift.endTime}）` : '未设置',
    },
    { title: '成员数', dataIndex: 'employeeCount', width: 100 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) =>
        value === 'active' ? <Tag color="green">启用</Tag> : <Tag color="gray">停用</Tag>,
    },
    {
      title: '操作',
      fixed: 'right',
      width: 200,
      render: (_: unknown, record) => (
        <Space>
          <Button size="mini" icon={<IconEdit />} onClick={() => openEdit(record)}>
            编辑
          </Button>
          <Popconfirm
            title="删除后成员自动解绑，历史排班与考勤数据不受影响。确认删除？"
            onOk={() => remove(record)}
          >
            <Button size="mini" status="danger" icon={<IconDelete />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <PageContainer
      title="考勤组"
      subTitle="一组共享默认班次的人：可整组批量排班，月报也能按组统计"
      extra={
        <Space>
          <Button icon={<IconRefresh />} onClick={() => revalidate()}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<IconPlus />}
            onClick={() => {
              scheduleForm.resetFields();
              setScheduleVisible(true);
            }}
          >
            按组排班
          </Button>
          <Button type="primary" icon={<IconPlus />} onClick={openCreate}>
            新建考勤组
          </Button>
        </Space>
      }
    >

      <Card>
        <Space style={{ marginBottom: 16 }}>
          <Input.Search
            allowClear
            placeholder="搜索编码或名称"
            style={{ width: 260 }}
            onSearch={(value) => setKeyword(value)}
          />
        </Space>

        <Table
          rowKey="id"
          loading={loading}
          columns={columns}
          data={rows}
          pagination={{ pageSize: 20, showTotal: true }}
          noDataElement={<Empty description="还没有考勤组，点击右上角新建" />}
        />
      </Card>

      <Modal
        title={editing ? '编辑考勤组' : '新建考勤组'}
        visible={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={submit}
        confirmLoading={submitting}
        unmountOnExit
      >
        <Form form={form} layout="vertical">
          <Form.Item label="编码" field="code" rules={[{ required: true, message: '请输入编码' }]}>
            <Input placeholder="如 linnei-sales" disabled={!!editing} />
          </Form.Item>
          <Form.Item label="名称" field="name" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="如 林内销售部" />
          </Form.Item>
          <Form.Item label="所属部门" field="departmentId">
            <Select allowClear placeholder="可不选">
              {departments.map((dept) => (
                <Select.Option key={dept.id} value={dept.id}>
                  {dept.name}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item label="默认班次" field="shiftId" extra="按组排班时未显式指定班次就用它">
            <Select allowClear placeholder="请选择默认班次">
              {(shifts ?? []).map((shift) => (
                <Select.Option key={shift.id} value={shift.id}>
                  {`${shift.name}（${shift.startTime}-${shift.endTime}）`}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          {/* 轮转班次（钉钉「排班周期」）：配了序列就按周期逐日轮换；三班倒不必再逐人排 */}
          <Form.Item
            label="轮转班次"
            field="rotationShiftIds"
            extra="按顺序循环排班，如 早→中→晚；留空则整组用默认班次"
          >
            <Select mode="multiple" allowClear placeholder="可不配">
              {(shifts ?? []).map((shift) => (
                <Select.Option key={shift.id} value={shift.id}>
                  {shift.name}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item
            label="轮转周期（天）"
            field="rotationCycleDays"
            extra="留空按轮转班次个数循环；大于个数时超出天数沿用最后一个班次"
          >
            <InputNumber min={1} max={31} style={{ width: '100%' }} placeholder="默认等于轮转班次个数" />
          </Form.Item>
          <Form.Item label="说明" field="description">
            <Input.TextArea placeholder="可选" autoSize={{ minRows: 2, maxRows: 4 }} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="按考勤组批量排班"
        visible={scheduleVisible}
        onCancel={() => setScheduleVisible(false)}
        onOk={submitSchedule}
        confirmLoading={submitting}
        unmountOnExit
      >
        <Form
          form={scheduleForm}
          layout="vertical"
          initialValues={{ weekdays: [1, 2, 3, 4, 5] }}
        >
          <Form.Item label="考勤组" field="groupId" rules={[{ required: true, message: '请选择考勤组' }]}>
            <Select placeholder="请选择考勤组">
              {rows.map((group) => (
                <Select.Option key={group.id} value={group.id}>
                  {`${group.name}（${group.employeeCount ?? 0} 人）`}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item label="班次" field="shiftId" extra="留空则使用考勤组默认班次">
            <Select allowClear placeholder="使用考勤组默认班次">
              {(shifts ?? []).map((shift) => (
                <Select.Option key={shift.id} value={shift.id}>
                  {`${shift.name}（${shift.startTime}-${shift.endTime}）`}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item label="日期区间" field="range" rules={[{ required: true, message: '请选择区间' }]}>
            <DatePicker.RangePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="星期" field="weekdays" extra="默认周一至周五；跨天夜班建议单独指定">
            <Select mode="multiple" placeholder="选择要排班的星期">
              {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                <Select.Option key={day} value={day}>
                  {['周一', '周二', '周三', '周四', '周五', '周六', '周日'][day - 1]}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}

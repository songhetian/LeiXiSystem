'use client';

import { notifyError } from '@/lib/request';
import { useState, useEffect, useMemo } from 'react';
import { Message, Modal, Button, Select, Input, Form, DatePicker } from '@arco-design/web-react';
import {
  IconCalendar,
  IconClockCircle,
  IconTrophy,
  IconFolder,
} from '@arco-design/web-react/icon';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import {
  performanceApi,
  PerformanceCycle,
  PerformanceCycleCreateDto,
  PerformanceCycleUpdateDto,
  SCORE_MODE_OPTIONS,
  type ScoreMode,
} from '@/services/performance';
import { usePermission } from '@/hooks/use-permission';
import { exportToExcel } from '@/lib/excel';
import { formatDate, todayStr } from '@/lib/format';
import { useCachedData } from '@/hooks/use-cached-data';

const FormItem = Form.Item;

/** 周期类型映射：temporary-临时 / quarterly-季度 / yearly-年度 */
const CYCLE_TYPE_MAP: Record<string, string> = {
  temporary: '临时',
  quarterly: '季度',
  yearly: '年度',
};

/** 周期状态映射：draft-草稿 / active-进行中 / closed-已结束 */
const CYCLE_STATUS_MAP: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  closed: '已结束',
};

/** 状态对应的标签配色（语义 token，随明暗主题切换） */
const STATUS_COLOR: Record<string, { main: string; bg: string }> = {
  draft: { main: 'var(--lx-neutral-text)', bg: 'var(--lx-neutral-tag-bg)' },
  active: { main: 'var(--lx-success)', bg: 'var(--lx-success-bg)' },
  closed: { main: 'var(--lx-warning)', bg: 'var(--lx-warning-bg)' },
};

/**
 * 每种周期类型给出的卡片配色（主色 + 浅底）。
 * 必须用独立的 `-bg` token：`var(--lx-teal)10` 这类「var() 后拼 alpha」是非法 CSS，
 * 整条声明会被丢弃，底色会静默消失。
 */
const TYPE_COLORS: Record<string, { main: string; bg: string }> = {
  temporary: { main: 'var(--lx-coral)', bg: 'var(--lx-coral-bg)' },
  quarterly: { main: 'var(--lx-teal)', bg: 'var(--lx-teal-bg)' },
  yearly: { main: 'var(--lx-indigo)', bg: 'var(--lx-indigo-bg)' },
};
const TYPE_COLOR_FALLBACK: { main: string; bg: string }[] = [
  { main: 'var(--lx-primary)', bg: 'var(--lx-primary-bg)' },
  { main: 'var(--lx-purple)', bg: 'var(--lx-purple-bg)' },
  { main: 'var(--lx-pink)', bg: 'var(--lx-pink-bg)' },
];
const STATUS_COLOR_FALLBACK = { main: 'var(--lx-neutral-text)', bg: 'var(--lx-neutral-tag-bg)' };

interface Filters {
  type: string;
  status: string;
  keyword: string;
}

export default function CyclesPage() {
  const { can } = usePermission();
  // 后端周期 CRUD 均 @RequirePermission('performance:cycle:manage')，
  // 11.6-3：无权限的新建/编辑/删除按钮不渲染（而非 disabled）
  const canManage = can('performance:cycle:manage');
  const [filters, setFilters] = useState<Filters>({ type: '', status: '', keyword: '' });

  const [modalVisible, setModalVisible] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);
  const [editing, setEditing] = useState<PerformanceCycle | null>(null);

  const cacheKey = `performance:cycles:${filters.type}:${filters.status}:${filters.keyword}`;
  const { data: resData, loading, error, revalidate } = useCachedData<PerformanceCycle[]>(
    cacheKey,
    async () => {
      const res = await performanceApi.listCycles();
      // 业务码非 0 视为失败，交给 DataState 展示错误 + 重试
      if (res.code !== 0) throw new Error(res.message || '绩效周期读取失败');
      let list = (res.data?.list ?? []) as PerformanceCycle[];
      // 本地兜底过滤（缓存键已含筛选条件，筛选变化即重新获取）
      if (filters.type !== '') list = list.filter((c) => c.type === filters.type);
      if (filters.status !== '') list = list.filter((c) => c.status === filters.status);
      if (filters.keyword) {
        const kw = String(filters.keyword).toLowerCase();
        list = list.filter((c) => c.name.toLowerCase().includes(kw));
      }
      return list;
    },
    { staleTime: 30_000 },
  );
  const data = resData ?? [];

  const handleFilterChange = (key: keyof Filters, value: string) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const handleReset = () => {
    setFilters({ type: '', status: '', keyword: '' });
  };

  const handleAdd = () => {
    if (!canManage) return;
    setEditing(null);
    setModalVisible(true);
  };

  const handleEdit = (record: PerformanceCycle) => {
    if (!canManage) return;
    setEditing(record);
    setModalVisible(true);
  };

  const handleDelete = (record: PerformanceCycle) => {
    if (!canManage) return;
    Modal.confirm({
      title: '确认删除',
      content: `确定要删除绩效周期「${record.name}」吗？删除后不可恢复。`,
      okButtonProps: { status: 'danger' },
      onOk: async () => {
        try {
          const res = await performanceApi.deleteCycle(record.id);
          if (res.code === 0) {
            Message.success('删除成功');
            revalidate();
          } else {
            notifyError(res, '删除失败');
          }
        } catch {
          Message.error('删除失败');
        }
      },
    });
  };

  const handleModalOk = async (values: any) => {
    // 起止日期成对校验：后端只校验非空，开始晚于结束会真的落库，之后所有周期统计都错位
    const startDate = formatDate(values.startDate, 'YYYY-MM-DD', '');
    const endDate = formatDate(values.endDate, 'YYYY-MM-DD', '');
    if (startDate && endDate && startDate > endDate) {
      Message.error('开始日期不能晚于结束日期');
      return;
    }
    setModalLoading(true);
    try {
      const dto: PerformanceCycleCreateDto | PerformanceCycleUpdateDto = {
        name: values.name,
        type: values.type || 'quarterly',
        startDate,
        endDate,
        status: values.status || 'draft',
        scoreMode: values.scoreMode || 'hybrid',
      };
      let res;
      if (editing) {
        res = await performanceApi.updateCycle(editing.id, dto as PerformanceCycleUpdateDto);
      } else {
        res = await performanceApi.createCycle(dto as PerformanceCycleCreateDto);
      }
      if (res.code === 0) {
        Message.success(editing ? '修改成功' : '创建成功');
        setModalVisible(false);
        setEditing(null);
        revalidate();
      } else {
        notifyError(res, '操作失败');
      }
    } catch {
      Message.error('操作失败');
    } finally {
      setModalLoading(false);
    }
  };

  const handleModalCancel = () => {
    setModalVisible(false);
    setEditing(null);
  };

  const handleExport = async () => {
    if (!(await exportToExcel(
      `绩效周期_${todayStr()}.xlsx`,
      '绩效周期',
      [
        { title: '周期名称', dataIndex: 'name' },
        { title: '类型', value: (c: PerformanceCycle) => CYCLE_TYPE_MAP[c.type] ?? c.type },
        // 后端 startDate/endDate 是 DateTime，原始串是 ISO（2026-01-01T00:00:00.000Z），导出前统一格式化
        { title: '开始日期', value: (c: PerformanceCycle) => formatDate(c.startDate, 'YYYY-MM-DD', '') },
        { title: '结束日期', value: (c: PerformanceCycle) => formatDate(c.endDate, 'YYYY-MM-DD', '') },
        { title: '状态', value: (c: PerformanceCycle) => CYCLE_STATUS_MAP[c.status] ?? c.status },
        { title: '目标数', value: (c: PerformanceCycle) => c._count?.goals ?? 0 },
        { title: '评审数', value: (c: PerformanceCycle) => c._count?.reviews ?? 0 },
        {
          title: '自评截止日',
          value: (c: PerformanceCycle) => formatDate(c.selfReviewDeadline, 'YYYY-MM-DD', ''),
        },
        {
          title: '经理评审截止日',
          value: (c: PerformanceCycle) => formatDate(c.managerReviewDeadline, 'YYYY-MM-DD', ''),
        },
      ],
      data,
    ))) {
      Message.info('当前没有可导出的绩效周期数据');
    }
  };

  const filteredCount = data.length;

  // 表单初值必须稳定引用：每次父组件渲染都新建对象会让弹窗内的 effect 反复 setFieldsValue，
  // 用户正在输入的名称/日期会被悄悄重置
  const formValues = useMemo<CycleFormValues>(
    () =>
      editing
        ? {
            name: editing.name,
            type: editing.type,
            // DatePicker 只认 'YYYY-MM-DD'，塞 ISO 串会显示原始时间戳
            startDate: formatDate(editing.startDate, 'YYYY-MM-DD', ''),
            endDate: formatDate(editing.endDate, 'YYYY-MM-DD', ''),
            status: editing.status,
            // 历史周期无 scoreMode，表单回落 hybrid（与后端默认口径一致）
            scoreMode: editing.scoreMode ?? 'hybrid',
          }
        : { name: '', type: 'quarterly', startDate: '', endDate: '', status: 'draft', scoreMode: 'hybrid' },
    [editing],
  );

  return (
    <PageContainer >
      {/* 筛选栏 */}
      <div className="bg-surface border border-border-1 rounded-md p-4 mb-4">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-sm text-text-2 mb-1.5">周期类型</label>
            <Select
              value={filters.type}
              onChange={(v) => handleFilterChange('type', String(v))}
              style={{ width: '100%' }}
              placeholder="全部类型"
              allowClear
            >
              {Object.entries(CYCLE_TYPE_MAP).map(([k, label]) => (
                <Select.Option key={k} value={k}>{label}</Select.Option>
              ))}
            </Select>
          </div>
          <div>
            <label className="block text-sm text-text-2 mb-1.5">状态</label>
            <Select
              value={filters.status}
              onChange={(v) => handleFilterChange('status', String(v))}
              style={{ width: '100%' }}
              placeholder="全部状态"
              allowClear
            >
              {Object.entries(CYCLE_STATUS_MAP).map(([k, label]) => (
                <Select.Option key={k} value={k}>{label}</Select.Option>
              ))}
            </Select>
          </div>
          <div>
            <label className="block text-sm text-text-2 mb-1.5">搜索</label>
            <Input
              value={filters.keyword}
              onChange={(v) => handleFilterChange('keyword', v)}
              placeholder="周期名称"
              allowClear
              style={{ width: '100%' }}
            />
          </div>
          <div className="flex items-end">
            <Button onClick={handleReset}>重置筛选</Button>
          </div>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="pro-toolbar pro-toolbar-wrap pro-toolbar-rounded mb-3">
        <span className="text-sm text-text-3">共 {filteredCount} 个绩效周期</span>
        <div className="flex gap-2">
          <Button onClick={handleExport}>导出 Excel</Button>
          {canManage && (
            <Button type="primary" onClick={handleAdd}>
              + 新建周期
            </Button>
          )}
        </div>
      </div>

      {/* 周期卡片 */}
      <DataState
        loading={loading}
        error={error}
        onRetry={revalidate}
        isEmpty={data.length === 0}
        emptyText="暂无绩效周期，点击右上角新建周期"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {data.map((cycle, index) => {
              const tone = TYPE_COLORS[cycle.type] || TYPE_COLOR_FALLBACK[index % TYPE_COLOR_FALLBACK.length];
              const statusLabel = CYCLE_STATUS_MAP[cycle.status] ?? cycle.status;
              const statusTone = STATUS_COLOR[cycle.status] || STATUS_COLOR_FALLBACK;
              return (
                <div
                  key={cycle.id}
                  className="border border-border-1 rounded-lg p-5 bg-surface transition-shadow hover:shadow-md"
                  style={{ borderLeft: `3px solid ${tone.main}` }}
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-medium text-text-1 break-all">{cycle.name}</h3>
                      <div className="flex gap-2 mt-1.5 flex-wrap">
                        <span
                          className="inline-block px-2 py-0.5 rounded text-xs font-normal"
                          style={{ background: tone.bg, color: tone.main }}
                        >
                          {CYCLE_TYPE_MAP[cycle.type] ?? cycle.type}
                        </span>
                        <span
                          className="inline-block px-2 py-0.5 rounded text-xs font-normal"
                          style={{ background: statusTone.bg, color: statusTone.main }}
                        >
                          {statusLabel}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5 text-sm text-text-2 mb-4">
                    <div className="flex items-center gap-2">
                      <IconCalendar className="text-text-4" style={{ fontSize: 14 }} />
                      {/* 后端是 DateTime，直接渲染会把 2026-07-01T00:00:00.000Z 摊在卡片上 */}
                      <span>{formatDate(cycle.startDate)} ~ {formatDate(cycle.endDate)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <IconTrophy className="text-text-4" style={{ fontSize: 14 }} />
                      <span>目标数：{cycle._count?.goals ?? 0}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <IconFolder className="text-text-4" style={{ fontSize: 14 }} />
                      <span>评审数：{cycle._count?.reviews ?? 0}</span>
                    </div>
                    {cycle.selfReviewDeadline && (
                      <div className="flex items-center gap-2">
                        <IconClockCircle className="text-text-4" style={{ fontSize: 14 }} />
                        <span>自评截止：{formatDate(cycle.selfReviewDeadline)}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex gap-2">
                    {canManage && (
                      <Button
                        type="primary"
                        size="small"
                        style={{ flex: 1 }}
                        onClick={() => handleEdit(cycle)}
                      >
                        编辑
                      </Button>
                    )}
                    {canManage && (
                      <Button
                        size="small"
                        status="danger"
                        onClick={() => handleDelete(cycle)}
                      >
                        删除
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
        </div>
      </DataState>

      <CycleFormModal
        visible={modalVisible}
        title={editing ? '编辑绩效周期' : '新建绩效周期'}
        initialValues={formValues}
        confirmLoading={modalLoading}
        onOk={handleModalOk}
        onCancel={handleModalCancel}
      />
    </PageContainer>
  );
}

// ========== 周期表单弹窗 ==========

interface CycleFormValues {
  name: string;
  type: string;
  startDate: string;
  endDate: string;
  status: string;
  scoreMode: ScoreMode;
}

interface CycleFormModalProps {
  visible: boolean;
  title: string;
  initialValues: CycleFormValues;
  confirmLoading?: boolean;
  onOk: (values: CycleFormValues) => void | Promise<void>;
  onCancel: () => void;
}

function CycleFormModal({ visible, title, initialValues, confirmLoading = false, onOk, onCancel }: CycleFormModalProps) {
  const [form] = Form.useForm();

  useEffect(() => {
    if (visible) {
      form.setFieldsValue({ ...initialValues });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialValues, form]);

  const handleOk = async () => {
    try {
      await form.validate();
    } catch {
      return;
    }
    const values = form.getFieldsValue();
    const payload: CycleFormValues = {
      name: String(values.name || '').trim(),
      type: values.type || 'quarterly',
      startDate: values.startDate || '',
      endDate: values.endDate || '',
      status: values.status || 'draft',
      scoreMode: values.scoreMode || 'hybrid',
    };
    if (!payload.name) return;
    await onOk(payload);
  };

  return (
    <Modal
      visible={visible}
      title={title}
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={confirmLoading}
      okText="保存"
      cancelText="取消"
      style={{ width: 520, top: 48 }}
      maskClosable={false}
      autoFocus={false}
      focusLock={true}
    >
      <Form form={form} layout="vertical" initialValues={initialValues}>
        <FormItem label="周期名称" field="name" rules={[{ required: true, message: '请输入周期名称' }]}>
          <Input placeholder="例如：2026 年 Q1 绩效周期" maxLength={50} />
        </FormItem>
        <FormItem label="周期类型" field="type" rules={[{ required: true, message: '请选择周期类型' }]}>
          <Select placeholder="请选择周期类型">
            {Object.entries(CYCLE_TYPE_MAP).map(([k, label]) => (
              <Select.Option key={k} value={k}>{label}</Select.Option>
            ))}
          </Select>
        </FormItem>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4">
          <FormItem label="开始日期" field="startDate" rules={[{ required: true, message: '请选择开始日期' }]}>
            <DatePicker format="YYYY-MM-DD" style={{ width: '100%' }} placeholder="开始日期" />
          </FormItem>
          <FormItem label="结束日期" field="endDate" rules={[{ required: true, message: '请选择结束日期' }]}>
            <DatePicker format="YYYY-MM-DD" style={{ width: '100%' }} placeholder="结束日期" />
          </FormItem>
        </div>
        <FormItem label="状态" field="status">
          <Select placeholder="请选择状态">
            {Object.entries(CYCLE_STATUS_MAP).map(([k, label]) => (
              <Select.Option key={k} value={k}>{label}</Select.Option>
            ))}
          </Select>
        </FormItem>
        <FormItem label="评分模式" field="scoreMode">
          <Select placeholder="请选择评分模式">
            {SCORE_MODE_OPTIONS.map((opt) => (
              <Select.Option key={opt.value} value={opt.value}>{opt.label}</Select.Option>
            ))}
          </Select>
        </FormItem>
        <div className="text-xs text-text-3 -mt-2">
          混合：有人工分按人工、无分取目标完成度；手动：只认人工评分；自动：只按目标完成度
        </div>
      </Form>
    </Modal>
  );
}
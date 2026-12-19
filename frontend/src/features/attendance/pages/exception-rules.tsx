'use client';

import { notifyError } from '@/lib/request';
import { useState, useCallback } from 'react';
import {
  Message,
  Modal,
  Button,
  Space,
} from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import ProTable from '@/components/ProTable';
import Segmented from '@/components/Segmented';
import StatusTag from '@/components/StatusTag';
import { PermissionGate } from '@/components/PermissionGate';
import TableEmpty from '@/components/TableEmpty';
import { useUrlFilters } from '@/hooks/use-url-filters';
import type { ProTableColumn } from '@/components/ProTable';
import type { SearchFieldConfig } from '@/components/SearchForm';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';
import {
  exceptionApi,
  ExceptionRecord,
  ExceptionRule,
} from '@/services/attendance';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';
import { exportToExcel } from '@/lib/excel';
import { formatDate, todayStr } from '@/lib/format';
import { ENABLED_STATUS_MAP as RULE_STATUS_MAP } from '@/features/attendance/lib/status-maps';

interface ExceptionFilters {
  status: string;
  type: string;
  employeeId: string;
  workDate: string;
}

/** 异常记录状态中文映射 */
function exceptionStatusLabel(status?: string): string {
  if (status === 'pending') return '待处理';
  if (status === 'resolved') return '已处理';
  return status || '--';
}

/** 异常记录状态标签映射（color 为 StatusTag 语义色，Arco Design Pro 标准） */
const EXCEPTION_STATUS_MAP: Record<string, { label: string; color: string }> = {
  pending: { label: '待处理', color: 'warning' },
  resolved: { label: '已处理', color: 'success' },
};

/** 日期字段格式化：workDate 可能是 Date 序列化后的字符串 */
function fmtDate(d?: string | null): string {
  return formatDate(d, 'YYYY-MM-DD', '--');
}

export default function ExceptionRulesPage() {
  const { can } = usePermission();
  const canManage = can('attendance:exception:manage');

  // ===== 异常记录 tab =====
  const [exceptionFilters, setExceptionFilters] = useUrlFilters<ExceptionFilters>({
    status: '',
    type: '',
    employeeId: '',
    workDate: '',
  });

  // ===== 异常规则 tab =====
  // ===== 新增/处理弹窗 =====
  const [exceptionFormVisible, setExceptionFormVisible] = useState(false);
  const [exceptionFormLoading, setExceptionFormLoading] = useState(false);

  const [handleVisible, setHandleVisible] = useState(false);
  const [handleLoading, setHandleLoading] = useState(false);
  const [currentException, setCurrentException] = useState<ExceptionRecord | null>(null);

  const [ruleVisible, setRuleVisible] = useState(false);
  const [ruleLoading2, setRuleLoading2] = useState(false);
  const [editingRule, setEditingRule] = useState<ExceptionRule | null>(null);
  // 页内视图切换（异常记录 / 异常规则）：本页嵌在 attendance/rules 合并页的 Tab 内，
  // 不再用第二层 Tabs（Tab 套 Tab 违反 ADR-0039），改用工具栏分段切换两张表
  const [view, setView] = useState<'exceptions' | 'rules'>('exceptions');

  // ================= 异常记录 =================
  // SWR 共享缓存：筛选条件编入 cacheKey，筛选变化自动重新请求
  const exceptionsKey = `attendance:exceptions:${JSON.stringify(exceptionFilters)}`;
  const {
    data: exceptionsRes,
    loading: exceptionLoading,
    error: exceptionsError,
    revalidate: revalidateExceptions,
  } = useCachedData(
    exceptionsKey,
    () => {
      const params: any = {};
      if (exceptionFilters.status) params.status = exceptionFilters.status;
      if (exceptionFilters.type) params.type = exceptionFilters.type;
      if (exceptionFilters.employeeId) params.employeeId = Number(exceptionFilters.employeeId);
      if (exceptionFilters.workDate) params.workDate = exceptionFilters.workDate;
      return exceptionApi.listExceptions(params);
    },
    { staleTime: 30_000 },
  );
  const exceptions = (((exceptionsRes as any)?.data?.list ?? (exceptionsRes as any)?.list ?? []) as ExceptionRecord[]);
  const exceptionTotal = (exceptionsRes as any)?.data?.total ?? exceptions.length;
  const exceptionError = exceptionsError;

  const handleExceptionReset = useCallback(() => {
    setExceptionFilters({ status: '', type: '', employeeId: '', workDate: '' });
  }, [setExceptionFilters]);

  // ProTable 搜索区提交：字段变更即（防抖）触发，保持原即时过滤体验
  const handleExceptionSearch = useCallback(
    (values: Record<string, any>) => {
      setExceptionFilters({
        status: values.status || '',
        type: values.type || '',
        employeeId: values.employeeId != null ? String(values.employeeId) : '',
        workDate: values.workDate || '',
      });
    },
    [setExceptionFilters],
  );

  // ================= 异常规则 =================
  const {
    data: rulesRes,
    loading: ruleLoading,
    error: ruleError,
    revalidate: revalidateRules,
  } = useCachedData(
    'attendance:exception-rules',
    () => exceptionApi.getExceptionRules(),
    { staleTime: 60_000 },
  );
  const rules = (((rulesRes as any)?.data?.list ?? (rulesRes as any)?.list ?? []) as ExceptionRule[]);

  const fetchExceptions = () => revalidateExceptions();
  const fetchRules = () => revalidateRules();

  // ================= 异常记录：新增 =================
  const handleExceptionAdd = () => {
    if (!canManage) return;
    setExceptionFormVisible(true);
  };

  const handleExceptionFormOk = async (values: Record<string, any>) => {
    setExceptionFormLoading(true);
    try {
      const res = await exceptionApi.createException({
        employeeId: Number(values.employeeId),
        workDate: values.workDate,
        type: String(values.type).trim(),
        description: values.description || undefined,
        deductMinutes: values.deductMinutes ? Number(values.deductMinutes) : undefined,
      });
      if (res.code === 0) {
        Message.success('新增异常记录成功');
        setExceptionFormVisible(false);
        fetchExceptions();
      } else {
        notifyError(res, '操作失败');
      }
    } catch {
      Message.error('操作失败');
    } finally {
      setExceptionFormLoading(false);
    }
  };

  // ================= 异常记录：处理 =================
  const handleExceptionOpen = (record: ExceptionRecord) => {
    if (!canManage) return;
    setCurrentException(record);
    setHandleVisible(true);
  };

  const handleHandleOk = async (values: Record<string, any>) => {
    if (!currentException) return;
    setHandleLoading(true);
    try {
      const res = await exceptionApi.handleException(currentException.id, {
        status: values.status,
        remark: values.remark || undefined,
      });
      if (res.code === 0) {
        Message.success('处理成功');
        setHandleVisible(false);
        setCurrentException(null);
        fetchExceptions();
      } else {
        notifyError(res, '操作失败');
      }
    } catch {
      Message.error('操作失败');
    } finally {
      setHandleLoading(false);
    }
  };

  // ================= 异常记录：删除 =================
  const handleExceptionDelete = (record: ExceptionRecord) => {
    Modal.confirm({
      title: '确认删除',
      content: `确定要删除该异常记录（${record.type}）吗？删除后不可恢复。`,
      onOk: async () => {
        try {
          const res = await exceptionApi.deleteException(record.id);
          if (res.code === 0) {
            Message.success('删除成功');
            fetchExceptions();
          } else {
            notifyError(res, '删除失败');
          }
        } catch {
          Message.error('删除失败');
        }
      },
    });
  };

  // ================= 异常规则：新增/编辑 =================
  const handleRuleAdd = () => {
    if (!canManage) return;
    setEditingRule(null);
    setRuleVisible(true);
  };

  const handleRuleEdit = (record: ExceptionRule) => {
    if (!canManage) return;
    setEditingRule(record);
    setRuleVisible(true);
  };

  const handleRuleFormOk = async (values: Record<string, any>) => {
    setRuleLoading2(true);
    try {
      const dto = {
        name: String(values.name).trim(),
        type: String(values.type).trim(),
        threshold: values.threshold !== '' && values.threshold != null ? Number(values.threshold) : 0,
        thresholdMax: values.thresholdMax !== '' && values.thresholdMax != null ? Number(values.thresholdMax) : null,
        deductMinutes: values.deductMinutes ? Number(values.deductMinutes) : 0,
        autoResolve: String(values.autoResolve) === 'true',
        status: values.status || 'enabled',
        description: values.description || undefined,
      };
      let res;
      if (editingRule) {
        res = await exceptionApi.updateExceptionRule(editingRule.id, dto);
      } else {
        res = await exceptionApi.createExceptionRule(dto);
      }
      if (res.code === 0) {
        Message.success(editingRule ? '修改成功' : '创建成功');
        setRuleVisible(false);
        fetchRules();
      } else {
        notifyError(res, '操作失败');
      }
    } catch {
      Message.error('操作失败');
    } finally {
      setRuleLoading2(false);
    }
  };

  // ================= 异常规则：启停 / 删除 =================
  const handleRuleToggle = async (record: ExceptionRule) => {
    if (!canManage) return;
    try {
      const res = await exceptionApi.toggleExceptionRule(record.id);
      if (res.code === 0) {
        Message.success(record.status === 'enabled' ? '已停用规则' : '已启用规则');
        fetchRules();
      } else {
        notifyError(res, '操作失败');
      }
    } catch {
      Message.error('操作失败');
    }
  };

  const handleRuleDelete = (record: ExceptionRule) => {
    Modal.confirm({
      title: '确认删除',
      content: `确定要删除异常规则「${record.name}」吗？删除后不可恢复。`,
      onOk: async () => {
        try {
          const res = await exceptionApi.deleteExceptionRule(record.id);
          if (res.code === 0) {
            Message.success('删除成功');
            fetchRules();
          } else {
            notifyError(res, '删除失败');
          }
        } catch {
          Message.error('删除失败');
        }
      },
    });
  };

  // ================= 导出 =================
  const handleExportExceptions = async () => {
    if (!(await exportToExcel(
      `考勤异常记录_${todayStr()}.xlsx`,
      '异常记录',
      [
        { title: '记录ID', dataIndex: 'id' },
        { title: '员工ID', dataIndex: 'employeeId' },
        { title: '工作日期', value: (r: ExceptionRecord) => fmtDate(r.workDate) },
        { title: '异常类型', dataIndex: 'type' },
        { title: '异常描述', dataIndex: 'description' },
        { title: '状态', value: (r: ExceptionRecord) => exceptionStatusLabel(r.status) },
        { title: '扣款分钟', dataIndex: 'deductMinutes' },
        { title: '处理人', dataIndex: 'handledBy' },
        { title: '处理备注', dataIndex: 'remark' },
      ],
      exceptions,
    ))) {
      Message.info('当前没有可导出的异常记录');
    }
  };

  const handleExportRules = async () => {
    if (!(await exportToExcel(
      `异常规则_${todayStr()}.xlsx`,
      '异常规则',
      [
        { title: '规则名称', dataIndex: 'name' },
        { title: '异常类型', dataIndex: 'type' },
        { title: '阈值', value: (r: ExceptionRule) => `${r.threshold}${r.thresholdMax != null ? ` ~ ${r.thresholdMax}` : ''}` },
        { title: '自动处理', value: (r: ExceptionRule) => (r.autoResolve ? '是' : '否') },
        { title: '扣款分钟', dataIndex: 'deductMinutes' },
        { title: '状态', value: (r: ExceptionRule) => (r.status === 'enabled' ? '启用' : '停用') },
        { title: '描述', dataIndex: 'description' },
      ],
      rules,
    ))) {
      Message.info('当前没有可导出的异常规则');
    }
  };

  // ================= 异常记录表格列 =================
  const exceptionColumns: ProTableColumn[] = [
    { title: '员工ID', dataIndex: 'employeeId', width: 90 },
    { title: '工作日期', dataIndex: 'workDate', width: 120, render: (v) => fmtDate(v) },
    { title: '异常类型', dataIndex: 'type', width: 130 },
    { title: '异常描述', dataIndex: 'description', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v) => <StatusTag status={v} statusMap={EXCEPTION_STATUS_MAP} />,
    },
    { title: '扣款分钟', dataIndex: 'deductMinutes', width: 100, render: (v) => v ?? '--' },
    { title: '处理人', dataIndex: 'handledBy', width: 100, render: (v) => v ?? '--' },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      width: 160,
      render: (_: any, record: ExceptionRecord) => (
        <Space>
          {/* 异常处理/删除是考勤异常管理写操作：无权限不渲染 */}
          <PermissionGate code="attendance:exception:manage">
            <Button size="small" type="text" onClick={() => handleExceptionOpen(record)}>处理</Button>
            <Button size="small" type="text" status="danger" onClick={() => handleExceptionDelete(record)}>删除</Button>
          </PermissionGate>
        </Space>
      ),
    },
  ];

  // ================= 异常规则表格列 =================
  const ruleColumns: ProTableColumn[] = [
    { title: '规则名称', dataIndex: 'name', width: 180 },
    { title: '异常类型', dataIndex: 'type', width: 140 },
    {
      title: '阈值',
      dataIndex: 'threshold',
      width: 140,
      render: (_: any, r: ExceptionRule) => `${r.threshold}${r.thresholdMax != null ? ` ~ ${r.thresholdMax}` : ''}`,
    },
    { title: '自动处理', dataIndex: 'autoResolve', width: 100, render: (v) => (v ? '是' : '否') },
    { title: '扣款分钟', dataIndex: 'deductMinutes', width: 100 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v) => <StatusTag status={v} statusMap={RULE_STATUS_MAP} />,
    },
    { title: '描述', dataIndex: 'description', ellipsis: true },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      width: 200,
      render: (_: any, record: ExceptionRule) => (
        <Space>
          {/* 规则启停/编辑/删除是考勤异常规则配置写操作：无权限不渲染 */}
          <PermissionGate code="attendance:exception:manage">
            <Button size="small" type="text" onClick={() => handleRuleToggle(record)}>
              {record.status === 'enabled' ? '停用' : '启用'}
            </Button>
            <Button size="small" type="text" onClick={() => handleRuleEdit(record)}>编辑</Button>
            <Button size="small" type="text" status="danger" onClick={() => handleRuleDelete(record)}>删除</Button>
          </PermissionGate>
        </Space>
      ),
    },
  ];

  // ================= 筛选字段 =================
  const exceptionSearchFields: SearchFieldConfig[] = [
    {
      key: 'status',
      label: '状态',
      type: 'select',
      placeholder: '全部状态',
      options: [
        { value: 'pending', label: '待处理' },
        { value: 'resolved', label: '已处理' },
      ],
    },
    { key: 'type', label: '异常类型', type: 'input', placeholder: '如 迟到' },
    { key: 'employeeId', label: '员工ID', type: 'input', placeholder: '输入员工ID' },
    { key: 'workDate', label: '工作日期', type: 'date' },
  ];

  // ================= 异常记录表单 =================
  const exceptionFormFields: FormFieldConfig[] = [
    { key: 'employeeId', label: '员工ID', type: 'input', required: true, placeholder: '请输入员工ID' },
    { key: 'workDate', label: '工作日期', type: 'date', required: true },
    { key: 'type', label: '异常类型', type: 'input', required: true, placeholder: '如 迟到、缺卡等' },
    { key: 'deductMinutes', label: '扣款分钟', type: 'input', placeholder: '如 30' },
    { key: 'description', label: '异常描述', type: 'textarea', placeholder: '可选，描述异常情况' },
  ];

  // ================= 处理异常表单 =================
  const handleFormFields: FormFieldConfig[] = [
    {
      key: 'status',
      label: '处理状态',
      type: 'select',
      required: true,
      options: [
        { value: 'resolved', label: '已处理' },
        { value: 'pending', label: '标记为待处理' },
      ],
    },
    { key: 'remark', label: '处理备注', type: 'textarea', placeholder: '可选，填写处理说明' },
  ];

  // ================= 异常规则表单 =================
  const ruleFormFields: FormFieldConfig[] = [
    { key: 'name', label: '规则名称', type: 'input', required: true, placeholder: '如 迟到扣款' },
    { key: 'type', label: '异常类型', type: 'input', required: true, placeholder: '如 迟到' },
    { key: 'threshold', label: '阈值下限', type: 'input', placeholder: '如 0' },
    { key: 'thresholdMax', label: '阈值上限', type: 'input', placeholder: '如 30（可留空）' },
    { key: 'deductMinutes', label: '扣款分钟', type: 'input', placeholder: '如 30' },
    {
      key: 'autoResolve',
      label: '自动处理',
      type: 'select',
      options: [
        { value: 'true', label: '是' },
        { value: 'false', label: '否' },
      ],
    },
    {
      key: 'status',
      label: '状态',
      type: 'select',
      options: [
        { value: 'enabled', label: '启用' },
        { value: 'disabled', label: '停用' },
      ],
    },
    { key: 'description', label: '规则描述', type: 'textarea', placeholder: '可选' },
  ];

  return (
    <PageContainer >
      <div className="lx-view-switch">
        <Segmented
          options={[
            { value: 'exceptions', label: '异常记录', count: exceptionTotal },
            { value: 'rules', label: '异常规则', count: rules.length },
          ]}
          value={view}
          onChange={(value) => setView(value as 'exceptions' | 'rules')}
          ariaLabel="异常管理视图"
        />
      </div>

      {view === 'exceptions' ? (
        <ProTable
          columns={exceptionColumns}
          data={exceptions}
          rowKey="id"
          loading={exceptionLoading}
          error={exceptionError}
          onRetry={() => fetchExceptions()}
          searchFields={exceptionSearchFields}
          searchInitialValues={exceptionFilters}
          searchColumn={4}
          onSearch={handleExceptionSearch}
          onReset={handleExceptionReset}
          searchInlineActions
          // 新增异常记录是考勤异常管理写操作：无权限时工具栏不渲染
          toolbar={canManage
            ? [{ key: 'add', label: '新增异常记录', type: 'primary', onClick: handleExceptionAdd }]
            : []}
          secondaryActions={[
            { key: 'export', label: '导出 Excel', onClick: handleExportExceptions },
          ]}
          pagination={false}
          emptyElement={<TableEmpty>暂无异常记录</TableEmpty>}
        />
      ) : (
        <ProTable
          columns={ruleColumns}
          data={rules}
          rowKey="id"
          loading={ruleLoading}
          error={ruleError}
          onRetry={fetchRules}
          // 新增规则是考勤异常规则配置写操作：无权限时工具栏不渲染
          toolbar={canManage
            ? [{ key: 'add', label: '新增规则', type: 'primary', onClick: handleRuleAdd }]
            : []}
          secondaryActions={[
            { key: 'export', label: '导出 Excel', onClick: handleExportRules },
          ]}
          pagination={false}
          emptyElement={<TableEmpty>暂无异常规则</TableEmpty>}
        />
      )}

      {/* 新增异常记录 */}
      <ModalForm
        visible={exceptionFormVisible}
        title="新增异常记录"
        fields={exceptionFormFields}
        onOk={handleExceptionFormOk}
        onCancel={() => setExceptionFormVisible(false)}
        confirmLoading={exceptionFormLoading}
        width={520}
      />

      {/* 处理异常记录 */}
      <ModalForm
        visible={handleVisible}
        title="处理异常记录"
        fields={handleFormFields}
        initialValues={currentException ? { status: 'resolved', remark: '' } : {}}
        onOk={handleHandleOk}
        onCancel={() => { setHandleVisible(false); setCurrentException(null); }}
        confirmLoading={handleLoading}
        okText="确认处理"
        width={520}
      />

      {/* 新增/编辑异常规则 */}
      <ModalForm
        visible={ruleVisible}
        title={editingRule ? '编辑异常规则' : '新增异常规则'}
        fields={ruleFormFields}
        initialValues={editingRule ? {
          name: editingRule.name,
          type: editingRule.type,
          threshold: String(editingRule.threshold ?? 0),
          thresholdMax: editingRule.thresholdMax != null ? String(editingRule.thresholdMax) : '',
          deductMinutes: editingRule.deductMinutes ? String(editingRule.deductMinutes) : '0',
          autoResolve: String(!!editingRule.autoResolve),
          status: editingRule.status || 'enabled',
          description: editingRule.description || '',
        } : {
          autoResolve: 'false',
          status: 'enabled',
          threshold: '0',
          deductMinutes: '0',
        }}
        onOk={handleRuleFormOk}
        onCancel={() => { setRuleVisible(false); setEditingRule(null); }}
        confirmLoading={ruleLoading2}
        width={620}
      />
    </PageContainer>
  );
}
import { useState, useEffect } from 'react';
import { Modal, Button, Select, Input, Form, DatePicker, InputNumber } from '@arco-design/web-react';
import { employeeApi, Employee } from '@/services/employee';

const FormItem = Form.Item;

/** 目标类型映射：personal-个人 / department-部门 */
export const OBJ_TYPE_MAP: Record<string, string> = {
  personal: '个人',
  department: '部门',
};

/** 目标状态映射：active-进行中 / completed-已完成 */
export const OBJ_STATUS_MAP: Record<string, string> = {
  active: '进行中',
  completed: '已完成',
};

// ========== 目标表单弹窗 ==========

export interface ObjectiveFormValues {
  title: string;
  type: string;
  period: string;
  status: string;
  startDate: string;
  endDate: string;
  ownerId: string;
  departmentId: string;
}

interface ObjectiveFormModalProps {
  visible: boolean;
  title: string;
  employees: Employee[];
  departments: { id: number; name: string }[];
  initialValues: ObjectiveFormValues;
  confirmLoading?: boolean;
  onOk: (values: ObjectiveFormValues) => void | Promise<void>;
  onCancel: () => void;
}

export function ObjectiveFormModal({ visible, title, employees, departments, initialValues, confirmLoading = false, onOk, onCancel }: ObjectiveFormModalProps) {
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
    const payload: ObjectiveFormValues = {
      title: String(values.title || '').trim(),
      type: values.type || 'personal',
      period: String(values.period || '').trim(),
      status: values.status || 'active',
      startDate: values.startDate || '',
      endDate: values.endDate || '',
      ownerId: values.ownerId ? String(values.ownerId) : '',
      departmentId: values.departmentId ? String(values.departmentId) : '',
    };
    if (!payload.title || !payload.period) return;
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
      style={{ width: 560, top: 48 }}
      maskClosable={false}
      autoFocus={false}
      focusLock={true}
    >
      <Form form={form} layout="vertical" initialValues={initialValues}>
        <FormItem label="目标标题" field="title" rules={[{ required: true, message: '请输入目标标题' }]}>
          <Input placeholder="例如：提升产品核心功能体验" maxLength={100} />
        </FormItem>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4">
          <FormItem label="类型" field="type" rules={[{ required: true, message: '请选择类型' }]}>
            <Select placeholder="请选择类型">
              {Object.entries(OBJ_TYPE_MAP).map(([k, label]) => (
                <Select.Option key={k} value={k}>{label}</Select.Option>
              ))}
            </Select>
          </FormItem>
          <FormItem label="周期" field="period" rules={[{ required: true, message: '请输入周期' }]}>
            <Input placeholder="例如：2026 Q1" maxLength={30} />
          </FormItem>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4">
          <FormItem label="开始日期" field="startDate">
            <DatePicker format="YYYY-MM-DD" style={{ width: '100%' }} placeholder="开始日期" />
          </FormItem>
          <FormItem label="结束日期" field="endDate">
            <DatePicker format="YYYY-MM-DD" style={{ width: '100%' }} placeholder="结束日期" />
          </FormItem>
        </div>
        <FormItem label="负责人" field="ownerId">
          <Select
            placeholder="请选择负责人"
            allowClear
            showSearch
            filterOption={(input: string, option: any) =>
              String(option?.props?.children ?? option?.children ?? '').toLowerCase().includes(input.toLowerCase())
            }
          >
            {employees.map((e) => (
              <Select.Option key={e.id} value={String(e.id)}>{e.name}</Select.Option>
            ))}
          </Select>
        </FormItem>
        <FormItem label="所属部门" field="departmentId" extra="仅部门类型目标需要选择">
          <Select placeholder="请选择部门" allowClear>
            {departments.map((d) => (
              <Select.Option key={d.id} value={String(d.id)}>{d.name}</Select.Option>
            ))}
          </Select>
        </FormItem>
        <FormItem label="状态" field="status">
          <Select placeholder="请选择状态">
            {Object.entries(OBJ_STATUS_MAP).map(([k, label]) => (
              <Select.Option key={k} value={k}>{label}</Select.Option>
            ))}
          </Select>
        </FormItem>
      </Form>
    </Modal>
  );
}

// ========== 关键结果表单弹窗 ==========

export interface KeyResultFormValues {
  title: string;
  initialValue: number;
  targetValue: number;
  currentValue: number;
  unit: string;
}

interface KeyResultFormModalProps {
  visible: boolean;
  title: string;
  initialValues: KeyResultFormValues;
  confirmLoading?: boolean;
  onOk: (values: KeyResultFormValues) => void | Promise<void>;
  onCancel: () => void;
}

export function KeyResultFormModal({ visible, title, initialValues, confirmLoading = false, onOk, onCancel }: KeyResultFormModalProps) {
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
    if (!String(values.title || '').trim()) return;
    await onOk(values as KeyResultFormValues);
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
        <FormItem label="关键结果标题" field="title" rules={[{ required: true, message: '请输入关键结果标题' }]}>
          <Input placeholder="例如：用户月活跃数提升到 10 万" maxLength={100} />
        </FormItem>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-x-4">
          <FormItem label="初始值" field="initialValue">
            <InputNumber style={{ width: '100%' }} placeholder="0" />
          </FormItem>
          <FormItem label="目标值" field="targetValue">
            <InputNumber style={{ width: '100%' }} placeholder="100" />
          </FormItem>
          <FormItem label="当前值" field="currentValue">
            <InputNumber style={{ width: '100%' }} placeholder="0" />
          </FormItem>
        </div>
        <FormItem label="单位" field="unit">
          <Input placeholder="例如：次 / % / 万元（可选）" maxLength={20} />
        </FormItem>
      </Form>
    </Modal>
  );
}
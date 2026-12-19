'use client';

import { useRef, useState, useEffect } from 'react';
import { Modal, Form } from '@arco-design/web-react';
import { renderFormField } from './modal-form-fields';
import type { FormFieldConfig } from './modal-form-types';

export type { FormFieldConfig, FormFieldOption, ValidationRule } from './modal-form-types';

const FormItem = Form.Item;

/** 未提供 initialValues 时的稳定空值哨兵：避免默认 {} 每次渲染生成新引用导致效应反复触发 */
const EMPTY_INITIAL: Record<string, any> = {};

/** 比较两份表单初始值内容是否一致（忽略对象引用变化，避免父组件重渲染清空用户输入） */
function sameValues(a: Record<string, any>, b: Record<string, any>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      JSON.stringify(a[key]) === JSON.stringify(b[key]),
  );
}

export interface ModalFormProps {
  visible: boolean;
  title: string;
  fields: FormFieldConfig[];
  initialValues?: Record<string, any>;
  onOk: (values: Record<string, any>) => void | Promise<void>;
  onCancel: () => void;
  confirmLoading?: boolean;
  okText?: string;
  cancelText?: string;
  width?: number | string;
  /** 表单列数：>1 时按网格排布（textarea/colorPicker 自动占整行） */
  columns?: number;
  /** 字段变更回调：供父组件根据取值联动展示/隐藏字段 */
  onValuesChange?: (key: string, value: any, values: Record<string, any>) => void;
  /** 表单底部的附加内容（如实时计算的金额预演），常驻展示不参与校验 */
  extra?: React.ReactNode;
}

export default function ModalForm({
  visible,
  title,
  fields,
  initialValues,
  onOk,
  onCancel,
  confirmLoading = false,
  okText = '确定',
  cancelText = '取消',
  width = 600,
  columns = 1,
  onValuesChange,
  extra,
}: ModalFormProps) {
  // 未传 initialValues 时使用稳定哨兵，避免每次渲染生成新引用
  const initial = initialValues ?? EMPTY_INITIAL;
  const [values, setValues] = useState<Record<string, any>>(initial);
  const [internalLoading, setInternalLoading] = useState(false);
  // 同步提交锁：state 更新在 React 批处理内是异步的，连续两次点击/回车
  // 会在同一拍都读到 internalLoading=false 而重复提交；用 ref 做同步闸门。
  const submittingRef = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const inputRefs = useRef<Record<string, HTMLElement | null>>({});
  // 弹窗内容层根节点：自动聚焦时用它判断「用户焦点是否已在弹窗内」
  const contentRef = useRef<HTMLDivElement | null>(null);
  // 记录最近一次已回填的 initialValues 内容：打开弹窗、或详情异步晚到导致内容变化时重新回填；
  // 按内容比较而非引用比较，避免父组件无关重渲染传入同内容新对象时清空用户已输入内容。
  const seedRef = useRef<Record<string, any> | null>(null);
  // fields 常由调用方内联数组传入（每次渲染新引用），聚焦效应只依赖 visible 开合，
  // 用 ref 取最新 fields，避免「开着弹窗每次重渲染都被重新抢焦点」。
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;

  useEffect(() => {
    if (!visible) {
      // 关闭时复位，确保下次打开必定按新 initialValues 回填，并清掉可能残留的提交态
      seedRef.current = null;
      setInternalLoading(false);
      return;
    }
    if (!seedRef.current || !sameValues(initial, seedRef.current)) {
      seedRef.current = initial;
      setValues(initial);
      setErrors({});
    }
  }, [visible, initial]);

  // 键盘行为（Linear 式）：打开即聚焦第一个可编辑字段，直接打字、回车就能提交。
  // 仅在弹窗打开时触发一次，避免父组件重渲染时反复重置焦点定时器。
  useEffect(() => {
    if (!visible) return;
    // 等 Arco 把弹窗挂进 DOM 再聚焦（80ms 余量）。
    // 用户已经把焦点放进弹窗（比如点了某个字段开始打字）就不抢——
    // 定时器在用户输入中途触发会把焦点拽回第一个字段，剩下的按键全打错地方。
    const timer = window.setTimeout(() => {
      const content = contentRef.current;
      if (content?.contains(document.activeElement)) return;
      const firstEditable = fieldsRef.current.find((f) => !f.disabled);
      const el = firstEditable && inputRefs.current[firstEditable.key];
      if (el) el.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [visible]);

  const handleChange = (key: string, value: any) => {
    const next = { ...values, [key]: value };
    setValues(next);
    onValuesChange?.(key, value, next);
    // 修正后清除对应字段的内联错误
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const nextErrors = { ...prev };
      delete nextErrors[key];
      return nextErrors;
    });
  };

  const validate = () => {
    const nextErrors: Record<string, string> = {};
    for (const field of fields) {
      const val = values[field.key];
      if (field.required && (val === undefined || val === null || val === '')) {
        nextErrors[field.key] = `请填写${field.label}`;
        continue;
      }
      if (field.rules && val) {
        for (const rule of field.rules) {
          if (rule.pattern && !rule.pattern.test(String(val))) {
            nextErrors[field.key] = rule.message;
            break;
          }
        }
      }
    }
    setErrors(nextErrors);
    return nextErrors;
  };

  const handleOk = async () => {
    if (submittingRef.current || internalLoading || confirmLoading) return;

    const nextErrors = validate();
    if (Object.keys(nextErrors).length > 0) {
      // 聚焦第一个错误字段（按 fields 顺序）
      const firstError = fields.find((f) => nextErrors[f.key]);
      const el = firstError && inputRefs.current[firstError.key];
      if (el) el.focus();
      return;
    }

    submittingRef.current = true;
    setInternalLoading(true);
    try {
      const result = onOk(values);
      if (result instanceof Promise) {
        await result;
      }
    } catch {
      // 错误提示由调用方 onOk 内部处理；这里吞掉 rejection，
      // 避免回车触发的 void handleOk() 产生未处理 Promise 拒绝
    } finally {
      submittingRef.current = false;
      setInternalLoading(false);
    }
  };

  const registerRef = (key: string) => (el: any) => {
    inputRefs.current[key] = el;
  };

  /**
   * 回车提交（Linear 式键盘优先）。在内容层统一接管：
   * - textarea 回车是换行，不提交；
   * - 日期选择器 / 下拉展开时回车是「确认选择」，交给 Arco，不提交；
   * - 其余输入控件回车 = 触发 handleOk（校验失败会自动聚焦第一个错误字段）。
   */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'TEXTAREA') return;
    if (target.closest('.arco-picker, .arco-select-view, .arco-select-dropdown, .arco-trigger-popup, .arco-cascader-popup')) return;
    e.preventDefault();
    void handleOk();
  };

  const renderField = (field: FormFieldConfig) =>
    renderFormField({
      field,
      value: values[field.key],
      onChange: handleChange,
      registerRef,
    });

  return (
    <Modal
      visible={visible}
      title={title}
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={confirmLoading || internalLoading}
      okText={okText}
      cancelText={cancelText}
      style={{ width }}
      maskClosable={false}
    >
      <div ref={contentRef} onKeyDown={handleKeyDown}>
        <Form layout="vertical">
          <div
            data-testid="modal-form-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: columns > 1 ? '1fr 1fr' : '1fr',
              columnGap: 16,
            }}
          >
            {fields.map((field) => {
              const fullRow = columns > 1 && (field.type === 'textarea' || field.type === 'colorPicker' || field.type === 'monthDays');
              return (
                <FormItem
                  key={field.key}
                  label={field.label}
                  required={field.required}
                  validateStatus={errors[field.key] ? 'error' : undefined}
                  help={errors[field.key]}
                  style={fullRow ? { gridColumn: '1 / -1' } : undefined}
                >
                  {renderField(field)}
                </FormItem>
              );
            })}
          </div>
          {extra}
        </Form>
      </div>
    </Modal>
  );
}

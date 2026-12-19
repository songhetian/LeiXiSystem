'use client';

import type { ReactNode } from 'react';
import { Input, InputNumber, Select, DatePicker } from '@arco-design/web-react';
import EmployeeSelect from '@/components/EmployeeSelect';
import { DEFAULT_COLOR_PRESETS, type FormFieldConfig } from './modal-form-types';

export interface FieldRenderContext {
  field: FormFieldConfig;
  value: any;
  onChange: (key: string, value: any) => void;
  registerRef: (key: string) => (el: any) => void;
}

type FieldRenderer = (ctx: FieldRenderContext) => ReactNode;

const renderInput: FieldRenderer = ({ field, value, onChange, registerRef }) => (
  <Input
    id={field.key}
    ref={registerRef(field.key)}
    placeholder={field.placeholder || '请输入'}
    value={value}
    disabled={field.disabled}
    onChange={(val) => onChange(field.key, val)}
  />
);

const renderInputNumber: FieldRenderer = ({ field, value, onChange }) => (
  <InputNumber
    id={field.key}
    placeholder={field.placeholder || '请输入'}
    value={value}
    disabled={field.disabled}
    min={0}
    onChange={(val) => onChange(field.key, val ?? undefined)}
  />
);

const renderSelect: FieldRenderer = ({ field, value, onChange, registerRef }) => (
  <Select
    id={field.key}
    ref={registerRef(field.key)}
    style={{ width: '100%' }}
    placeholder={field.placeholder || '请选择'}
    value={value}
    options={field.options || []}
    allowClear={field.allowClear}
    disabled={field.disabled}
    onChange={(val) => onChange(field.key, val)}
  />
);

const renderTags: FieldRenderer = ({ field, value, onChange, registerRef }) => (
  <Select
    mode="multiple"
    id={field.key}
    ref={registerRef(field.key)}
    style={{ width: '100%' }}
    placeholder={field.placeholder || '请选择标签'}
    value={value}
    options={field.options || []}
    allowClear
    disabled={field.disabled}
    onChange={(val) => onChange(field.key, val)}
  />
);

const renderMonth: FieldRenderer = ({ field, value, onChange, registerRef }) => (
  <DatePicker
    {...{ id: field.key }}
    ref={registerRef(field.key)}
    style={{ width: '100%' }}
    placeholder={field.placeholder || '请选择生效月份'}
    value={value}
    {...{ precision: 'month', format: 'YYYY-MM' }}
    disabled={field.disabled}
    onChange={(dateString: string) => onChange(field.key, dateString)}
  />
);

const renderDate: FieldRenderer = ({ field, value, onChange, registerRef }) => (
  <DatePicker
    {...{ id: field.key }}
    ref={registerRef(field.key)}
    style={{ width: '100%' }}
    placeholder={field.placeholder || '请选择日期'}
    value={value}
    format="YYYY-MM-DD"
    disabled={field.disabled}
    onChange={(dateString: string) => onChange(field.key, dateString)}
  />
);

const renderRange: FieldRenderer = ({ field, value, onChange }) => (
  <DatePicker.RangePicker
    {...{ id: field.key }}
    showTime
    format="YYYY-MM-DD HH:mm"
    style={{ width: '100%' }}
    placeholder={
      field.placeholder
        ? field.placeholder.split(',').map((s) => s.trim())
        : ['开始时间', '结束时间']
    }
    value={value}
    disabled={field.disabled}
    onChange={(val: any) => onChange(field.key, Array.isArray(val) ? val : undefined)}
  />
);

const renderTextarea: FieldRenderer = ({ field, value, onChange }) => (
  <Input.TextArea
    id={field.key}
    style={{ width: '100%' }}
    placeholder={field.placeholder || '请输入'}
    value={value}
    disabled={field.disabled}
    onChange={(val) => onChange(field.key, val)}
    autoSize={{ minRows: 3, maxRows: 6 }}
  />
);

const renderColorPicker: FieldRenderer = ({ field, value, onChange }) => {
  const presets = field.colorPresets?.length ? field.colorPresets : DEFAULT_COLOR_PRESETS;
  const current = (value as string) || presets[0];
  return (
    <div className="flex items-center gap-3">
      <div className="flex flex-wrap gap-1.5">
        {presets.map((c) => {
          const active = String(current).toLowerCase() === c.toLowerCase();
          return (
            <button
              key={c}
              type="button"
              aria-label={c}
              onClick={() => onChange(field.key, c)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                background: c,
                cursor: 'pointer',
                border: active ? '2px solid var(--lx-primary)' : '1px solid var(--lx-border-3)',
                outline: 'none',
                boxShadow: active ? '0 0 0 2px var(--lx-primary-weak)' : undefined,
              }}
            />
          );
        })}
      </div>
      <Input
        placeholder="#3B82F6"
        value={current}
        maxLength={7}
        style={{ width: 116 }}
        disabled={field.disabled}
        onChange={(val) => onChange(field.key, val)}
      />
    </div>
  );
};

const renderEmployee: FieldRenderer = ({ field, value, onChange }) => (
  <EmployeeSelect
    value={value}
    placeholder={field.placeholder || '请选择员工'}
    onChange={(val) => onChange(field.key, val)}
  />
);

const renderMonthDays: FieldRenderer = ({ field, value, onChange, registerRef }) => {
  // 12 个月额度：值形如 [4,4,4,4,4,4,5,5,5,5,5,5]
  const arr: number[] =
    Array.isArray(value) && value.length === 12 ? [...value] : new Array(12).fill(0);
  return (
    <div className="grid grid-cols-6 gap-x-2 gap-y-3">
      {arr.map((v, i) => (
        <div key={`month-${i + 1}`} className="flex flex-col gap-1">
          <span className="text-xs text-text-3">{i + 1} 月</span>
          <Input
            id={i === 0 ? field.key : `${field.key}-${i}`}
            ref={i === 0 ? registerRef(field.key) : undefined}
            value={String(v ?? '')}
            disabled={field.disabled}
            onChange={(val) => {
              const num = Number(val);
              const next = [...arr];
              next[i] = Number.isFinite(num) && num >= 0 ? num : 0;
              onChange(field.key, next);
            }}
          />
        </div>
      ))}
    </div>
  );
};

/**
 * 字段渲染注册表：每种字段类型独立成组件，新增类型只需注册一项，
 * 不必修改 ModalForm 本体（替代原先 11 分支的 switch 单体）。
 */
const FIELD_RENDERERS: Record<FormFieldConfig['type'], FieldRenderer> = {
  input: renderInput,
  inputNumber: renderInputNumber,
  select: renderSelect,
  date: renderDate,
  month: renderMonth,
  range: renderRange,
  textarea: renderTextarea,
  colorPicker: renderColorPicker,
  tags: renderTags,
  employee: renderEmployee,
  monthDays: renderMonthDays,
};

export function renderFormField(ctx: FieldRenderContext): ReactNode {
  const renderer = FIELD_RENDERERS[ctx.field.type] ?? renderInput;
  return renderer(ctx);
}

export interface FormFieldOption {
  value: string | number;
  label: string;
}

export interface ValidationRule {
  pattern?: RegExp;
  message: string;
}

/** 默认颜色选择预设（班次取色） */
export const DEFAULT_COLOR_PRESETS = [
  '#3B82F6',
  '#16A34A',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#06B6D4',
  '#EC4899',
  '#F97316',
  '#10B981',
  '#6366F1',
];

export interface FormFieldConfig {
  key: string;
  label: string;
  type:
    | 'input'
    | 'inputNumber'
    | 'select'
    | 'date'
    | 'month'
    | 'range'
    | 'textarea'
    | 'colorPicker'
    | 'tags'
    | 'employee'
    | 'monthDays';
  placeholder?: string;
  options?: FormFieldOption[];
  required?: boolean;
  disabled?: boolean;
  allowClear?: boolean;
  rules?: ValidationRule[];
  /** colorPicker 的预设颜色；缺省使用 DEFAULT_COLOR_PRESETS */
  colorPresets?: string[];
}

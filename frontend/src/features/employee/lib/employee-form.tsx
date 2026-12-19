import { Message, Modal } from '@arco-design/web-react';
import type { FormFieldConfig } from '@/components/ModalForm';
import { employeeApi } from '@/services/employee';
import { summarizeSalaryPreview } from '@/features/employee/lib/salary-preview';

export function buildFormFields(
  departments: { id: number; name: string }[],
  positions: { id: number; name: string }[],
  tags: { id: number; name: string }[],
  isEdit: boolean,
  attendanceGroups: { id: number; name: string }[] = [],
): FormFieldConfig[] {
  return [
    // 工号可留空，由服务端自动生成（对齐老项目 EMP + 递增序号）
    { key: 'employeeNo', label: '工号', type: 'input', placeholder: '留空则自动生成' },
    { key: 'name', label: '姓名', type: 'input', required: true, placeholder: '请输入姓名' },
    {
      key: 'departmentId',
      label: '部门',
      type: 'select',
      required: true,
      placeholder: '请选择部门',
      options: departments.map((d) => ({ value: d.id, label: d.name })),
    },
    {
      key: 'positionId',
      label: '职位',
      type: 'select',
      required: true,
      placeholder: '请选择职位',
      options: positions.map((p) => ({ value: p.id, label: p.name })),
    },
    {
      key: 'attendanceGroupId',
      label: '考勤组',
      type: 'select',
      placeholder: '请选择考勤组（可选）',
      allowClear: true,
      options: attendanceGroups.map((g) => ({ value: g.id, label: g.name })),
    },
    { key: 'hireDate', label: '入职日期', type: 'date', required: true, placeholder: '请选择入职日期' },
    { key: 'phone', label: '手机号', type: 'input', required: true, placeholder: '请输入手机号' },
    { key: 'salary', label: '基本工资', type: 'input', required: true, placeholder: '请输入基本工资' },
    // 薪资生效月：仅在编辑可指定（默认次月生效；新增时的薪资为初始工资，无需生效月）
    ...(isEdit
      ? [{
          key: 'effectiveMonth',
          label: '薪资生效月',
          type: 'month' as const,
          placeholder: '留空则默认次月生效',
        }]
      : []),
    {
      key: 'rating',
      label: '职级',
      type: 'select',
      placeholder: '请选择职级',
      options: [1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n} 星` })),
    },
    { key: 'emergencyContact', label: '紧急联系人', type: 'input', placeholder: '请输入紧急联系人' },
    { key: 'emergencyPhone', label: '紧急联系电话', type: 'input', placeholder: '请输入紧急联系电话' },
    {
      key: 'education',
      label: '学历',
      type: 'select',
      placeholder: '请选择学历',
      options: ['博士', '硕士', '本科', '大专', '高中', '其他'].map((v) => ({
        value: v,
        label: v,
      })),
    },
    { key: 'address', label: '通讯地址', type: 'input', placeholder: '请输入通讯地址' },
    { key: 'skills', label: '技能特长', type: 'input', placeholder: '请输入技能特长' },
    {
      key: 'tags',
      label: '标签',
      type: 'tags',
      placeholder: '请选择标签',
      options: tags.map((t) => ({ value: t.id, label: t.name })),
    },
    { key: 'remark', label: '备注', type: 'textarea', placeholder: '请输入备注' },
  ];
}

/**
 * 改薪提交前弹确认框：先取后端预览（当前构成 + 改后预估），用户确认后才放行。
 * 预览接口失败时不阻断，但给出提示让 HR 知道「没看到对比就提交了」。
 */
export function confirmSalaryChange(
  employeeId: number,
  newSalary: number,
  effectiveMonth?: string,
): Promise<boolean> {
  return new Promise(async (resolve) => {
    let preview;
    try {
      preview = await employeeApi.salaryPreview(employeeId, newSalary, effectiveMonth);
    } catch {
      Message.warning('未能加载薪资对比预览，请谨慎确认');
      resolve(true);
      return;
    }
    if (preview.code !== 0 || !preview.data) {
      resolve(true);
      return;
    }
    const summary = summarizeSalaryPreview(preview.data);
    // 未实际改动不弹框，直接放行
    if (!summary.changed) {
      resolve(true);
      return;
    }
    Modal.confirm({
      title: summary.title,
      content: (
        <div style={{ whiteSpace: 'pre-line', lineHeight: 1.8 }}>
          {summary.lines.join('\n')}
        </div>
      ),
      okText: '确认修改',
      cancelText: '返回修改',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}


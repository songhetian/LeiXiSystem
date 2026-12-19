import { IconTag, IconUser, IconUserGroup, IconApps, IconIdcard } from '@arco-design/web-react/icon';
import type { WorkflowNode } from '@/services/approval';
import { BUSINESS_WORKFLOWS } from '@/lib/workflow-codes';

// 业务编码选项：流程设置页新建的流程只有使用登记的业务编码，
// 才会被对应业务流（请假/加班/报销/入职…）真正使用（ADR-0020）
export const BUSINESS_OPTIONS = BUSINESS_WORKFLOWS.map((w) => ({
  label: `${w.name}（${w.code}）`,
  value: w.code,
}));

/**
 * 审批节点类型。
 *
 * 前三种是「点名到人」的三种粒度（单个用户 / 某个角色 / 某个审批组），
 * 后两种是「按组织关系动态解析」（部门主管、申请人本人）。
 * 下拉里保持这个顺序，与右栏「审批人」小节的说明一致。
 */
export const NODE_TYPE_OPTIONS = [
  { label: '指定人员', value: 'user', icon: <IconIdcard />, desc: '由指定的某一位用户审批，不受角色变动影响' },
  { label: '角色审批', value: 'role', icon: <IconTag />, desc: '由所选角色下的所有用户审批' },
  { label: '审批组', value: 'group', icon: <IconApps />, desc: '由所选审批组内的成员审批' },
  { label: '部门主管', value: 'department_manager', icon: <IconUserGroup />, desc: '由申请人所在部门的主管审批' },
  { label: '申请人', value: 'initiator', icon: <IconUser />, desc: '由申请人本人确认' },
];

// 审批组下拉 / 成员姓名的数据源：只读接口，权限与「审批组管理」页一致
export const GROUPS_KEY = 'config:approval:groups';
export const USERS_KEY = 'config:system:users-approvers';
export const ROLES_KEY = 'config:approval:roles';

/**
 * 生效条件字段。
 *
 * 这里的 value 是**各业务提交审批时 formData 的真实键名**（见后端
 * vacation.service「days / hours」、reimbursement.service「totalAmount / type」），
 * 写错键名不会报错、只会让条件永远不命中，因此必须给固定选项而不是让用户手打。
 * 未登记的业务流程才用「其他字段」自行填写。
 */
export const CONDITION_FIELDS = [
  { label: '请假天数', value: 'days' },
  { label: '加班小时数', value: 'hours' },
  { label: '报销金额（元）', value: 'totalAmount' },
  { label: '报销类型', value: 'type' },
];
export const CUSTOM_FIELD = '__custom__';

export const CONDITION_OPERATORS = [
  { label: '大于', value: 'gt' },
  { label: '大于等于', value: 'gte' },
  { label: '小于', value: 'lt' },
  { label: '小于等于', value: 'lte' },
  { label: '等于', value: 'eq' },
  { label: '不等于', value: 'neq' },
];

/** 条件字段是否属于已登记的业务字段（否则是用户手填的「其他字段」） */
export function isKnownConditionField(field: string): boolean {
  return CONDITION_FIELDS.some((f) => f.value === field);
}

/**
 * Arco Select 用 `options` 数组渲染时，内部 `extendChildren` 只透传
 * value / disabled / extra，自定义字段全被丢弃；`filterOption(input, option)`
 * 收到的 option 是 React 元素，搜索串只能从 `props.extra` 或 `props.children` 读。
 * 所有「按别名搜索」的下拉统一走这里。
 */
export function filterByExtra(input: string, option: unknown): boolean {
  const props = (option as { props?: { extra?: string; children?: string } })?.props;
  const hay = String(props?.extra ?? props?.children ?? '').toLowerCase();
  return hay.includes(String(input).toLowerCase());
}

/**
 * 节点的「谁审批」是否已配置完整。
 *
 * 只用于展示：未配置时摘要用警示色（角色未选 / 组未选 / 人未选），
 * 与保存前的 validateWorkflowNodes 是两套口径——后者会阻断提交。
 */
export function isApproverConfigured(node: WorkflowNode): boolean {
  if (node.type === 'role') return Boolean(node.roleCode);
  if (node.type === 'group') return Boolean(node.approvalGroupId);
  if (node.type === 'user') return Boolean(node.userId);
  return true;
}

/**
 * 保存前校验节点完整性（纯函数，便于单测）。
 *
 * 后端 resolveNextApprovers 的条件判定是「字段 + 运算符都要有才算条件」，缺一个
 * 就会整条条件被忽略（节点对所有人无条件生效）；而 operator 有值、value 为空时
 * Number('') = 0，会出现「大于 0」恒真的静默错误。这两类必须在前端拦下。
 */
export function validateWorkflowNodes(nodes: WorkflowNode[]): string | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const label = `第 ${i + 1} 个节点「${node.name || '未命名'}」`;
    if (!node.name?.trim()) return `${label}未填写名称`;
    if (node.type === 'role' && !node.roleCode) return `${label}未选择审批角色`;
    if (node.type === 'user' && !node.userId) return `${label}未选择审批人`;
    if (node.type === 'group' && !node.approvalGroupId) return `${label}未选择审批组`;

    const hasCondition = Boolean(
      node.conditionField || node.conditionOperator || node.conditionValue,
    );
    if (hasCondition) {
      if (!node.conditionField) return `${label}的生效条件缺少字段`;
      if (!node.conditionOperator) return `${label}的生效条件缺少运算符`;
      if (!String(node.conditionValue ?? '').trim()) return `${label}的生效条件缺少比较值`;
    }
  }
  return null;
}

// 审批流状态（StatusTag 色值规范：gray→default、green→success、red→danger）
export const STATUS_MAP: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: 'default' },
  active: { label: '启用', color: 'success' },
  inactive: { label: '停用', color: 'danger' },
};

export function getNodeTypeMeta(type: string) {
  return NODE_TYPE_OPTIONS.find((o) => o.value === type) || NODE_TYPE_OPTIONS[0];
}


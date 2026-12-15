'use client';

import type { ReactNode } from 'react';
import {
  IconCalendar,
  IconCheckCircle,
  IconFile,
  IconHome,
  IconSafe,
  IconSettings,
  IconUser,
} from '@arco-design/web-react/icon';

/**
 * 全站导航真值源（2026-12-14 重构为「一级业务域 → 二级分组 → 页面」）。
 *
 * 此前 AppSider / AppLayout / (dashboard)/layout / PageTabs / AppHeader /
 * CommandPalette 各自维护一份「路径 ↔ 菜单」映射（六份注册表），新增页面要改
 * 六处，漏一处就出现「侧栏有、跳不动」「页签标题是 URL 片段」这类问题。
 * 本文件是唯一的结构化定义，其余外壳组件从这里派生。
 *
 * ## 为什么改成「域 → 分组 → 页面」三层
 *
 * 旧结构把「带子菜单的枝干」（员工管理 / 薪资管理 / 考勤报表 / 假期与出勤）和
 * 「直接跳转的页面」（打卡 / 考勤异常 / 打卡设备 …）混在同一层：同一个视觉层级里，
 * 有的能展开、有的点了就跳，用户无法预判点下去会发生什么；枝干还各带一个图标，
 * 于是侧栏里出现了 9 个图标却只有 6 个业务域。
 *
 * 现在层级固定、含义唯一：
 * - **一级 = 业务域**（工作台 / 审批 / 人事 / 考勤 / 报销 / 系统）：可折叠，带图标；
 *   工作台是单项域，域头即直达链接；
 * - **二级 = 域内分组**（如「员工档案」「规则与设备」）：不可点击的小字标题；
 * - **三级 = 页面**：只有页面能跳转，不再有"既是分组又是入口"的混合节点。
 *
 * 分组标题只承担扫读作用，不挂权限：可见性一律由叶子决定，否则「只有叶子权限、
 * 没有父级权限」的角色会连整个分组一起消失。
 */
export interface NavLink {
  /** 菜单 key：侧栏高亮、折叠态跳转、命令面板 id 都用它 */
  key: string;
  label: string;
  path: string;
  /** 访问所需权限点；未声明视为登录即可见 */
  permission?: string;
  /** 命令面板额外搜索关键词（空格分隔） */
  keywords?: string;
}

/** 域内分组；`title` 缺省表示该域只有一个分组、不需要小标题 */
export interface NavSection {
  title?: string;
  items: NavLink[];
}

export interface NavDomain {
  key: string;
  label: string;
  icon: ReactNode;
  sections: NavSection[];
}

/**
 * 侧栏导航（顺序即展示顺序）。
 *
 * 2026-12-15 按内容重新合并拆分（用户拍板「根据内容合并和拆分」）：
 * - 工作台是唯一的首页，提为单项域，点击域头直达（不再折叠展开）；
 * - 审批从「常用」里拆出独立成域：个人审批流（待办/已办/我的申请）与管理员
 *   流程配置（流程设置/审批人/适用角色）是两类完全不同的使用者；
 * - 组织 + 人员合并为「人事」：组织架构/岗位本来就是人员域的源头数据，
 *   两个小域各挂两三个页面反而要展开两次；
 * - 排班并入考勤：排班是考勤的输入（班次 → 日报），员工侧「我的排班」
 *   和打卡本来就是一件事。
 *
 * 知识库 / 工单客服 / 财务预算 / OKR / 公告（公开浏览页）/ 我的通知页 / 通知设置 /
 * 报表中心 已从导航下线，页面与服务层暂留（连根删见 ADR-0026 第 3 条），
 * 不要再往这里加回入口。
 */
export const NAV_DOMAINS: NavDomain[] = [
  {
    // 单项域：AppSider 把域头渲染成直达链接，不折叠
    key: 'common',
    label: '工作台',
    icon: <IconHome />,
    sections: [
      { items: [{ key: 'dashboard', label: '工作台', path: '/', keywords: '首页 工作台 dashboard' }] },
    ],
  },
  {
    key: 'approval',
    label: '审批',
    icon: <IconCheckCircle />,
    sections: [
      {
        title: '我的审批',
        items: [
          { key: 'approval-todo', label: '待办审批', path: '/approval/todo', permission: 'approval:todo:view', keywords: '审批 待办 todo' },
          { key: 'approval-approved', label: '已办审批', path: '/approval/approved', permission: 'approval:todo:view', keywords: '已办 approved' },
          { key: 'approval-submissions', label: '我的申请', path: '/approval/submissions', permission: 'approval:submitted:view', keywords: '申请 submissions' },
        ],
      },
      {
        title: '流程配置',
        items: [
          { key: 'approval-settings', label: '流程设置', path: '/approval/settings', permission: 'approval:workflow:manage', keywords: '流程 工作流 workflow' },
          { key: 'approval-approvers', label: '审批人管理', path: '/approval/approvers', permission: 'approval:manage', keywords: '审批人 管理人 approver' },
          { key: 'approval-role-workflow', label: '流程适用角色', path: '/approval/role-workflow', permission: 'approval:workflow:manage', keywords: '职责 授权 适用 角色 role 流程' },
        ],
      },
    ],
  },
  {
    key: 'hr',
    label: '人事',
    icon: <IconUser />,
    sections: [
      {
        title: '组织',
        items: [
          { key: 'system-departments', label: '组织架构', path: '/system/departments', permission: 'department:manage', keywords: '部门 组织架构 department' },
          { key: 'system-positions', label: '岗位管理', path: '/system/positions', permission: 'position:manage', keywords: '岗位 position' },
        ],
      },
      {
        title: '员工档案',
        items: [
          { key: 'employee-list', label: '员工列表', path: '/employees', permission: 'employee:view', keywords: '员工 人员 staff' },
          { key: 'employee-transactions', label: '员工事务', path: '/employees/transactions', permission: 'employee:view', keywords: '入职 离职 调动' },
          // 人员履历数据来自调岗调薪时间线端点（employee-tx GET /timeline），后端要求 transfer:view
          { key: 'employee-timeline', label: '人员履历', path: '/employees/timeline', permission: 'transfer:view', keywords: '履历 入职 离职 调动 晋升' },
          { key: 'employee-change-logs', label: '员工变动流水', path: '/employees/change-logs', permission: 'employee:view', keywords: '变动 流水 日志 change' },
          { key: 'employee-tags', label: '员工标签', path: '/employees/tags', permission: 'employee:view', keywords: '标签 tag' },
        ],
      },
      {
        // 薪资与绩效都属于「人」的台账：算薪的输入就是员工档案 + 考勤月报，
        // 绩效周期/评级/结果也都挂在员工上（ADR-0026 六域口径里没有单列薪资/考核）。
        title: '薪酬与绩效',
        items: [
          { key: 'payroll-runs', label: '算薪批次', path: '/payroll/runs', permission: 'payroll:view', keywords: '算薪 payroll' },
          { key: 'payroll-social-insurance', label: '参保管理', path: '/payroll/social-insurance', permission: 'payroll:view', keywords: '社保 五险 公积金 参保 insurance' },
          { key: 'payroll-payslips', label: '工资条管理', path: '/payroll/payslips', permission: 'payroll:view', keywords: '工资条 台账 payslip' },
          { key: 'my-payslips', label: '我的工资条', path: '/payroll/my-payslips', permission: 'payroll:view', keywords: '工资条 payslip' },
          { key: 'performance-cycles', label: '绩效管理', path: '/performance/cycles', permission: 'performance:view', keywords: '绩效 performance 周期 评分' },
        ],
      },
    ],
  },
  {
    key: 'attendance',
    label: '考勤',
    icon: <IconCalendar />,
    sections: [
      {
        title: '我的考勤',
        items: [
          { key: 'attendance-punch', label: '打卡', path: '/attendance/punch', permission: 'attendance:view', keywords: '签到 打卡 clock' },
          { key: 'attendance-my-schedule', label: '我的排班', path: '/attendance/my-schedule', permission: 'attendance:view', keywords: '排班 我的 schedule my' },
          { key: 'attendance-vacation-balance', label: '休假额度', path: '/attendance/vacation/balance', permission: 'attendance:view', keywords: '休假 额度 年假 balance' },
          { key: 'attendance-vacation-leave', label: '请假记录', path: '/attendance/vacation/leave', permission: 'attendance:view', keywords: '请假 休假 leave' },
          { key: 'attendance-vacation-overtime', label: '加班记录', path: '/attendance/vacation/overtime', permission: 'attendance:view', keywords: '加班 overtime' },
          { key: 'attendance-punch-makeup', label: '补卡申请', path: '/attendance/punch-makeup', permission: 'attendance:view', keywords: '补卡 补签 makeup' },
        ],
      },
      {
        title: '考勤管理',
        items: [
          { key: 'attendance-daily', label: '考勤日报', path: '/attendance/daily', permission: 'attendance:view', keywords: '日报 daily' },
          { key: 'attendance-monthly', label: '考勤月报', path: '/attendance/monthly', permission: 'attendance:view', keywords: '月报 monthly' },
          { key: 'attendance-statistics', label: '考勤统计', path: '/attendance/statistics', permission: 'attendance:view', keywords: '统计 应休 已休 加班 statistics' },
          { key: 'attendance-exception-rules', label: '考勤异常', path: '/attendance/exception-rules', permission: 'attendance:exception:view', keywords: '异常 exception' },
          { key: 'attendance-vacation-audit', label: '考勤申请审计', path: '/attendance/vacation/audit', permission: 'attendance:view', keywords: '审计 审批 audit' },
        ],
      },
      {
        // 排班管理员每天都要进：从独立域降回考勤域内的分组，
        // 与「我的排班」同域，员工看自己的、管理员排大家的
        title: '排班与班组',
        items: [
          { key: 'attendance-schedules', label: '排班管理', path: '/attendance/schedules', permission: 'attendance:view', keywords: '排班 schedule' },
          { key: 'attendance-shifts', label: '班次管理', path: '/attendance/shifts', permission: 'attendance:view', keywords: '班次 shift' },
          // 考勤组（ADR-0030）：一组共享默认班次的人，支持整组批量排班
          { key: 'attendance-groups', label: '考勤组', path: '/attendance/groups', permission: 'attendance:manage', keywords: '考勤组 分组 group 批量排班' },
        ],
      },
      {
        title: '规则与设备',
        items: [
          { key: 'attendance-deduction-rules', label: '扣款规则', path: '/attendance/deduction-rules', permission: 'attendance:deduction:view', keywords: '扣款 deduction' },
          { key: 'attendance-vacation-type-settings', label: '假期设置', path: '/attendance/vacation/settings', permission: 'vacation:manage', keywords: '假期 设置 类型' },
          // 打卡定位列表端点（GET /attendance-locations）要求 employee:view，写操作才要求 attendance:location:manage
          { key: 'attendance-locations', label: '打卡定位', path: '/attendance/locations', permission: 'employee:view', keywords: '打卡 定位 location' },
          { key: 'attendance-location-review', label: '定位异常审核', path: '/attendance/location-review', permission: 'attendance:view', keywords: '定位 异常 审核 围栏 location review' },
          { key: 'attendance-devices', label: '打卡设备', path: '/attendance/devices', permission: 'attendance:manage', keywords: '设备 打卡机 device' },
          { key: 'attendance-settings', label: '考勤设置', path: '/attendance/settings', permission: 'attendance:manage', keywords: '考勤 设置 attendance settings' },
        ],
      },
    ],
  },
  {
    key: 'expense',
    label: '报销',
    icon: <IconSafe />,
    sections: [
      {
        items: [
          { key: 'my-reimbursement', label: '我的报销', path: '/expense/my', permission: 'reimbursement:view', keywords: '报销 expense' },
          { key: 'expense-approval', label: '报销审批', path: '/expense/approval', permission: 'reimbursement:approve', keywords: '报销审批' },
          { key: 'expense-settings', label: '报销配置', path: '/expense/settings', permission: 'reimbursement:manage', keywords: '报销 配置 标准 settings' },
        ],
      },
    ],
  },
  {
    key: 'system',
    label: '系统',
    icon: <IconSettings />,
    sections: [
      {
        title: '账号与权限',
        items: [
          { key: 'system-users', label: '用户管理', path: '/system/users', permission: 'system:user:manage', keywords: '用户 user' },
          { key: 'system-roles', label: '角色权限', path: '/system/roles', permission: 'system:role:manage', keywords: '角色 role' },
          // 权限管理为纯只读页（listPermissions/listRoles 均挂 system:role:view），无写端点
          { key: 'system-permissions', label: '权限管理', path: '/system/permissions', permission: 'system:role:view', keywords: '权限 permission' },
        ],
      },
      {
        title: '系统维护',
        items: [
          // 公告的公开浏览页已下线，管理入口保留：推送渠道还在，管理员仍需发公告
          { key: 'system-broadcasts', label: '公告管理', path: '/system/broadcasts', permission: 'system:broadcast:manage', keywords: '公告 管理 broadcast' },
          { key: 'system-logs', label: '操作日志', path: '/system/logs', permission: 'system:log:view', keywords: '日志 log' },
          { key: 'settings', label: '系统设置', path: '/settings', permission: 'system:setting:view', keywords: '系统 设置 branding settings' },
        ],
      },
    ],
  },
];

// ---------- 兼容层：从 NAV_DOMAINS 派生旧 NavNode 树 ----------

/**
 * 通用节点形状（由 NAV_DOMAINS 派生）。
 *
 * 页签、面包屑、命令面板、`menuPathFor` 等消费方只关心「label/path/children」，
 * 它们继续吃这棵树；侧栏则直接读 `NAV_DOMAINS` 渲染折叠域。
 * 单一真值仍是 `NAV_DOMAINS` —— 这里只是视图，不是第二份清单。
 */
export interface NavNode {
  key: string;
  label: string;
  icon?: ReactNode;
  path?: string;
  permission?: string;
  group?: string;
  paletteGroup?: string;
  keywords?: string;
  children?: NavNode[];
}

export const NAV_TREE: NavNode[] = NAV_DOMAINS.map((domain) => {
  const children: NavNode[] = [];
  domain.sections.forEach((section, index) => {
    const items: NavNode[] = section.items.map((item) => ({ ...item, group: domain.label }));
    // 无小标题的单分组直接平铺，不包一层同名枝干
    // （否则面包屑会出现「报销 / 报销 / 我的报销」）
    if (!section.title) {
      children.push(...items);
      return;
    }
    children.push({
      key: `section:${domain.key}:${index}`,
      label: section.title,
      group: domain.label,
      children: items,
    });
  });
  return {
    key: `domain:${domain.key}`,
    label: domain.label,
    icon: domain.icon,
    group: domain.label,
    paletteGroup: domain.label,
    children,
  };
});

/**
 * 隐藏 pseudo 节点：/profile 不在侧栏展示（从右上角头像菜单进入），
 * 但页签标题 / 面包屑仍需要正确文案。
 */
const PROFILE_NODE: NavNode = { key: 'profile', label: '个人资料', path: '/profile' };

/** 同属「头像菜单」的隐藏页：登录设备管理（不需要侧栏入口，但要有正确标题/面包屑） */
const PROFILE_DEVICES_NODE: NavNode = {
  key: 'profile-devices',
  label: '登录设备',
  path: '/profile/devices',
};

// ---------- 派生映射（一次性预计算） ----------

const pathKeyMap = new Map<string, string>(); // path → menu key（叶子）
const pathLabelMap = new Map<string, string>(); // path → 页面标题
const keyNodeMap = new Map<string, NavNode>(); // key → 节点
const keyDomainMap = new Map<string, string>(); // 叶子/分组 key → 所属域 key

function collect(nodes: NavNode[]) {
  for (const node of nodes) {
    keyNodeMap.set(node.key, node);
    if (node.path) {
      pathKeyMap.set(node.path, node.key);
      pathLabelMap.set(node.path, node.label);
    }
    if (node.children) collect(node.children);
  }
}
collect(NAV_TREE);
collect([PROFILE_NODE, PROFILE_DEVICES_NODE]);

// 域 key 反查：侧栏据此决定「当前页面所在域默认展开」
for (const domain of NAV_DOMAINS) {
  for (const section of domain.sections) {
    for (const item of section.items) keyDomainMap.set(item.key, domain.key);
  }
}

/** 叶子/分组 key → 所属业务域 key（侧栏展开用） */
export function domainKeyOf(key: string): string | undefined {
  return keyDomainMap.get(key);
}

/** 路径 → 所属业务域 key */
export function domainKeyOfPath(path: string): string | undefined {
  const key = menuKeyFor(path);
  return key ? keyDomainMap.get(key) : undefined;
}

/** 节点及其子树中第一个带 path 的叶子路径（折叠态点父级直跳用） */
function firstPathOf(node: NavNode): string | undefined {
  if (node.path) return node.path;
  for (const child of node.children ?? []) {
    const path = firstPathOf(child);
    if (path) return path;
  }
  return undefined;
}

/** 菜单 key → 跳转路径（分组节点取其子树第一个叶子） */
export function menuPathFor(key: string): string | undefined {
  const node = keyNodeMap.get(key);
  return node ? firstPathOf(node) : undefined;
}

/** 动态详情路由 → 所属菜单 key（无叶子 path 前缀可兜底时使用） */
const DYNAMIC_MENU_PREFIX: Array<readonly [string, string]> = [
  ['/approval/instances/', 'approval-todo'],
];

/**
 * path → 所属菜单 key（侧栏高亮）。
 * 顺序：精确命中 → 动态前缀表 → 最长叶子前缀兜底（新详情页自动跟随其列表页）。
 */
export function menuKeyFor(path: string): string | undefined {
  const exact = pathKeyMap.get(path);
  if (exact) return exact;
  for (const [prefix, key] of DYNAMIC_MENU_PREFIX) {
    if (path.startsWith(prefix)) return key;
  }
  let best: { key: string; length: number } | null = null;
  for (const [leaf, key] of pathKeyMap) {
    if (path.startsWith(leaf + '/') && (!best || leaf.length > best.length)) {
      best = { key, length: leaf.length };
    }
  }
  return best?.key;
}

/** 动态详情页的页签标题（顺序匹配，前缀互不重叠） */
const DYNAMIC_TITLE: Array<readonly [RegExp, string]> = [
  [/^\/employees\/[^/]+$/, '员工详情'],
  [/^\/approval\/instances\/[^/]+$/, '审批详情'],
  [/^\/approval\/settings\/[^/]+$/, '流程设置详情'],
  [/^\/knowledge\/preview\/[^/]+$/, '知识预览'],
];

/** path → 页签标题（动态详情页取约定的中文标题，未登记取 URL 末段兜底） */
export function tabTitleFor(path: string): string {
  const label = pathLabelMap.get(path);
  if (label) return label;
  for (const [pattern, title] of DYNAMIC_TITLE) {
    if (pattern.test(path)) return title;
  }
  return path.split('/').filter(Boolean).pop() || '页面';
}

/** path → label 链（域到叶，用于面包屑）；未命中返回 null */
function findLabelChain(nodes: NavNode[], path: string): string[] | null {
  for (const node of nodes) {
    if (node.path && node.path === path) return [node.label];
    if (node.children) {
      const childChain = findLabelChain(node.children, path);
      if (childChain) return [node.label, ...childChain];
    }
  }
  return null;
}

/** key → label 链（域到自身） */
function findKeyChain(nodes: NavNode[], key: string): string[] | null {
  for (const node of nodes) {
    if (node.key === key) return [node.label];
    if (node.children) {
      const childChain = findKeyChain(node.children, key);
      if (childChain) return [node.label, ...childChain];
    }
  }
  return null;
}

/**
 * path → 面包屑 label 链。
 * 新结构下是「业务域 / 域内分组 / 页面」，如 /employees/transactions →
 * ['人员', '员工档案', '员工事务']；动态详情页再追加动态标题。
 */
export function breadcrumbFor(path: string): string[] {
  const chain = findLabelChain(NAV_TREE, path);
  if (chain) {
    // 单项域的域标签与叶子同名（工作台/工作台），连续重名折叠为一层
    return chain.filter((label, index) => index === 0 || label !== chain[index - 1]);
  }
  if (path === PROFILE_NODE.path) return [PROFILE_NODE.label];
  if (path === PROFILE_DEVICES_NODE.path) return [PROFILE_DEVICES_NODE.label];
  const title = tabTitleFor(path);
  const parentKey = menuKeyFor(path);
  const parentChain = parentKey ? findKeyChain(NAV_TREE, parentKey) : null;
  if (parentChain && parentChain.length > 0) return [...parentChain, title];
  return [title];
}

/** 面包屑上一级 label → 可点击返回的路径；不可点（无对应枝干）返回 undefined */
export function parentReturnFor(label: string): string | undefined {
  // 分组节点现在可能在第 2 层（域内分组），必须递归找，不能只扫顶层
  const find = (nodes: NavNode[]): NavNode | undefined => {
    for (const node of nodes) {
      if (node.label === label && (node.children?.length || node.path)) return node;
      const hit = node.children ? find(node.children) : undefined;
      if (hit) return hit;
    }
    return undefined;
  };
  const branch = find(NAV_TREE);
  return branch ? firstPathOf(branch) : undefined;
}

// ---------- 命令面板命令（由导航树派生 + 权限过滤） ----------

export interface PaletteCommand {
  id: string;
  label: string;
  sublabel?: string;
  path: string;
  icon: ReactNode;
  group: string;
  /** 额外搜索关键词（label/group 之外） */
  keywords?: string;
}

/**
 * 沿树收集叶子，group 依次取：节点自身的 paletteGroup → 自身 group → 祖先分组。
 * 缺了 `node.group` 这一档会导致**顶层叶子节点**（工作台、我的排班…）拿到空字符串，
 * 命令面板第一组的标题就是空白的（只剩一个分组点）。
 */
function collectCommands(
  nodes: NavNode[],
  inheritedGroup: string,
  permissions: string[] | undefined,
  out: PaletteCommand[],
) {
  for (const node of nodes) {
    const group = node.paletteGroup ?? node.group ?? inheritedGroup;
    if (node.children) {
      collectCommands(node.children, group, permissions, out);
      continue;
    }
    if (!node.path) continue;
    if (node.permission && permissions && !permissions.includes(node.permission)) continue;
    out.push({
      id: node.key,
      label: node.label,
      path: node.path,
      icon: node.icon ?? <IconFile />,
      group,
      keywords: node.keywords,
    });
  }
}

/**
 * 导航树 → 命令面板条目（全叶子）。
 * permissions 为 undefined 时不做权限过滤（测试/未登录 mock 场景）；
 * 传入数组则按 permission 点过滤。
 */
export function paletteCommandsFor(permissions?: string[]): PaletteCommand[] {
  const out: PaletteCommand[] = [];
  collectCommands(NAV_TREE, '', permissions, out);
  return out;
}

// ---------- 业务域强调色 ----------

/**
 * 业务域 → 强调色。**全站只此一份**：侧栏分组点、工作台面板竖条、
 * 快捷入口图标、命令面板条目图标都从这里取。
 *
 * 颜色只分三档（范围收敛后取消「一域一色」）：
 *   - 品牌（`--lx-primary`）：八个业务域共用。分组点是小面积装饰，八种色相除了让
 *     侧栏花起来没有任何检索价值 —— 用户找「考勤」靠的是文字，不是记住某个色相。
 *   - 中性（`--lx-neutral-*`）：系统域。配置类页面不该和业务主路径抢注意力。
 *   - 警示色**不参与分组**：只留给异常/失败/待处理状态。当装饰色用掉之后，
 *     真正出问题时就没有更重的颜色可用了。
 *
 * fg 取文字态（18px 图标叠在 8% 同色底上可达 4.5:1），bg 是同色低透明度底，
 * 不做彩色描边、不做渐变。
 */
export interface DomainTone {
  fg: string;
  bg: string;
}

const BRAND_TONE: DomainTone = { fg: 'var(--lx-primary)', bg: 'var(--lx-primary-bg)' };
const NEUTRAL_TONE: DomainTone = { fg: 'var(--lx-neutral-text)', bg: 'var(--lx-neutral-tag-bg)' };

export const GROUP_TONE: Record<string, DomainTone> = {
  工作台: BRAND_TONE,
  审批: BRAND_TONE,
  人事: BRAND_TONE,
  考勤: BRAND_TONE,
  报销: BRAND_TONE,
  系统: NEUTRAL_TONE,
};

export function toneOfGroup(group?: string): DomainTone {
  return (group && GROUP_TONE[group]) || NEUTRAL_TONE;
}

/** 路径 → 所属顶层分组（叶子继承父级 group），用于按入口路径取域色 */
const PATH_TO_GROUP = new Map<string, string>();
(function indexPathToGroup(nodes: NavNode[], inherited?: string) {
  for (const node of nodes) {
    const group = node.group ?? inherited;
    if (node.path && group && !PATH_TO_GROUP.has(node.path)) PATH_TO_GROUP.set(node.path, group);
    if (node.children) indexPathToGroup(node.children, group);
  }
})(NAV_TREE, undefined);

export function toneOfPath(path?: string): DomainTone {
  return toneOfGroup(path ? PATH_TO_GROUP.get(path) : undefined);
}

/** 导航树关键词（供测试与调用方校验派生完整性） */
export const NAV_KEYWORDS: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  const walk = (nodes: NavNode[]) => {
    for (const node of nodes) {
      if (node.path && node.keywords) map[node.key] = node.keywords;
      if (node.children) walk(node.children);
    }
  };
  walk(NAV_TREE);
  return map;
})();

/** 侧栏折叠域持久化用的存储 key（本机偏好，与团队无关） */
export const SIDER_DOMAINS_STORAGE_KEY = 'lx_side_domains';

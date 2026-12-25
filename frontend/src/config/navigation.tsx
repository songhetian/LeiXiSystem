'use client';

import type { ReactNode } from 'react';
import {
  IconCalendar,
  IconCheckCircle,
  IconFile,
  IconHome,
  IconSafe,
  IconSettings,
  IconTool,
  IconUser,
} from '@arco-design/web-react/icon';

/**
 * 全站导航真值源（2026-12-15 二次收敛为「业务域 → 页面」两层 + 页内 Tab）。
 *
 * ## 为什么又改
 *
 * 上一版是「域 → 分组小标题 → 页面」三层，把 46 个页面原样挂进侧栏：考勤一个域
 * 展开后 20 行、需要滚两屏，用户仍要靠小字分组标题逐行找。问题不在留白，在
 * **入口数量本身**——于是把同一件事的多个页面合并成一个入口，页内用 Tab 切换：
 *
 * - 我的审批：待办 / 已办 / 我的申请；
 * - 我的考勤：打卡 / 我的排班 / 补卡申请；
 * - 我的休假：额度 / 请假 / 加班；
 * - 考勤报表：日报 / 月报 / 统计 / 申请审计；
 * - 排班管理：排班日历 / 班次 / 考勤组；
 * - 考勤规则：扣款 / 异常 / 假期设置 / 考勤设置；
 * - 打卡设置：定位 / 定位异常审核 / 设备；
 * - 薪资管理：算薪批次 / 工资条 / 参保；
 * - 人事异动：事务 / 履历 / 变动流水；
 * - 组织与岗位、用户与权限、流程配置、报销同理。
 *
 * 合并后侧栏只剩 22 个入口，**分组小标题这一层彻底删除**：一层页面列表就能放下，
 * 再加一层标题只会让同一屏出现三种字号。
 *
 * ## 层级口径
 *
 * - 一级 = 业务域（工作台 / 审批 / 人事 / 考勤 / 报销 / 系统）：小字标题 + 单色图标，
 *   默认只展开当前页面所在域，其余域收起，可手动展开并记住偏好；工作台是单项域，标题即直达链接；
 * - 二级 = 页面（唯一可跳转的节点）。页内 Tab 不再进侧栏，只出现在页面顶部。
 *
 * 合并入口的 `tabs` 同时承担三件事：入口可见性（任一 Tab 有权限即显示）、
 * 命令面板展开（Ctrl K 可直达「考勤月报」这类被合并的深层页面）、权限裁剪
 * （只有部分 Tab 权限的角色，进去只看到自己那几个 Tab）。
 */

/** 合并页内的 Tab；`permission` 缺省视为登录即可见 */
export interface NavTab {
  key: string;
  label: string;
  permission?: string;
}

export interface NavLink {
  /** 菜单 key：侧栏高亮、折叠态跳转、命令面板 id 都用它 */
  key: string;
  label: string;
  path: string;
  /** 访问所需权限点；带 tabs 的入口不再写 permission，可见性由 tabs 决定 */
  permission?: string;
  /** 命令面板额外搜索关键词（空格分隔） */
  keywords?: string;
  /** 合并页的页内 Tab（顺序即展示顺序） */
  tabs?: NavTab[];
}

export interface NavDomain {
  key: string;
  label: string;
  icon: ReactNode;
  items: NavLink[];
}

/**
 * 侧栏导航（顺序即展示顺序）。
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
    items: [{ key: 'dashboard', label: '工作台', path: '/', keywords: '首页 工作台 dashboard' }],
  },
  {
    key: 'approval',
    label: '审批',
    icon: <IconCheckCircle />,
    items: [
      {
        key: 'approval-mine',
        label: '我的审批',
        path: '/approval/mine',
        keywords: '审批 待办 已办 申请 todo approved submissions',
        tabs: [
          { key: 'todo', label: '待办审批', permission: 'approval:todo:view' },
          { key: 'approved', label: '已办审批', permission: 'approval:todo:view' },
          { key: 'submissions', label: '我的申请', permission: 'approval:submitted:view' },
        ],
      },
      {
        key: 'approval-config',
        label: '流程配置',
        path: '/approval/config',
        keywords: '流程 工作流 审批人 适用角色 workflow approver role',
        tabs: [
          { key: 'workflow', label: '流程设置', permission: 'approval:workflow:manage' },
          { key: 'approvers', label: '审批人管理', permission: 'approval:manage' },
          { key: 'roles', label: '流程适用角色', permission: 'approval:workflow:manage' },
        ],
      },
    ],
  },
  {
    key: 'hr',
    label: '人事',
    icon: <IconUser />,
    items: [
      { key: 'employee-list', label: '员工列表', path: '/employees', permission: 'employee:view', keywords: '员工 人员 staff' },
      {
        key: 'system-organization',
        label: '组织与岗位',
        path: '/system/organization',
        keywords: '部门 组织架构 岗位 员工标签 标签 department position tag',
        tabs: [
          { key: 'departments', label: '部门管理', permission: 'department:manage' },
          { key: 'positions', label: '岗位管理', permission: 'position:manage' },
          { key: 'tags', label: '员工标签', permission: 'employee:view' },
        ],
      },
      {
        key: 'employee-movements',
        label: '人事异动',
        path: '/employees/movements',
        keywords: '入职 离职 调动 履历 变动 流水 事务 transfer',
        tabs: [
          { key: 'transactions', label: '员工事务', permission: 'employee:view' },
          // 人员履历数据来自调岗调薪时间线端点（employee-tx GET /timeline），后端要求 transfer:view
          { key: 'timeline', label: '人员履历', permission: 'transfer:view' },
          { key: 'change-logs', label: '变动流水', permission: 'employee:view' },
        ],
      },
    ],
  },
  {
    key: 'payroll',
    label: '薪酬绩效',
    icon: <IconFile />,
    items: [
      {
        key: 'payroll-manage',
        label: '薪资管理',
        path: '/payroll/manage',
        keywords: '算薪 工资条 社保 五险 公积金 参保 payroll payslip insurance',
        tabs: [
          { key: 'runs', label: '算薪批次', permission: 'payroll:view' },
          { key: 'payslips', label: '工资条管理', permission: 'payroll:view' },
          { key: 'social-insurance', label: '参保管理', permission: 'payroll:view' },
        ],
      },
      { key: 'my-payslips', label: '我的工资条', path: '/payroll/my-payslips', permission: 'payroll:view', keywords: '工资条 payslip' },
      { key: 'performance-cycles', label: '绩效管理', path: '/performance/cycles', permission: 'performance:view', keywords: '绩效 performance 周期 评分' },
    ],
  },
  {
    key: 'attendance',
    label: '考勤',
    icon: <IconCalendar />,
    items: [
      {
        key: 'attendance-mine',
        label: '我的考勤',
        path: '/attendance/mine',
        keywords: '打卡 签到 排班 补卡 外勤 外出 出差 clock schedule makeup field work outing trip',
        tabs: [
          { key: 'punch', label: '打卡', permission: 'attendance:view' },
          { key: 'my-schedule', label: '我的排班', permission: 'attendance:view' },
          { key: 'punch-makeup', label: '补卡申请', permission: 'attendance:view' },
          { key: 'field-work', label: '外勤申请', permission: 'attendance:view' },
        ],
      },
      {
        key: 'attendance-reports',
        label: '考勤报表',
        path: '/attendance/reports',
        keywords: '日报 月报 统计 审计 应休 已休 daily monthly statistics audit',
        tabs: [
          { key: 'daily', label: '考勤日报', permission: 'attendance:view' },
          { key: 'monthly', label: '考勤月报', permission: 'attendance:view' },
          { key: 'statistics', label: '考勤统计', permission: 'attendance:view' },
          { key: 'audit', label: '申请审计', permission: 'attendance:view' },
        ],
      },
      {
        key: 'attendance-scheduling',
        label: '排班管理',
        path: '/attendance/scheduling',
        keywords: '排班 班次 考勤组 分组 批量排班 schedule shift group',
        tabs: [
          { key: 'calendar', label: '排班日历', permission: 'attendance:view' },
          { key: 'shifts', label: '班次管理', permission: 'attendance:view' },
          // 考勤组（ADR-0030）：一组共享默认班次的人，支持整组批量排班
          { key: 'groups', label: '考勤组', permission: 'attendance:manage' },
        ],
      },
      {
        key: 'attendance-vacation',
        label: '我的休假',
        path: '/attendance/vacation',
        keywords: '休假 额度 年假 请假 加班 balance leave overtime',
        tabs: [
          { key: 'balance', label: '休假额度', permission: 'attendance:view' },
          { key: 'leave', label: '请假记录', permission: 'attendance:view' },
          { key: 'overtime', label: '加班记录', permission: 'attendance:view' },
        ],
      },
    ],
  },
  {
    key: 'attendance-config',
    label: '考勤设置',
    icon: <IconTool />,
    items: [
      {
        key: 'attendance-rules',
        label: '考勤规则',
        path: '/attendance/rules',
        keywords: '扣款 异常 假期 设置 deduction exception vacation settings',
        tabs: [
          { key: 'deduction', label: '扣款规则', permission: 'attendance:deduction:view' },
          { key: 'exceptions', label: '异常规则', permission: 'attendance:exception:view' },
          { key: 'vacation', label: '假期设置', permission: 'vacation:manage' },
          { key: 'settings', label: '考勤设置', permission: 'attendance:manage' },
        ],
      },
      {
        key: 'attendance-punch-settings',
        label: '打卡设置',
        path: '/attendance/punch-settings',
        keywords: '打卡 定位 围栏 审核 设备 打卡机 居家 异地 location review device remote work',
        tabs: [
          // 打卡定位列表端点（GET /attendance-locations）要求 employee:view，写操作才要求 attendance:location:manage
          { key: 'locations', label: '打卡定位', permission: 'employee:view' },
          { key: 'location-review', label: '定位异常审核', permission: 'attendance:view' },
          { key: 'remote-work', label: '居家/异地办公', permission: 'attendance:manage' },
          { key: 'devices', label: '打卡设备', permission: 'attendance:manage' },
        ],
      },
    ],
  },
  {
    key: 'expense',
    label: '报销',
    icon: <IconSafe />,
    items: [
      {
        key: 'expense',
        label: '报销单',
        path: '/expense',
        keywords: '报销 我的报销 报销审批 expense',
        tabs: [
          { key: 'my', label: '我的报销', permission: 'reimbursement:view' },
          { key: 'approval', label: '报销审批', permission: 'reimbursement:approve' },
        ],
      },
      { key: 'expense-settings', label: '报销配置', path: '/expense/settings', permission: 'reimbursement:manage', keywords: '报销 配置 标准 settings' },
    ],
  },
  {
    key: 'system',
    label: '系统',
    icon: <IconSettings />,
    items: [
      {
        key: 'system-access',
        label: '用户与权限',
        path: '/system/access',
        keywords: '用户 角色 权限 user role permission',
        tabs: [
          { key: 'users', label: '用户管理', permission: 'system:user:manage' },
          { key: 'roles', label: '角色权限', permission: 'system:role:manage' },
          // 权限管理为纯只读页（listPermissions/listRoles 均挂 system:role:view），无写端点
          { key: 'permissions', label: '权限管理', permission: 'system:role:view' },
        ],
      },
      // 公告的公开浏览页已下线，管理入口保留：推送渠道还在，管理员仍需发公告
      { key: 'system-broadcasts', label: '公告管理', path: '/system/broadcasts', permission: 'system:broadcast:manage', keywords: '公告 管理 broadcast' },
      { key: 'system-logs', label: '操作日志', path: '/system/logs', permission: 'system:log:view', keywords: '日志 log' },
      { key: 'settings', label: '系统设置', path: '/settings', permission: 'system:setting:view', keywords: '系统 设置 branding settings' },
    ],
  },
];

// ---------- 派生：旧 NavNode 树（页签、面包屑、命令面板继续吃它） ----------

/**
 * 通用节点形状（由 NAV_DOMAINS 派生）。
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
  tabs?: NavTab[];
  children?: NavNode[];
}

/** 权限数组为 undefined 表示「不裁剪」（测试/未登录 mock 场景） */
export function tabsVisible(item: Pick<NavLink, 'tabs' | 'permission'>, permissions?: string[]): NavTab[] {
  if (!permissions) return item.tabs ?? [];
  return (item.tabs ?? []).filter((tab) => !tab.permission || permissions.includes(tab.permission));
}

/** 入口是否对当前权限可见：无权限声明即可见；带 tabs 的入口要求至少一个 Tab 可见 */
export function entryVisible(item: Pick<NavLink, 'tabs' | 'permission'>, permissions?: string[]): boolean {
  if (!permissions) return true;
  if (item.tabs && item.tabs.length > 0) {
    if (tabsVisible(item, permissions).length === 0) return false;
  }
  return !item.permission || permissions.includes(item.permission);
}

export const NAV_TREE: NavNode[] = NAV_DOMAINS.map((domain) => ({
  key: `domain:${domain.key}`,
  label: domain.label,
  icon: domain.icon,
  group: domain.label,
  paletteGroup: domain.label,
  children: domain.items.map((item) => ({ ...item, group: domain.label })),
}));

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
const keyDomainMap = new Map<string, string>(); // 叶子 key → 所属域 key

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

// 域 key 反查：侧栏据此决定「当前页面所在域高亮/展开」
for (const domain of NAV_DOMAINS) {
  for (const item of domain.items) keyDomainMap.set(item.key, domain.key);
}

/** 叶子 key → 所属业务域 key */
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
  ['/approval/instances/', 'approval-mine'],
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
 * 两层结构下是「业务域 / 页面」，如 /employees/movements → ['人事', '人事异动']；
 * 动态详情页再追加动态标题。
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
 * 合并入口额外展开成「每个 Tab 一条命令」：Ctrl K 里搜「考勤月报」能直达
 * 合并页的第 3 个 Tab，而不是只搜到「考勤报表」这个壳。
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
    if (permissions && !entryVisible(node, permissions)) continue;

    const tabs = node.tabs && node.tabs.length > 0 ? tabsVisible(node, permissions) : [];
    if (tabs.length === 0) {
      out.push({
        id: node.key,
        label: node.label,
        path: node.path,
        icon: node.icon ?? <IconFile />,
        group,
        keywords: node.keywords,
      });
      continue;
    }

    // 入口本身一条（搜「我的考勤」），每个 Tab 各一条（搜「补卡」）
    out.push({
      id: node.key,
      label: node.label,
      path: node.path,
      icon: node.icon ?? <IconFile />,
      group,
      keywords: node.keywords,
    });
    for (const tab of tabs) {
      out.push({
        id: `${node.key}:${tab.key}`,
        label: tab.label,
        sublabel: node.label,
        path: `${node.path}?tab=${tab.key}`,
        icon: node.icon ?? <IconFile />,
        group,
        keywords: node.keywords,
      });
    }
  }
}

/**
 * 导航树 → 命令面板条目（全叶子 + 合并页的 Tab）。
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
 * 业务域 → 强调色。**全站只此一份**：工作台面板竖条、快捷入口图标、
 * 命令面板条目图标、业务标签点都从这里取。
 *
 * 颜色只分两档：品牌色给业务域，中性色给系统域（配置类页面不该和业务主路径
 * 抢注意力）。警示色不参与分组，只留给异常/失败/待处理状态。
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

/** 侧栏「收起了哪些域」的持久化 key（默认全展开，只记例外） */
export const SIDER_DOMAINS_STORAGE_KEY = 'lx_side_closed_domains';
export const SIDER_FAVORITES_STORAGE_KEY = 'lx_side_favorites';

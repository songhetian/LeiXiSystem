import request from '@/lib/request';

// ========== 静态参考数据内存缓存 ==========
// 部门/职位这类几乎不变的基础数据，每次切页都重复请求会放大"不丝滑"。
// 这里按 key 缓存 5 分钟，变更（增删改）时主动失效，避免下拉数据来回重拉。

const REFERENCE_CACHE_TTL = 5 * 60 * 1000;

interface ReferenceCacheEntry<T> {
  data: T;
  timestamp: number;
}

const referenceCache: Record<string, ReferenceCacheEntry<unknown>> = {};

function cachedGet<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const entry = referenceCache[key];
  if (entry && Date.now() - entry.timestamp < REFERENCE_CACHE_TTL) {
    return Promise.resolve(entry.data as T);
  }
  return fetcher().then((data) => {
    referenceCache[key] = { data, timestamp: Date.now() };
    return data;
  });
}

function invalidateReferenceCache(key?: string) {
  if (key) {
    delete referenceCache[key];
  } else {
    Object.keys(referenceCache).forEach((k) => delete referenceCache[k]);
  }
}

/** 清空静态参考数据缓存（登出/测试时调用） */
export function clearSystemCache() {
  invalidateReferenceCache();
}

// ========== 用户管理 ==========

export interface SysRoleBrief {
  id: number;
  code: string;
  name: string;
}

export interface SysUser {
  id: number;
  username: string;
  name: string;
  status: string;
  createdAt: string;
  roles: SysRoleBrief[];
}

export interface SysUserCreateDto {
  username: string;
  password: string;
  name: string;
  roleIds?: number[];
  departmentId: number;
  positionId?: number;
  status?: string;
}

export interface SysUserUpdateDto {
  name?: string;
  status?: string;
  password?: string;
}

// ========== 角色与权限 ==========

export interface SysPermission {
  id: number;
  code: string;
  name: string;
  module: string;
  type: string;
}

export interface SysRole {
  id: number;
  code: string;
  name: string;
  description?: string | null;
  permissions: { permission: SysPermission }[];
}

export interface SysRoleCreateDto {
  /** 角色编码：可留空，由后端自动生成 */
  code?: string;
  name: string;
  description?: string;
}

export interface SysRoleUpdateDto {
  name?: string;
  description?: string;
}

export interface SysDepartment {
  id: number;
  name: string;
  parentId?: number | null;
  /** 负责人 = 员工 ID（department.manager_id 引用 employees.id，不是 users.id） */
  managerId?: number | null;
  manager?: { id: number; name: string; employeeNo: string } | null;
  description?: string | null;
  status?: string;
  deletedAt?: string | null;
  employeeCount?: number;
}

export interface SysPosition {
  id: number;
  name: string;
  employeeCount?: number;
}

// ========== 操作日志 ==========

export interface OperationLog {
  id: number;
  userId?: number | null;
  username?: string | null;
  module: string;
  action: string;
  method?: string | null;
  url?: string | null;
  ip?: string | null;
  status: string;
  createdAt: string;
}

export interface ListResult<T> {
  code: number;
  message?: string;
  data?: { list: T[]; total: number; page: number; pageSize: number };
}

export interface RoleListResult {
  code: number;
  message?: string;
  data?: SysRole[];
}

export interface PermissionListResult {
  code: number;
  message?: string;
  data?: SysPermission[];
}

export interface DepartmentListResult {
  code: number;
  message?: string;
  data?: SysDepartment[];
}

export interface SimpleResult {
  code: number;
  message?: string;
  data?: { success?: boolean } | SysUser | SysRole;
}

/** 批量开通员工账号返回的单条账号信息（含初始密码，仅本次返回，不落库明文） */
export interface BatchEmployeeAccount {
  employeeId: number;
  name: string;
  employeeNo: string;
  username: string;
  initialPassword: string;
  role: string;
}

export interface BatchEmployeeAccountResult {
  code: number;
  message?: string;
  data?: {
    accounts: BatchEmployeeAccount[];
    skipped: number;
    total: number;
  };
}

export const systemApi = {
  // ---- 用户 ----
  listUsers(params: { page?: number; pageSize?: number; keyword?: string; roleId?: number } = {}): Promise<ListResult<SysUser>> {
    return request.get('/system/users', { params });
  },
  createUser(data: SysUserCreateDto): Promise<SimpleResult> {
    return request.post('/system/users', data);
  },
  updateUser(id: number, data: SysUserUpdateDto): Promise<SimpleResult> {
    return request.put(`/system/users/${id}`, data);
  },
  assignUserRoles(id: number, roleIds: number[]): Promise<SimpleResult> {
    return request.post(`/system/users/${id}/roles`, { roleIds });
  },
  // DELETE /system/users/:id
  deleteUser(id: number): Promise<SimpleResult> {
    return request.delete(`/system/users/${id}`);
  },
  /** 批量开通员工登录账号（登录名=姓名，重名加数字后缀；初始密码随机，首次登录强制改密） */
  batchCreateEmployeeAccounts(params: { employeeIds?: number[]; roleCode?: string; defaultPassword?: string } = {}): Promise<BatchEmployeeAccountResult> {
    return request.post('/system/users/batch-employee-accounts', params);
  },
  /** 导出初始账号清单（后端生成带水印 Excel，并写入导出审计日志） */
  exportEmployeeAccounts(accounts: Array<{ name: string; employeeNo: string; username: string; initialPassword: string; role?: string }>): Promise<Blob> {
    return request.post('/system/users/employee-accounts/export', { accounts }, { responseType: 'blob' });
  },
  // ---- 角色/权限 ----
  listRoles(): Promise<RoleListResult> {
    return request.get('/system/roles');
  },
  listPermissions(): Promise<PermissionListResult> {
    return request.get('/system/permissions');
  },
  createRole(data: SysRoleCreateDto): Promise<SimpleResult> {
    return request.post('/system/roles', data);
  },
  // PUT /system/roles/:id
  updateRole(id: number, data: SysRoleUpdateDto): Promise<SimpleResult> {
    return request.put(`/system/roles/${id}`, data);
  },
  // DELETE /system/roles/:id
  deleteRole(id: number): Promise<SimpleResult> {
    return request.delete(`/system/roles/${id}`);
  },
  assignRolePermissions(id: number, permissionIds: number[]): Promise<SimpleResult> {
    return request.post(`/system/roles/${id}/permissions`, { permissionIds });
  },
  // GET /system/departments
  listDepartments(includeDeleted = false): Promise<DepartmentListResult> {
    if (includeDeleted) {
      return request.get('/system/departments?includeDeleted=true');
    }
    return cachedGet('departments', () => request.get('/system/departments'));
  },
  createDepartment(data: { name: string; parentId?: number; managerId?: number; description?: string }): Promise<{ code: number; message?: string; data: SysDepartment }> {
    invalidateReferenceCache('departments');
    return request.post('/system/departments', data);
  },
  updateDepartment(id: number, data: { name?: string; parentId?: number | null; managerId?: number | null; description?: string; status?: string }): Promise<{ code: number; message?: string; data: SysDepartment }> {
    invalidateReferenceCache('departments');
    return request.put(`/system/departments/${id}`, data);
  },
  deleteDepartment(id: number): Promise<{ code: number; message?: string; data: { success: boolean } }> {
    invalidateReferenceCache('departments');
    return request.delete(`/system/departments/${id}`);
  },
  restoreDepartment(id: number): Promise<{ code: number; message?: string; data: { success: boolean } }> {
    invalidateReferenceCache('departments');
    return request.post(`/system/departments/${id}/restore`);
  },
  listPositions(): Promise<{ code: number; message?: string; data: SysPosition[] }> {
    return cachedGet('positions', () => request.get('/system/positions'));
  },
  createPosition(data: { name: string }): Promise<{ code: number; message?: string; data: SysPosition }> {
    invalidateReferenceCache('positions');
    return request.post('/system/positions', data);
  },
  updatePosition(id: number, data: { name: string }): Promise<{ code: number; message?: string; data: SysPosition }> {
    invalidateReferenceCache('positions');
    return request.put(`/system/positions/${id}`, data);
  },
  deletePosition(id: number): Promise<{ code: number; message?: string; data: { success: boolean } }> {
    invalidateReferenceCache('positions');
    return request.delete(`/system/positions/${id}`);
  },
  // ---- 操作日志 ----
  listLogs(params: {
    page?: number;
    pageSize?: number;
    module?: string;
    action?: string;
    status?: string;
    keyword?: string;
    ip?: string;
    userId?: number;
    startDate?: string;
    endDate?: string;
  } = {}): Promise<ListResult<OperationLog>> {
    return request.get('/system/logs', { params });
  },
  /** 日志里出现过的模块名（后端 distinct），用于筛选下拉 */
  listLogModules(): Promise<{ code: number; message?: string; data: string[] }> {
    return request.get('/system/logs/modules');
  },
  /** 某个模块下出现过的动作名，用于筛选下拉 */
  listLogActions(module?: string): Promise<{ code: number; message?: string; data: string[] }> {
    return request.get('/system/logs/actions', { params: module ? { module } : {} });
  },
};

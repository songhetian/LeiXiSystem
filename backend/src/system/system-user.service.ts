import { Injectable, NotFoundException, ConflictException, BadRequestException, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis/redis.service';
import { PermissionCacheService } from '../common/permission-cache.service';
import { DataScopeService } from '../common/data-scope.service';
import { LocalFallbackStore } from '../common/local-fallback-store';
import { SettingsService } from '../settings/settings.service';
import { validatePasswordStrength, PasswordStrengthLevel } from '../common/password-strength.util';
import { ERROR_CODES } from '../common/error-codes';
import { generateAutoCode } from '../common/code-gen.util';
import { generateUniqueEmployeeNo } from '../common/employee-no.util';
import { randomBytes } from 'crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcrypt from 'bcryptjs';
import * as ExcelJS from 'exceljs';
import { applyExcelWatermark } from '../common/export-watermark.util';

const DEPT_CACHE_KEY = 'sys:departments';
const DEPT_CACHE_TTL = 30 * 60;
const PASSWORD_STRENGTH_SETTING_KEY = 'password_strength_level';
// 默认档为 weak：快速登记工具批量开户统一使用初始密码 123456（用户明确要求）。
// 线上库已显式写入 password_strength_level=weak；此处保证新装环境/设置被删时口径一致。
const DEFAULT_PASSWORD_STRENGTH_LEVEL: PasswordStrengthLevel = 'weak';
// 与 AuthService 的 REVOKED_SESSION / sessionKey / JWT_EXPIRES_IN_SECONDS 对齐：
// 写入与任何 JWT 都不相等的哨兵值，JwtAuthGuard 的会话比对立即拒绝旧 token。
const REVOKED_SESSION = '__revoked__';
const SESSION_KEY_PREFIX = 'user:session:';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class SystemUserService {
  private readonly logger = new Logger(SystemUserService.name);

  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private settingsService: SettingsService,
    private permCache: PermissionCacheService,
    private dataScope: DataScopeService,
    @Optional() private readonly local?: LocalFallbackStore,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async listUsers(params: {
    keyword?: string;
    roleId?: number;
    page: number;
    pageSize: number;
  }) {
    const { keyword, roleId, page, pageSize } = params;
    const where: any = { deletedAt: null };
    if (keyword) {
      where.OR = [
        { username: { contains: keyword } },
        { realName: { contains: keyword } },
      ];
    }
    if (roleId) {
      where.roles = { some: { roleId } };
    }

    const [list, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: {
          roles: { include: { role: { select: { id: true, code: true, name: true } } } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);

    const formatted = list.map((u) => ({
      id: u.id,
      username: u.username,
      name: u.realName,
      status: u.status,
      createdAt: u.createdAt,
      roles: u.roles.map((ur) => ur.role),
    }));
    return { list: formatted, total, page, pageSize };
  }

  async createUser(params: {
    username: string;
    password: string;
    name: string;
    roleIds?: number[];
    departmentId: number;
    positionId?: number;
    status?: string;
  }) {
    const existing = await this.prisma.user.findUnique({
      where: { username: params.username },
    });
    if (existing) {
      throw new ConflictException({ code: ERROR_CODES.SYSTEM_USER_DUPLICATE, message: '用户名已存在' });
    }
    await this.validatePassword(params.password, params.username);

    // 所有用户都是员工：校验部门/岗位存在，作为员工档案的归属
    const department = await this.prisma.department.findUnique({
      where: { id: params.departmentId, deletedAt: null },
    });
    if (!department) {
      throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '部门不存在' });
    }
    let position = null;
    if (params.positionId != null) {
      position = await this.prisma.position.findUnique({
        where: { id: params.positionId },
      });
      if (!position) {
        throw new NotFoundException({ code: ERROR_CODES.POSITION_NOT_FOUND, message: '岗位不存在' });
      }
    }

    const passwordHash = await bcrypt.hash(params.password, 10);

    // 角色 ID 先去重并校验存在：无效 ID 直接拒绝，避免事务内触发外键错误返回 500
    const uniqueRoleIds = Array.from(new Set(params.roleIds ?? []));
    if (uniqueRoleIds.length > 0) {
      const existingRoles = await this.prisma.role.findMany({
        where: { id: { in: uniqueRoleIds } },
        select: { id: true },
      });
      if (existingRoles.length !== uniqueRoleIds.length) {
        throw new NotFoundException({ code: ERROR_CODES.SYSTEM_ROLE_NOT_FOUND, message: '角色不存在' });
      }
    }

    // 用户 + 员工档案在同一事务中创建，保证“每个账号都绑定员工档案”这一不变量
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          username: params.username,
          passwordHash,
          realName: params.name,
          // User.status 数据库默认值 pending 并非「启用」，未显式写入会导致
          // 新建账号在列表显示为「停用」且无法登录，故默认置为 active。
          status: params.status || 'active',
          roles: uniqueRoleIds.length
            ? { create: uniqueRoleIds.map((roleId) => ({ roleId })) }
            : undefined,
        },
        include: { roles: { include: { role: true } } },
      });
      const employeeNo = await generateUniqueEmployeeNo(async (no) => {
        const exists = await tx.employee.findUnique({ where: { employeeNo: no }, select: { id: true } });
        return !!exists;
      });
      await tx.employee.create({
        data: {
          employeeNo,
          name: params.name,
          departmentId: params.departmentId,
          positionId: params.positionId ?? null,
          hireDate: new Date(),
          status: 'active',
          userId: created.id,
        },
      });
      return created;
    });

    return {
      id: user.id,
      username: user.username,
      name: user.realName,
      status: user.status,
      roles: user.roles.map((ur) => ur.role),
    };
  }

  /** 随机初始密码：大小写字母 + 数字，10 位，避免弱口令 */
  private generateInitialPassword(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = randomBytes(10);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  }

  /**
   * 批量开通员工登录账号：
   * - 登录名=员工姓名；重名自动加数字后缀（于虹玉1、于虹玉2）
   * - 同时支持随机工号登录（AuthService 按工号反查）
   * - 初始随机密码，首次登录强制改密
   * - 默认绑定 staff 角色；已绑定账号的员工跳过
   */
  async batchCreateEmployeeAccounts(params: {
    employeeIds?: number[];
    roleCode?: string;
    defaultPassword?: string;
  }) {
    const role = await this.prisma.role.findUnique({
      where: { code: params.roleCode || 'staff' },
      select: { id: true, code: true, name: true },
    });
    if (!role) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_ROLE_NOT_FOUND, message: '默认角色不存在' });
    }
    const employees = await this.prisma.employee.findMany({
      where: {
        status: 'active',
        ...(params.employeeIds?.length ? { id: { in: params.employeeIds } } : {}),
      },
      orderBy: { id: 'asc' },
      select: { id: true, name: true, employeeNo: true, userId: true, departmentId: true },
    });
    const pending = employees.filter((e) => !e.userId);
    if (!pending.length) {
      return { accounts: [], skipped: employees.length, total: 0 };
    }

    // 先统计本批次重名：重名统一加数字后缀，避免第一个人占用裸姓名导致后续冲突
    const nameCount = new Map<string, number>();
    for (const e of pending) nameCount.set(e.name, (nameCount.get(e.name) ?? 0) + 1);
    const existingUsers = await this.prisma.user.findMany({ select: { username: true } });
    const used = new Set(existingUsers.map((u) => u.username));
    const nameSeq = new Map<string, number>();

    const accounts: Array<{
      employeeId: number;
      name: string;
      employeeNo: string;
      username: string;
      initialPassword: string;
      role: string;
    }> = [];
    let skipped = employees.length - pending.length;

    const prepared: Array<{
      employeeId: number;
      name: string;
      employeeNo: string;
      username: string;
      initialPassword: string;
    }> = [];
    for (const emp of pending) {
      const dup = (nameCount.get(emp.name) ?? 0) > 1;
      let username = emp.name;
      if (dup) {
        const seq = (nameSeq.get(emp.name) ?? 0) + 1;
        nameSeq.set(emp.name, seq);
        username = `${emp.name}${seq}`;
      }
      // 兜底：与已有账号或其他员工撞名时追加数字
      if (used.has(username)) {
        let n = 1;
        const base = username;
        while (used.has(`${base}${n}`)) n++;
        username = `${base}${n}`;
      }
      used.add(username);
      prepared.push({
        employeeId: emp.id,
        name: emp.name,
        employeeNo: emp.employeeNo,
        username,
        initialPassword: params.defaultPassword || this.generateInitialPassword(),
      });
    }

    // bcrypt 是 CPU 密集操作：并发加密（限流 5），避免 150 人串行加密等待
    const hashed = await this.mapWithConcurrency(prepared, 5, async (p) => ({
      ...p,
      passwordHash: await bcrypt.hash(p.initialPassword, 10),
    }));
    if (!hashed.length) {
      return { accounts, skipped, total: 0 };
    }

    try {
      const now = new Date();
      const created = await this.prisma.$transaction(async (tx) => {
        // 一次 createMany 批量建用户，再批量建角色关联，最后用 CASE 批量回写员工 userId
        await tx.user.createMany({
          data: hashed.map((p) => ({
            username: p.username,
            passwordHash: p.passwordHash,
            realName: p.name,
            status: 'active',
            mustChangePassword: true,
            createdAt: now,
            updatedAt: now,
          })),
          skipDuplicates: true,
        });
        const users = await tx.user.findMany({
          where: { username: { in: hashed.map((p) => p.username) } },
          select: { id: true, username: true },
        });
        const userIdByName = new Map<string, number>(
          (users ?? []).map((u: any) => [u.username, u.id]),
        );
        const linked = hashed.filter((p) => userIdByName.has(p.username));
        if (linked.length > 0) {
          await tx.userRole.createMany({
            data: linked.map((p) => ({
              userId: userIdByName.get(p.username)!,
              roleId: role.id,
            })),
            skipDuplicates: true,
          });
          const cases = linked.map(() => 'WHEN ? THEN ?').join(' ');
          const caseParams: any[] = [];
          for (const p of linked) {
            caseParams.push(p.employeeId, userIdByName.get(p.username)!);
          }
          const ids = linked.map((p) => p.employeeId);
          await tx.$executeRawUnsafe(
            `UPDATE employees SET user_id = CASE id ${cases} END, updated_at = NOW(3) WHERE id IN (${ids
              .map(() => '?')
              .join(',')})`,
            ...caseParams,
            ...ids,
          );
        }
        return linked.map((p) => ({
          employeeId: p.employeeId,
          name: p.name,
          employeeNo: p.employeeNo,
          username: p.username,
          initialPassword: p.initialPassword,
          role: role.code,
        }));
      });
      accounts.push(...created);
      skipped += hashed.length - created.length;
    } catch (e: any) {
      // 批量事务失败时整批回滚：如实把本批全部计入 skipped，不静默丢账号
      this.logger.warn(`批量开通员工账号失败（${hashed.length} 人）: ${e?.message}`);
      skipped += hashed.length;
    }
    return { accounts, skipped, total: accounts.length };
  }

  /** 限流并发映射，保持结果顺序 */
  private async mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let index = 0;
    const run = async () => {
      while (index < items.length) {
        const current = index++;
        results[current] = await worker(items[current]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
    return results;
  }

  /**
   * 导出批量开通的初始账号清单（Excel，带导出水印）。
   * 初始密码仅存在于本次导出文件，不落库明文；导出动作由控制器写操作审计日志。
   */
  async exportEmployeeAccounts(
    operatorId: number,
    accounts: Array<{
      name: string;
      employeeNo: string;
      username: string;
      initialPassword: string;
      role?: string;
    }>,
  ): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('员工账号清单');
    sheet.columns = [
      { header: '序号', key: 'seq', width: 8 },
      { header: '姓名', key: 'name', width: 14 },
      { header: '工号', key: 'employeeNo', width: 14 },
      { header: '登录名', key: 'username', width: 16 },
      { header: '初始密码', key: 'initialPassword', width: 18 },
      { header: '角色', key: 'role', width: 12 },
      { header: '首次登录需改密', key: 'mustChange', width: 16 },
    ];
    accounts.forEach((a, index) => {
      sheet.addRow({
        seq: index + 1,
        name: a.name,
        employeeNo: a.employeeNo,
        username: a.username,
        initialPassword: a.initialPassword,
        role: a.role ?? '',
        mustChange: '是',
      });
    });
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];

    const exporter = await this.prisma.user.findUnique({
      where: { id: operatorId },
      select: {
        realName: true,
        username: true,
        employees: { select: { employeeNo: true }, take: 1 },
      },
    });
    applyExcelWatermark(workbook, {
      exporterName: exporter?.realName || exporter?.username || `用户${operatorId}`,
      exporterEmployeeNo: exporter?.employees?.[0]?.employeeNo ?? null,
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer as any);
  }

  async updateUser(id: number, params: {
    name?: string;
    status?: string;
    password?: string;
  }) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_USER_NOT_FOUND, message: '用户不存在' });
    }
    const data: any = { realName: params.name, status: params.status };
    if (params.password) {
      await this.validatePassword(params.password, user.username);
      data.passwordHash = await bcrypt.hash(params.password, 10);
      // 管理员重置密码后，下次登录必须修改初始密码
      data.mustChangePassword = true;
    }
    const updated = await this.prisma.user.update({ where: { id }, data });
    // 停用/启用或改密后必须让在线会话立即重新回源校验，否则停用不生效
    await this.permCache.invalidateUser(id);
    // 仅清权限缓存不够：不带 @RequirePermission 的自助接口会绕过权限守卫，
    // 旧 token 仍可访问到过期；停用或管理员重置密码必须直接撤销在线会话。
    const disabled = params.status !== undefined && params.status !== 'active';
    if (disabled || params.password) {
      await this.revokeUserSessions(
        id,
        params.password ? '管理员已重置您的密码，请重新登录' : '您的账号已被停用',
      );
    }
    return updated;
  }

  /**
   * 撤销用户在线会话：写入与任何 JWT 都不相等的哨兵值（Redis + 进程内镜像），
   * 让 JwtAuthGuard 的会话比对立即拒绝旧 token，并推送 kicked_out 断开 WS 连接。
   */
  private async revokeUserSessions(userId: number, message: string) {
    const key = `${SESSION_KEY_PREFIX}${userId}`;
    const versionKey = `auth:session-version:${userId}`;
    const version = String(Date.now());
    if (this.redis.isAvailable()) {
      await this.redis.set(key, REVOKED_SESSION, SESSION_TTL_SECONDS);
      await this.redis.set(versionKey, version, SESSION_TTL_SECONDS);
    }
    // 进程内镜像：Redis 故障时同样立即踢掉旧 token（与 AuthService.changePassword 一致）
    this.local?.set(key, REVOKED_SESSION, SESSION_TTL_SECONDS);
    this.local?.set(versionKey, version, SESSION_TTL_SECONDS);
    this.eventEmitter?.emit('auth.session_replaced', { userId, message });
  }

  async assignRoles(userId: number, roleIds: number[]) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_USER_NOT_FOUND, message: '用户不存在' });
    }
    // 先校验角色存在并去重：否则无效/重复 ID 会让「先清空再创建」的外键/主键失败，
    // 用户原有角色被清空且接口报 500。
    const uniqueRoleIds = Array.from(new Set(roleIds));
    if (uniqueRoleIds.length > 0) {
      const existingRoles = await this.prisma.role.findMany({
        where: { id: { in: uniqueRoleIds } },
        select: { id: true },
      });
      if (existingRoles.length !== uniqueRoleIds.length) {
        throw new NotFoundException({ code: ERROR_CODES.SYSTEM_ROLE_NOT_FOUND, message: '角色不存在' });
      }
    }
    // 清旧 + 建新在同一事务内，避免中途失败留下「没有任何角色」的中间态
    await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId } });
      if (uniqueRoleIds.length > 0) {
        await tx.userRole.createMany({
          data: uniqueRoleIds.map((roleId) => ({ userId, roleId })),
        });
      }
    });
    await this.permCache.invalidateUser(userId);
    // 角色决定「可见部门范围」（admin/hr=全量、manager=本部门+子部门），
    // 改角色后不清数据范围缓存会让降权用户 5 分钟内仍可见原范围数据。
    await this.dataScope.invalidateCache(userId);
    return { success: true };
  }

  /**
   * 部门负责人变化会影响其「可见部门范围」（ADR-0010：manager 可见负责部门及子部门）。
   * 入参为员工 ID（department.managerId 引用的是员工），需换算成账号 ID 后再失效缓存。
   */
  private async invalidateDataScopeForEmployees(employeeIds: Array<number | null | undefined>) {
    const ids = [...new Set(employeeIds.filter((v): v is number => typeof v === 'number'))];
    if (ids.length === 0) return;
    const employees = await this.prisma.employee.findMany({
      where: { id: { in: ids } },
      select: { userId: true },
    });
    for (const emp of employees) {
      if (emp.userId) await this.dataScope.invalidateCache(emp.userId);
    }
  }

  async listRoles() {
    return this.prisma.role.findMany({
      include: {
        permissions: { include: { permission: true } },
      },
      orderBy: { id: 'asc' },
    });
  }

  async listPermissions() {
    return this.prisma.permission.findMany({
      orderBy: [{ module: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * 新建角色。编码可留空，由后端自动生成（前缀 ROLE + 时间戳 + 随机），避免手填英文编码。
   * 注意：系统预置角色（admin/employee 等）由种子脚本按固定编码写入，不受此处影响。
   */
  async createRole(params: { code?: string; name: string; description?: string }) {
    const code = params.code || generateAutoCode('ROLE');
    if (params.code) {
      const existing = await this.prisma.role.findUnique({ where: { code } });
      if (existing) {
        throw new ConflictException({ code: ERROR_CODES.SYSTEM_ROLE_DUPLICATE, message: '角色编码已存在' });
      }
    }
    return this.prisma.role.create({ data: { ...params, code } });
  }

  async assignPermissions(roleId: number, permissionIds: number[]) {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_ROLE_NOT_FOUND, message: '角色不存在' });
    }
    // 先校验权限存在并去重：避免「先清空再创建」因无效/重复 ID 失败把角色原有权限清空
    const uniquePermissionIds = Array.from(new Set(permissionIds));
    if (uniquePermissionIds.length > 0) {
      const existingPermissions = await this.prisma.permission.findMany({
        where: { id: { in: uniquePermissionIds } },
        select: { id: true },
      });
      if (existingPermissions.length !== uniquePermissionIds.length) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '包含不存在的权限' });
      }
    }
    // 清旧 + 建新在同一事务内，任何一步失败都不会留下「没有任何权限」的中间态
    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId } });
      if (uniquePermissionIds.length > 0) {
        await tx.rolePermission.createMany({
          data: uniquePermissionIds.map((permissionId) => ({ roleId, permissionId })),
        });
      }
    });
    const userRoles = await this.prisma.userRole.findMany({
      where: { roleId },
      select: { userId: true },
    });
    for (const ur of userRoles) {
      await this.permCache.invalidateUser(ur.userId);
    }
    return { success: true };
  }

  async deleteUser(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id, deletedAt: null } });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_USER_NOT_FOUND, message: '用户不存在' });
    }
    if (user.username === 'admin') {
      throw new ConflictException({ code: ERROR_CODES.SYSTEM_USER_ADMIN_PROTECTED, message: '不能删除管理员账户' });
    }
    await this.prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.permCache.invalidateUser(id);
    // 删除后旧 token 必须立即失效（自助接口不经过权限守卫）
    await this.revokeUserSessions(id, '您的账号已被删除');
    return { success: true };
  }

  async restoreUser(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_USER_NOT_FOUND, message: '用户不存在' });
    }
    if (!user.deletedAt) {
      throw new ConflictException({ code: ERROR_CODES.SYSTEM_USER_NOT_DELETED, message: '用户未被删除，不可恢复' });
    }
    await this.prisma.user.update({ where: { id }, data: { deletedAt: null } });
    await this.permCache.invalidateUser(id);
    return { success: true };
  }

  async updateRole(id: number, params: { name?: string; description?: string }) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_ROLE_NOT_FOUND, message: '角色不存在' });
    }
    return this.prisma.role.update({
      where: { id },
      data: { name: params.name, description: params.description },
    });
  }

  async deleteRole(id: number) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) {
      throw new NotFoundException({ code: ERROR_CODES.SYSTEM_ROLE_NOT_FOUND, message: '角色不存在' });
    }
    if (role.code === 'admin') {
      throw new ConflictException({ code: ERROR_CODES.SYSTEM_ROLE_ADMIN_PROTECTED, message: '不能删除管理员角色' });
    }
    // 先找出所有拥有该角色的用户，清除权限缓存
    const userRoles = await this.prisma.userRole.findMany({
      where: { roleId: id },
      select: { userId: true },
    });
    for (const ur of userRoles) {
      await this.permCache.invalidateUser(ur.userId);
      await this.dataScope.invalidateCache(ur.userId);
    }
    await this.prisma.rolePermission.deleteMany({ where: { roleId: id } });
    await this.prisma.userRole.deleteMany({ where: { roleId: id } });
    await this.prisma.role.delete({ where: { id } });
    return { success: true };
  }

  async listDepartments(includeDeleted = false) {
    const cacheKey = includeDeleted ? 'sys:departments:recycle' : DEPT_CACHE_KEY;
    if (this.redis.isAvailable()) {
      const cached = await this.redis.get(cacheKey);
      if (cached) {
        try {
          return JSON.parse(cached);
        } catch (err) {
          this.logger.warn(`department cache parse failed (key=${cacheKey}): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    const data = await this.prisma.department.findMany({
      where: includeDeleted ? {} : { deletedAt: null },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        name: true,
        parentId: true,
        managerId: true,
        description: true,
        status: true,
        createdAt: true,
        deletedAt: true,
        manager: { select: { id: true, name: true, employeeNo: true } },
        _count: { select: { employees: { where: { status: 'active' } } } },
      },
    });
    const result = data.map((d) => ({
      id: d.id,
      name: d.name,
      parentId: d.parentId,
      managerId: d.managerId,
      description: d.description,
      status: d.status,
      createdAt: d.createdAt,
      deletedAt: d.deletedAt,
      manager: d.manager,
      employeeCount: d._count.employees,
    }));
    if (this.redis.isAvailable()) {
      await this.redis.set(cacheKey, JSON.stringify(result), DEPT_CACHE_TTL);
    }
    return result;
  }

  async createDepartment(dto: { name: string; parentId?: number; managerId?: number; description?: string; status?: string }) {
    const exists = await this.prisma.department.findFirst({ where: { name: dto.name, deletedAt: null } });
    if (exists) throw new ConflictException({ code: ERROR_CODES.DEPARTMENT_NAME_EXISTS, message: '部门名称已存在' });
    if (dto.parentId) {
      const parent = await this.prisma.department.findUnique({ where: { id: dto.parentId, deletedAt: null } });
      if (!parent) throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '父部门不存在' });
    }
    if (dto.managerId) {
      const emp = await this.prisma.employee.findUnique({ where: { id: dto.managerId } });
      if (!emp) throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_LEADER_NOT_FOUND, message: '负责人不存在' });
    }
    const result = await this.prisma.department.create({
      data: {
        name: dto.name,
        parentId: dto.parentId,
        managerId: dto.managerId,
        description: dto.description,
        status: dto.status || 'active',
      },
      select: { id: true, name: true, parentId: true, managerId: true, description: true, status: true },
    });
    if (this.redis.isAvailable()) {
      await this.redis.del(DEPT_CACHE_KEY);
    }
    // 新任负责人立即获得该部门及子部门的可见范围，无需等待 5 分钟缓存过期
    await this.invalidateDataScopeForEmployees([dto.managerId]);
    return result;
  }

  async updateDepartment(id: number, dto: { name?: string; parentId?: number | null; managerId?: number | null; description?: string; status?: string }) {
    const dept = await this.prisma.department.findUnique({ where: { id, deletedAt: null } });
    if (!dept) throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '部门不存在' });
    if (dto.name && dto.name !== dept.name) {
      const exists = await this.prisma.department.findFirst({ where: { name: dto.name, deletedAt: null } });
      if (exists) throw new ConflictException({ code: ERROR_CODES.DEPARTMENT_NAME_EXISTS, message: '部门名称已存在' });
    }
    if (dto.parentId !== undefined && dto.parentId === id) {
      throw new ConflictException({ code: ERROR_CODES.DEPARTMENT_SELF_PARENT, message: '不能将自己设为父部门' });
    }
    if (dto.managerId !== undefined && dto.managerId !== null) {
      const emp = await this.prisma.employee.findUnique({ where: { id: dto.managerId } });
      if (!emp) throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_LEADER_NOT_FOUND, message: '负责人不存在' });
    }
    const result = await this.prisma.department.update({
      where: { id },
      data: {
        name: dto.name,
        parentId: dto.parentId,
        managerId: dto.managerId,
        description: dto.description,
        status: dto.status,
      },
      select: { id: true, name: true, parentId: true, managerId: true, description: true, status: true },
    });
    if (this.redis.isAvailable()) {
      await this.redis.del(DEPT_CACHE_KEY);
      await this.redis.del('sys:departments:recycle');
    }
    // 换负责人：原负责人失去该部门范围、新负责人获得，两者缓存都要失效
    if (dto.managerId !== undefined && dto.managerId !== dept.managerId) {
      await this.invalidateDataScopeForEmployees([dept.managerId, dto.managerId]);
    }
    return result;
  }

  async deleteDepartment(id: number) {
    const dept = await this.prisma.department.findUnique({ where: { id, deletedAt: null } });
    if (!dept) throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '部门不存在' });
    const children = await this.prisma.department.count({ where: { parentId: id, deletedAt: null } });
    if (children > 0) throw new ConflictException({ code: ERROR_CODES.DEPARTMENT_HAS_CHILDREN, message: '该部门下有子部门，不能删除' });
    const empCount = await this.prisma.employee.count({ where: { departmentId: id, status: 'active' } });
    if (empCount > 0) throw new ConflictException({ code: ERROR_CODES.DEPARTMENT_HAS_EMPLOYEES, message: '该部门下有在职员工，不能删除' });
    await this.prisma.department.update({ where: { id }, data: { deletedAt: new Date() } });
    if (this.redis.isAvailable()) {
      await this.redis.del(DEPT_CACHE_KEY);
      await this.redis.del('sys:departments:recycle');
    }
    // 部门被移入回收站后不应再作为负责人的可见范围
    await this.invalidateDataScopeForEmployees([dept.managerId]);
    return { success: true };
  }

  async restoreDepartment(id: number) {
    const dept = await this.prisma.department.findUnique({ where: { id } });
    if (!dept) throw new NotFoundException({ code: ERROR_CODES.DEPARTMENT_NOT_FOUND, message: '部门不存在' });
    if (!dept.deletedAt) {
      throw new ConflictException({ code: ERROR_CODES.DEPARTMENT_NOT_DELETED, message: '部门未被删除，不可恢复' });
    }
    await this.prisma.department.update({ where: { id }, data: { deletedAt: null } });
    if (this.redis.isAvailable()) {
      await this.redis.del(DEPT_CACHE_KEY);
      await this.redis.del('sys:departments:recycle');
    }
    // 恢复部门后负责人重新获得该部门可见范围
    await this.invalidateDataScopeForEmployees([dept.managerId]);
    return { success: true };
  }

  async listPositions() {
    const rows = await this.prisma.position.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, name: true, _count: { select: { employees: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      employeeCount: row._count.employees,
    }));
  }

  async createPosition(dto: { name: string }) {
    const exists = await this.prisma.position.findFirst({ where: { name: dto.name } });
    if (exists) throw new ConflictException({ code: ERROR_CODES.POSITION_NAME_EXISTS, message: '岗位名称已存在' });
    return this.prisma.position.create({
      data: { name: dto.name },
      select: { id: true, name: true },
    });
  }

  async updatePosition(id: number, dto: { name: string }) {
    const pos = await this.prisma.position.findUnique({ where: { id } });
    if (!pos) throw new NotFoundException({ code: ERROR_CODES.POSITION_NOT_FOUND, message: '岗位不存在' });
    if (dto.name !== pos.name) {
      const exists = await this.prisma.position.findFirst({ where: { name: dto.name } });
      if (exists) throw new ConflictException({ code: ERROR_CODES.POSITION_NAME_EXISTS, message: '岗位名称已存在' });
    }
    return this.prisma.position.update({
      where: { id },
      data: { name: dto.name },
      select: { id: true, name: true },
    });
  }

  async deletePosition(id: number) {
    const pos = await this.prisma.position.findUnique({ where: { id } });
    if (!pos) throw new NotFoundException({ code: ERROR_CODES.POSITION_NOT_FOUND, message: '岗位不存在' });
    const empCount = await this.prisma.employee.count({ where: { positionId: id } });
    if (empCount > 0) throw new ConflictException({ code: ERROR_CODES.POSITION_IN_USE, message: '该岗位下有员工，不能删除' });
    await this.prisma.position.delete({ where: { id } });
    return { success: true };
  }

  private async getPasswordStrengthLevel(): Promise<PasswordStrengthLevel> {
    try {
      const setting = await this.settingsService.get(PASSWORD_STRENGTH_SETTING_KEY);
      const value = setting.value;
      if (['weak', 'medium', 'strong'].includes(value)) {
        return value as PasswordStrengthLevel;
      }
      return DEFAULT_PASSWORD_STRENGTH_LEVEL;
    } catch {
      return DEFAULT_PASSWORD_STRENGTH_LEVEL;
    }
  }

  private async validatePassword(password: string, username?: string): Promise<void> {
    const level = await this.getPasswordStrengthLevel();
    const result = validatePasswordStrength(password, { level, username });
    if (!result.valid) {
      throw new BadRequestException({
        code: ERROR_CODES.SYSTEM_USER_PASSWORD_WEAK,
        message: result.errors.join('；'),
      });
    }
  }
}

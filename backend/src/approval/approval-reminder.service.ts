import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationClientInterface } from '../notification/notification-client.interface';
import { SettingsService } from '../settings/settings.service';
import { beijingNow, beijingDateRangeFilter } from '../common/date.util';
import { DistributedLockService } from '../common/distributed-lock.service';
import { runWithCronLock } from '../common/cron-lock';

@Injectable()
export class ApprovalReminderService {
  private readonly logger = new Logger(ApprovalReminderService.name);
  private readonly DEFAULT_OVERDUE_DAYS = 3;
  private readonly SETTING_KEY = 'approval.overdue_days';
  private readonly NOTIFICATION_TYPE = 'approval_overdue';

  constructor(
    private prisma: PrismaService,
    @Inject('NOTIFICATION_CLIENT') private notificationService: NotificationClientInterface,
    private settingsService: SettingsService,
    @Optional() private readonly lockService?: DistributedLockService,
  ) {}

  // 提醒语义是「上班后不久」：按北京时间 09:00 触发，避免容器 TZ=UTC 时错位到北京 17:00
  @Cron('0 9 * * *', { timeZone: 'Asia/Shanghai' })
  async handleCron() {
    await runWithCronLock(this.lockService, 'cron:approval-reminder', this.logger, async () => {
      this.logger.log('开始执行审批超时提醒定时任务');
      try {
        const result = await this.checkOverdueAndNotify();
        this.logger.log(
          '审批超时提醒执行完成：共 ' + result.instanceCount + ' 条超时审批，提醒了 ' + result.remindedCount + ' 位审批人',
        );
      } catch (err) {
        this.logger.error(
          '审批超时提醒执行失败：' + (err instanceof Error ? err.message : String(err)),
        );
      }
    });
  }

  async checkOverdueAndNotify(): Promise<{
    instanceCount: number;
    remindedCount: number;
  }> {
    const overdueDays = await this.getOverdueDays();
    const cutoffDate = new Date(Date.now() - overdueDays * 24 * 60 * 60 * 1000);

    const instances = await this.prisma.approvalInstance.findMany({
      where: {
        status: 'pending',
        createdAt: { lte: cutoffDate },
      },
      include: {
        records: {
          where: { status: 'pending' },
          include: { node: true },
        },
      },
    });

    if (instances.length === 0) {
      return { instanceCount: 0, remindedCount: 0 };
    }

    const approverInstancesMap = new Map<number, Array<{ id: number; title: string }>>();
    let totalInstancePairs = 0;
    // 同一轮提醒内缓存审批人解析结果，避免 N 条超时审批重复查角色/审批组/部门负责人（N+1）
    const approverCaches = {
      role: new Map<string, number[]>(),
      group: new Map<number, number[]>(),
      departmentManager: new Map<number, number | null>(),
    };

    for (const instance of instances) {
      const currentRecord = instance.records.find(
        (r) => r.nodeKey === instance.currentNodeKey && r.status === 'pending',
      );
      if (!currentRecord) continue;

      const approverIds = await this.getApproverIdsForNode(
        currentRecord.node,
        {
          applicantId: instance.applicantId,
          applicantDepartmentId: instance.departmentId,
        },
        approverCaches,
      );
      for (const userId of approverIds) {
        if (!approverInstancesMap.has(userId)) {
          approverInstancesMap.set(userId, []);
        }
        approverInstancesMap.get(userId)!.push({
          id: instance.id,
          title: instance.title,
        });
        totalInstancePairs++;
      }
    }

    let remindedCount = 0;
    const { start: todayStart, end: todayEnd } = this.getTodayRange();

    // 一次查出本轮涉及的审批人今天是否已提醒过，替代逐用户 notification.count（N+1）
    const targetUserIds = [...approverInstancesMap.keys()];
    const notifiedRows = targetUserIds.length
      ? await this.prisma.notification.findMany({
          where: {
            userId: { in: targetUserIds },
            type: this.NOTIFICATION_TYPE,
            createdAt: { gte: todayStart, lt: todayEnd },
          },
          select: { userId: true },
        })
      : [];
    const notifiedUserIds = new Set<number>(notifiedRows.map((row: any) => row.userId));

    const pendingNotifications: Array<{
      userId: number;
      title: string;
      content: string;
      type: string;
      relatedType: string;
    }> = [];
    for (const [userId, userInstances] of approverInstancesMap.entries()) {
      if (notifiedUserIds.has(userId)) {
        continue;
      }

      const count = userInstances.length;
      const displayTitles = userInstances.slice(0, 5).map((i) => i.title);
      const moreCount = count - displayTitles.length;

      let content = '';
      if (moreCount > 0) {
        content = displayTitles.join('、') + '...等 ' + count + ' 条审批已超时，请及时处理';
      } else {
        content = displayTitles.join('、') + ' 已超时，请及时处理';
      }

      pendingNotifications.push({
        userId,
        title: '您有 ' + count + ' 条审批已超时',
        content,
        type: this.NOTIFICATION_TYPE,
        relatedType: 'approval_overdue',
      });
    }

    if (pendingNotifications.length > 0) {
      // 个性化内容逐人不同，但落库可一次批量 createMany，替代逐人 create
      const result = await this.notificationService.createManyPersonalized(pendingNotifications);
      remindedCount += result?.count ?? pendingNotifications.length;
    }

    return {
      instanceCount: totalInstancePairs,
      remindedCount,
    };
  }

  private async getOverdueDays(): Promise<number> {
    try {
      const setting = await this.settingsService.get(this.SETTING_KEY);
      const days = parseInt(setting.value, 10);
      if (!isNaN(days) && days > 0) {
        return days;
      }
      return this.DEFAULT_OVERDUE_DAYS;
    } catch {
      return this.DEFAULT_OVERDUE_DAYS;
    }
  }

  /**
   * 解析当前节点应提醒的审批人。
   *
   * role/group 型节点与实例无关；department_manager/initiator 型节点依赖实例
   * 上下文（申请部门、申请人），必须传入 ctx，否则这类节点永远收不到超时提醒。
   * 与 approval.service#notifyApproversForNode 保持同一套口径。
   */
  private async getApproverIdsForNode(
    node: {
      type: string;
      roleCode?: string | null;
      approvalGroupId?: number | null;
      userId?: number | null;
    },
    ctx: { applicantId?: number | null; applicantDepartmentId?: number | null } = {},
    caches?: {
      role: Map<string, number[]>;
      group: Map<number, number[]>;
      departmentManager: Map<number, number | null>;
    },
  ): Promise<number[]> {
    if (node.type === 'role' && node.roleCode) {
      const cached = caches?.role.get(node.roleCode);
      if (cached) return cached;
      const userRoles = await this.prisma.userRole.findMany({
        where: { role: { code: node.roleCode } },
        select: { userId: true },
      });
      const ids = userRoles.map((ur) => ur.userId);
      caches?.role.set(node.roleCode, ids);
      return ids;
    }

    if (node.type === 'user' && node.userId) {
      return [node.userId];
    }

    if (node.type === 'group' && node.approvalGroupId) {
      const cached = caches?.group.get(node.approvalGroupId);
      if (cached) return cached;
      const members = await this.prisma.approvalGroupMember.findMany({
        where: { groupId: node.approvalGroupId },
        select: { userId: true },
      });
      const ids = members.map((m) => m.userId);
      caches?.group.set(node.approvalGroupId, ids);
      return ids;
    }

    if (node.type === 'department_manager') {
      const deptId = ctx.applicantDepartmentId;
      if (deptId !== undefined && deptId !== null && caches?.departmentManager.has(deptId)) {
        const cachedManager = caches.departmentManager.get(deptId);
        return cachedManager === null || cachedManager === undefined ? [] : [cachedManager];
      }
      const managerUserId = await this.resolveDepartmentManagerUserId(deptId);
      if (deptId !== undefined && deptId !== null) {
        caches?.departmentManager.set(deptId, managerUserId);
      }
      return managerUserId === null ? [] : [managerUserId];
    }

    if (node.type === 'initiator') {
      return ctx.applicantId === undefined || ctx.applicantId === null
        ? []
        : [ctx.applicantId];
    }

    return [];
  }

  /** 申请部门的负责人 userId；部门为空或未设置负责人时返回 null。 */
  private async resolveDepartmentManagerUserId(
    departmentId?: number | null,
  ): Promise<number | null> {
    if (departmentId === undefined || departmentId === null) return null;
    const dept = await this.prisma.department.findUnique({
      where: { id: departmentId },
      select: { manager: { select: { userId: true } } },
    });
    return dept?.manager?.userId ?? null;
  }

  /**
   * 「今天」按北京业务日边界取左闭右开区间 [start, end)：
   * 旧实现用宿主机本地时区构造零点，UTC 容器下与用户感知的「今天」错位 8 小时，
   * 凌晨/夜间会重复提醒或漏提醒。
   */
  private getTodayRange(): { start: Date; end: Date } {
    const { year, month, day } = beijingNow();
    const today = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const range = beijingDateRangeFilter(today, today)!;
    return { start: range.gte!, end: range.lt! };
  }
}

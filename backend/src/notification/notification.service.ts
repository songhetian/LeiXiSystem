import { Injectable, NotFoundException, ForbiddenException, BadRequestException, Inject } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NotificationProvider, NotificationChannel, NotificationChannels, ChannelStatus, NOTIFICATION_PROVIDERS } from './channels';
import { NotificationClientInterface } from './notification-client.interface';
import { ERROR_CODES } from '../common/error-codes';

@Injectable()
export class NotificationService implements NotificationClientInterface {
  private providerMap: Map<NotificationChannel, NotificationProvider>;

  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    @Inject(NOTIFICATION_PROVIDERS) private providers: NotificationProvider[],
  ) {
    this.providerMap = new Map();
    for (const provider of providers) {
      this.providerMap.set(provider.channel, provider);
    }
  }

  async list(userId: number, params: { page: number; pageSize: number; read?: boolean; type?: string }) {
    const { page, pageSize, read, type } = params;
    const where: any = { userId };
    if (read !== undefined) where.read = read;
    if (type) where.type = type;

    const [total, list] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return { list, total, page, pageSize };
  }

  async unreadCount(userId: number) {
    const count = await this.prisma.notification.count({
      where: { userId, read: false },
    });
    return { count };
  }

  async markRead(id: number, userId: number) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '参数校验失败',
      });
    }
    const notification = await this.prisma.notification.findUnique({
      where: { id },
    });
    if (!notification) {
      throw new NotFoundException({ code: 7001, message: '通知不存在' });
    }
    if (notification.userId !== userId) {
      throw new ForbiddenException({ code: 7002, message: '无权操作此通知' });
    }
    if (notification.read) {
      return { success: true };
    }

    await this.prisma.notification.update({
      where: { id },
      data: { read: true, readAt: new Date() },
    });
    return { success: true };
  }

  async markAllRead(userId: number) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, read: false },
      data: { read: true, readAt: new Date() },
    });
    return { count: result.count };
  }

  async create(params: {
    userId: number;
    title: string;
    content?: string;
    type?: string;
    relatedId?: number;
    relatedType?: string;
    channels?: NotificationChannel[];
  }) {
    const { channels: channelList = [NotificationChannel.IN_APP], ...rest } = params;

    const channels: NotificationChannels = {};
    for (const ch of channelList) {
      channels[ch] = 'pending';
    }

    const notification = await this.prisma.notification.create({
      data: {
        ...rest,
        channels,
      },
    });

    const updatedChannels = await this.sendToChannels(channelList, rest);

    const updated = await this.prisma.notification.update({
      where: { id: notification.id },
      data: { channels: updatedChannels },
    });

    this.eventEmitter.emit('notification.created', updated);

    return updated;
  }

  async createMany(users: number[], params: {
    title: string;
    content?: string;
    type?: string;
    relatedId?: number;
    relatedType?: string;
    channels?: NotificationChannel[];
  }) {
    // 同一用户只保留一条：部门/角色叠加、调用方重复传 id 时不能给同一个人发多条
    const targetUsers = Array.from(new Set(users));
    if (targetUsers.length === 0) return { count: 0 };

    const { channels: channelList = [NotificationChannel.IN_APP], ...restParams } = params;

    // 站内信入库即视为送达（in-app provider 无外部副作用，不再逐用户空转调用）；
    // 未知渠道标记 skipped；仅真正的外部渠道（email/sms 等）需要调用 provider。
    const baseChannels: NotificationChannels = {};
    for (const ch of channelList) {
      if (ch === NotificationChannel.IN_APP) {
        baseChannels[ch] = 'sent';
      } else if (this.providerMap.has(ch)) {
        baseChannels[ch] = 'pending';
      } else {
        baseChannels[ch] = 'skipped';
      }
    }
    const externalChannels = channelList.filter(
      (ch) => ch !== NotificationChannel.IN_APP && this.providerMap.has(ch),
    );

    // 外部渠道并发限流发送，回写真实渠道状态（旧实现逐用户串行 await 且丢弃返回状态，
    // 通知行 channels 永远停在 pending）
    const channelsByUser = new Map<number, NotificationChannels>();
    if (externalChannels.length > 0) {
      await this.forEachWithConcurrency(targetUsers, 5, async (userId) => {
        const statuses = await this.sendToChannels(externalChannels, {
          userId,
          ...restParams,
        });
        channelsByUser.set(userId, { ...baseChannels, ...statuses });
      });
    }

    // 分批落库，避免全员公告在单条 INSERT 中插入上千行而超数据库包大小上限
    const BATCH_SIZE = 500;
    let totalCreated = 0;
    for (let i = 0; i < targetUsers.length; i += BATCH_SIZE) {
      const batchUsers = targetUsers.slice(i, i + BATCH_SIZE);
      const data = batchUsers.map((userId) => ({
        userId,
        ...restParams,
        channels: channelsByUser.get(userId) ?? baseChannels,
      }));
      const result = await this.prisma.notification.createMany({ data });
      totalCreated += result.count;
    }

    // 实时推送事件（逐用户），携带最终渠道状态
    for (const userId of targetUsers) {
      this.eventEmitter.emit('notification.created', {
        userId,
        ...restParams,
        channels: channelsByUser.get(userId) ?? baseChannels,
      });
    }

    return { count: totalCreated };
  }

  /**
   * 批量发送「每用户内容不同」的个性化通知：一次 createMany 落库 + 统一实时推送，
   * 替代在循环里逐用户 create（如审批超时提醒：每个审批人的待办列表不同）。
   */
  async createManyPersonalized(items: Array<{
    userId: number;
    title: string;
    content?: string;
    type?: string;
    relatedId?: number;
    relatedType?: string;
    channels?: NotificationChannel[];
  }>) {
    if (!items.length) return { count: 0 };

    const prepared = items.map((item) => {
      const { channels: channelList = [NotificationChannel.IN_APP], ...rest } = item;
      const baseChannels: NotificationChannels = {};
      for (const ch of channelList) {
        if (ch === NotificationChannel.IN_APP) {
          baseChannels[ch] = 'sent';
        } else if (this.providerMap.has(ch)) {
          baseChannels[ch] = 'pending';
        } else {
          baseChannels[ch] = 'skipped';
        }
      }
      const externalChannels = channelList.filter(
        (ch) => ch !== NotificationChannel.IN_APP && this.providerMap.has(ch),
      );
      return { ...rest, channels: baseChannels, externalChannels };
    });

    const withExternal = prepared.filter((p) => p.externalChannels.length > 0);
    if (withExternal.length > 0) {
      await this.forEachWithConcurrency(withExternal, 5, async (item) => {
        const statuses = await this.sendToChannels(item.externalChannels, {
          userId: item.userId,
          title: item.title,
          content: item.content,
          type: item.type,
          relatedId: item.relatedId,
          relatedType: item.relatedType,
        });
        item.channels = { ...item.channels, ...statuses };
      });
    }

    const BATCH_SIZE = 500;
    let totalCreated = 0;
    for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
      const chunk = prepared.slice(i, i + BATCH_SIZE);
      const result = await this.prisma.notification.createMany({
        data: chunk.map((p) => ({
          userId: p.userId,
          title: p.title,
          content: p.content,
          type: p.type,
          relatedId: p.relatedId,
          relatedType: p.relatedType,
          channels: p.channels,
        })),
      });
      totalCreated += result.count;
    }

    for (const p of prepared) {
      this.eventEmitter.emit('notification.created', {
        userId: p.userId,
        title: p.title,
        content: p.content,
        type: p.type,
        relatedId: p.relatedId,
        relatedType: p.relatedType,
        channels: p.channels,
      });
    }
    return { count: totalCreated };
  }

  /** 简单并发池：限制同时在途的异步任务数，避免外部渠道发送打满连接 */
  private async forEachWithConcurrency<T>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<void>,
  ): Promise<void> {
    let index = 0;
    const run = async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, () => run()),
    );
  }

  /**
   * 业务撤销/回滚时清理关联通知（跨模块调用入口，见 NotificationClientInterface）。
   * 例：算薪批次撤回会删除工资条，此时必须同步删除「工资条已发布」通知，
   * 否则用户点开通知会落到已不存在的单据。
   */
  async removeByRelated(
    relatedType: string,
    relatedId: number,
  ): Promise<{ count: number }> {
    const result = await this.prisma.notification.deleteMany({
      where: { relatedType, relatedId },
    });
    return { count: result.count };
  }

  /**
   * 通知中心发送（批次八）：管理员按目标范围向用户批量发送站内通知。
   * - targetType=user       → 直接发送给指定 userIds
   * - targetType=department → 查询部门下启用用户再批量发送
   * - targetType=all        → 查询全部启用用户再批量发送
   * 复用 createMany 走多通道/分批落库链路。
   */
  async send(params: {
    title: string;
    content?: string;
    type?: string;
    targetType: 'all' | 'department' | 'user';
    departmentIds?: number[];
    userIds?: number[];
  }) {
    const { title, content, type, targetType, departmentIds, userIds } = params;

    if (!title || !title.trim()) {
      throw new BadRequestException({
        code: ERROR_CODES.NOTIFICATION_TITLE_REQUIRED,
        message: '通知标题不能为空',
      });
    }

    if (!['all', 'department', 'user'].includes(targetType)) {
      throw new BadRequestException({
        code: ERROR_CODES.NOTIFICATION_TARGET_INVALID,
        message: '接收范围无效',
      });
    }

    let targets: number[];
    if (targetType === 'user') {
      const ids = userIds ?? [];
      if (ids.length === 0) {
        throw new BadRequestException({
          code: ERROR_CODES.NOTIFICATION_RECIPIENT_REQUIRED,
          message: '请选择接收人员',
        });
      }
      targets = ids;
    } else if (targetType === 'department') {
      const deptIds = departmentIds ?? [];
      if (deptIds.length === 0) {
        throw new BadRequestException({
          code: ERROR_CODES.NOTIFICATION_DEPARTMENT_REQUIRED,
          message: '请选择接收部门',
        });
      }
      targets = await this.collectActiveUserIds({
        departmentId: { in: deptIds },
        status: 'active',
        deletedAt: null,
      });
    } else {
      targets = await this.collectActiveUserIds({ status: 'active', deletedAt: null });
    }

    return this.createMany(targets, { title, content, type });
  }

  /** 分批游标拉取目标用户 id，避免全员公告一次性把全部用户读进内存 */
  private async collectActiveUserIds(where: Record<string, unknown>): Promise<number[]> {
    const BATCH = 1000;
    const ids: number[] = [];
    let cursor: number | undefined;
    for (;;) {
      const batch = await this.prisma.user.findMany({
        where,
        select: { id: true },
        orderBy: { id: 'asc' },
        take: BATCH,
        ...(cursor !== undefined ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const u of batch ?? []) ids.push(u.id);
      if (!batch || batch.length < BATCH) break;
      cursor = batch[batch.length - 1].id;
    }
    return ids;
  }

  private async sendToChannels(
    channelList: NotificationChannel[],
    payload: {
      userId: number;
      title: string;
      content?: string;
      type?: string;
      relatedId?: number;
      relatedType?: string;
    },
  ): Promise<NotificationChannels> {
    const result: NotificationChannels = {};

    for (const channel of channelList) {
      const provider = this.providerMap.get(channel);
      if (!provider) {
        result[channel] = 'skipped';
        continue;
      }

      try {
        const status: ChannelStatus = await provider.send(payload);
        result[channel] = status;
      } catch (error) {
        result[channel] = 'failed';
      }
    }

    return result;
  }
}

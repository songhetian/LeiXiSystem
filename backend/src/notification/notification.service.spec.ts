import { NotificationService } from './notification.service';
import { NotificationChannel } from './channels';
import { InAppNotificationProvider } from './channels/in-app-notification.provider';
import { EmailNotificationProvider } from './channels/email-notification.provider';
import { SmsNotificationProvider } from './channels/sms-notification.provider';

import { BadRequestException } from '@nestjs/common';
import { messageOf } from '../common/error-messages';

const mockPrisma: any = {
  notification: {
    create: jest.fn(),
    update: jest.fn(),
    createMany: jest.fn(),
    count: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
  user: {
    findMany: jest.fn(),
  },
};

const mockEventEmitter: any = {
  emit: jest.fn(),
};

describe('NotificationService', () => {
  let service: NotificationService;

  beforeEach(() => {
    jest.clearAllMocks();

    const inAppProvider = new InAppNotificationProvider();
    const emailProvider = new EmailNotificationProvider();
    const smsProvider = new SmsNotificationProvider();

    service = new NotificationService(
      mockPrisma,
      mockEventEmitter,
      [inAppProvider, emailProvider, smsProvider],
    );
  });

  describe('send - 参数校验的错误码必须在中央表注册（未注册码在过滤器下无文案可言）', () => {
    async function catchPayload(fn: () => Promise<unknown>): Promise<any> {
      try {
        await fn();
      } catch (e: any) {
        return e.getResponse?.() ?? e.response ?? e;
      }
      throw new Error('预期抛出异常，但未抛出');
    }

    it('标题为空：7003 已注册且文案为「通知标题不能为空」', async () => {
      const payload = await catchPayload(() => service.send({ title: '   ', targetType: 'all' }));

      expect(payload.code).toBe(7003);
      expect(messageOf(payload.code)).toBe('通知标题不能为空');
    });

    it('指定人员但未选人：7004 已注册且文案为「请选择接收人员」', async () => {
      const payload = await catchPayload(() =>
        service.send({ title: '公告', targetType: 'user', userIds: [] }),
      );

      expect(payload.code).toBe(7004);
      expect(messageOf(payload.code)).toBe('请选择接收人员');
    });

    it('指定部门但未选部门：不得与「请选择接收人员」共用 7004，否则中央文案会张冠李戴', async () => {
      const payload = await catchPayload(() =>
        service.send({ title: '公告', targetType: 'department', departmentIds: [] }),
      );

      expect(payload.code).not.toBe(7004);
      expect(payload.code).toBe(7005);
      expect(messageOf(payload.code)).toBe('请选择接收部门');
    });
  });

  describe('create', () => {
    it('默认只发站内通知（channels 字段包含 in_app: sent）', async () => {
      const mockNotification = {
        id: 1,
        userId: 1,
        title: '测试通知',
        channels: { in_app: 'pending' },
      };

      mockPrisma.notification.create.mockResolvedValue(mockNotification);
      mockPrisma.notification.update.mockResolvedValue({
        ...mockNotification,
        channels: { in_app: 'sent' },
      });

      const result = await service.create({
        userId: 1,
        title: '测试通知',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: 1,
          title: '测试通知',
          channels: { in_app: 'pending' },
        },
      });
      expect(mockPrisma.notification.update).toHaveBeenCalled();
      expect(result.channels as any).toEqual({ in_app: 'sent' });
      expect(mockEventEmitter.emit).toHaveBeenCalledWith('notification.created', expect.any(Object));
    });

    it('指定多渠道时各渠道都被调用', async () => {
      const mockNotification = {
        id: 1,
        userId: 1,
        title: '测试通知',
        channels: { in_app: 'pending', email: 'pending', sms: 'pending' },
      };

      mockPrisma.notification.create.mockResolvedValue(mockNotification);
      mockPrisma.notification.update.mockResolvedValue({
        ...mockNotification,
        channels: { in_app: 'sent', email: 'failed', sms: 'failed' },
      });

      const result = await service.create({
        userId: 1,
        title: '测试通知',
        channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL, NotificationChannel.SMS],
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: 1,
          title: '测试通知',
          channels: { in_app: 'pending', email: 'pending', sms: 'pending' },
        },
      });
      expect((result.channels as any).in_app).toBe('sent');
      expect((result.channels as any).email).toBe('failed');
      expect((result.channels as any).sms).toBe('failed');
    });

    it('未实现的渠道（email/sms）会被标记为 failed 而非抛出异常', async () => {
      const mockNotification = {
        id: 1,
        userId: 1,
        title: '测试通知',
        channels: { email: 'pending' },
      };

      mockPrisma.notification.create.mockResolvedValue(mockNotification);
      mockPrisma.notification.update.mockResolvedValue({
        ...mockNotification,
        channels: { email: 'failed' },
      });

      await expect(
        service.create({
          userId: 1,
          title: '测试通知',
          channels: [NotificationChannel.EMAIL],
        }),
      ).resolves.toBeDefined();

      expect(mockPrisma.notification.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { channels: { email: 'failed' } },
      });
    });

    it('未知渠道会被标记为 skipped', async () => {
      const mockNotification = {
        id: 1,
        userId: 1,
        title: '测试通知',
        channels: { wechat: 'pending' },
      };

      mockPrisma.notification.create.mockResolvedValue(mockNotification);
      mockPrisma.notification.update.mockResolvedValue({
        ...mockNotification,
        channels: { wechat: 'skipped' },
      });

      const result = await service.create({
        userId: 1,
        title: '测试通知',
        channels: ['wechat' as NotificationChannel],
      });

      expect((result.channels as any).wechat).toBe('skipped');
    });
  });

  describe('createMany', () => {
    it('批量创建通知，默认只发站内通知', async () => {
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await service.createMany([1, 2], {
        title: '批量通知',
      });

      expect(result.count).toBe(2);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 1, title: '批量通知', channels: { in_app: 'sent' } },
          { userId: 2, title: '批量通知', channels: { in_app: 'sent' } },
        ],
      });
    });

    it('批量创建通知支持多渠道：外部渠道真实状态回写到行', async () => {
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await service.createMany([1, 2], {
        title: '批量通知',
        channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      });

      expect(result.count).toBe(2);
      // 站内信入库即送达；未实现的邮件渠道标记 failed，不再永远停在 pending
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 1, title: '批量通知', channels: { in_app: 'sent', email: 'failed' } },
          { userId: 2, title: '批量通知', channels: { in_app: 'sent', email: 'failed' } },
        ],
      });
    });

    it('空用户数组返回 count: 0', async () => {
      const result = await service.createMany([], { title: '测试' });
      expect(result.count).toBe(0);
      expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });
  });

  describe('send - 通知中心发送（批次八）', () => {
    it('targetType=user 时直接发送给指定用户', async () => {
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await service.send({
        title: '站内通知',
        content: '内容',
        type: 'system',
        targetType: 'user',
        userIds: [1, 2],
      });

      expect(result.count).toBe(2);
      expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 1, title: '站内通知', content: '内容', type: 'system', channels: { in_app: 'sent' } },
          { userId: 2, title: '站内通知', content: '内容', type: 'system', channels: { in_app: 'sent' } },
        ],
      });
    });

    it('targetType=department 时解析部门启用用户再批量发送', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 3 }, { id: 4 }]);
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await service.send({
        title: '部门通知',
        targetType: 'department',
        departmentIds: [10, 20],
      });

      expect(result.count).toBe(2);
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { departmentId: { in: [10, 20] }, status: 'active', deletedAt: null },
          select: { id: true },
          take: 1000,
        }),
      );
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 3, title: '部门通知', content: undefined, type: undefined, channels: { in_app: 'sent' } },
          { userId: 4, title: '部门通知', content: undefined, type: undefined, channels: { in_app: 'sent' } },
        ],
      });
    });

    it('targetType=all 时解析全部启用用户再批量发送', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 5 }, { id: 6 }]);
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await service.send({
        title: '全员通知',
        targetType: 'all',
      });

      expect(result.count).toBe(2);
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: 'active', deletedAt: null },
          select: { id: true },
          take: 1000,
        }),
      );
    });

    it('缺少标题时抛出 BadRequestException', async () => {
      await expect(
        service.send({ title: '', targetType: 'all' } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('targetType=user 但未指定人员时抛出 BadRequestException', async () => {
      await expect(
        service.send({ title: '测试', targetType: 'user', userIds: [] } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('targetType=department 但未指定部门时抛出 BadRequestException', async () => {
      await expect(
        service.send({ title: '测试', targetType: 'department', departmentIds: [] } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('渠道状态回写与批量极限补充', () => {
    it('create 传空渠道数组时 channels 为空对象，不抛异常', async () => {
      mockPrisma.notification.create.mockResolvedValue({ id: 1, userId: 1, title: 'T', channels: {} });
      mockPrisma.notification.update.mockImplementation(async (args: any) => ({ id: 1, channels: args.data.channels }));

      const result = await service.create({ userId: 1, title: 'T', channels: [] });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: { userId: 1, title: 'T', channels: {} },
      });
      expect(result.channels).toEqual({});
    });

    it('create 外部渠道 provider 返回 sent 时真实回写 sent；抛异常时回写 failed 且不阻断', async () => {
      const sentProvider: any = { channel: NotificationChannel.EMAIL, send: jest.fn().mockResolvedValue('sent') };
      const custom = new NotificationService(mockPrisma, mockEventEmitter, [sentProvider]);
      mockPrisma.notification.create.mockResolvedValue({ id: 1, userId: 1, title: 'T', channels: { email: 'pending' } });
      mockPrisma.notification.update.mockImplementation(async (args: any) => ({ id: 1, channels: args.data.channels }));

      const ok = await custom.create({
        userId: 1,
        title: 'T',
        channels: [NotificationChannel.EMAIL],
      });
      expect(ok.channels).toEqual({ email: 'sent' });

      const throwingProvider: any = {
        channel: NotificationChannel.SMS,
        send: jest.fn().mockRejectedValue(new Error('gateway down')),
      };
      const custom2 = new NotificationService(mockPrisma, mockEventEmitter, [throwingProvider]);
      mockPrisma.notification.create.mockResolvedValue({ id: 2, userId: 1, title: 'T', channels: { sms: 'pending' } });
      mockPrisma.notification.update.mockImplementation(async (args: any) => ({ id: 2, channels: args.data.channels }));

      const failed = await custom2.create({
        userId: 1,
        title: 'T',
        channels: [NotificationChannel.SMS],
      });
      expect(failed.channels).toEqual({ sms: 'failed' });
    });

    it('createMany 未知渠道标记 skipped，不调用任何 provider', async () => {
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await service.createMany([1, 2], {
        title: '批量',
        channels: [NotificationChannel.IN_APP, 'wechat' as NotificationChannel],
      });

      expect(result.count).toBe(2);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 1, title: '批量', channels: { in_app: 'sent', wechat: 'skipped' } },
          { userId: 2, title: '批量', channels: { in_app: 'sent', wechat: 'skipped' } },
        ],
      });
    });

    it('createMany 外部渠道 provider 抛异常时逐用户回写 failed，仍完成落库与推送', async () => {
      const throwingProvider: any = {
        channel: NotificationChannel.EMAIL,
        send: jest.fn().mockRejectedValue(new Error('smtp down')),
      };
      const custom = new NotificationService(mockPrisma, mockEventEmitter, [throwingProvider]);
      mockPrisma.notification.createMany.mockResolvedValue({ count: 2 });

      const result = await custom.createMany([1, 2], {
        title: '批量',
        channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      });

      expect(result.count).toBe(2);
      expect(throwingProvider.send).toHaveBeenCalledTimes(2);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 1, title: '批量', channels: { in_app: 'sent', email: 'failed' } },
          { userId: 2, title: '批量', channels: { in_app: 'sent', email: 'failed' } },
        ],
      });
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(2);
    });

    it('createMany 501 个用户按 500 条分批落库，合计 count 累加', async () => {
      mockPrisma.notification.createMany.mockImplementation(async ({ data }: any) => ({ count: data.length }));
      const users = Array.from({ length: 501 }, (_, i) => i + 1);

      const result = await service.createMany(users, { title: '全员' });

      expect(result.count).toBe(501);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledTimes(2);
      expect(mockPrisma.notification.createMany.mock.calls[0][0].data).toHaveLength(500);
      expect(mockPrisma.notification.createMany.mock.calls[1][0].data).toHaveLength(1);
      expect(mockPrisma.notification.createMany.mock.calls[1][0].data[0].userId).toBe(501);
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(501);
    });

    it('createMany 外部渠道并发上限为 5，不一次性打满连接', async () => {
      let active = 0;
      let maxActive = 0;
      const slowProvider: any = {
        channel: NotificationChannel.EMAIL,
        send: jest.fn(async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 2));
          active--;
          return 'sent';
        }),
      };
      const custom = new NotificationService(mockPrisma, mockEventEmitter, [slowProvider]);
      mockPrisma.notification.createMany.mockImplementation(async ({ data }: any) => ({ count: data.length }));

      const users = Array.from({ length: 12 }, (_, i) => i + 1);
      const result = await custom.createMany(users, {
        title: '并发',
        channels: [NotificationChannel.EMAIL],
      });

      expect(result.count).toBe(12);
      expect(slowProvider.send).toHaveBeenCalledTimes(12);
      expect(maxActive).toBeLessThanOrEqual(5);
      expect(maxActive).toBeGreaterThanOrEqual(2);
    });

    it('send targetType=all 用游标分页拉取全部用户（>1000 人跨两批），再按 500 分批落库', async () => {
      const firstBatch = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }));
      const secondBatch = [{ id: 1001 }, { id: 1002 }];
      mockPrisma.user.findMany
        .mockResolvedValueOnce(firstBatch)
        .mockResolvedValueOnce(secondBatch);
      mockPrisma.notification.createMany.mockImplementation(async ({ data }: any) => ({ count: data.length }));

      const result = await service.send({ title: '全员通知', targetType: 'all' });

      expect(result.count).toBe(1002);
      expect(mockPrisma.user.findMany).toHaveBeenCalledTimes(2);
      expect(mockPrisma.user.findMany.mock.calls[0][0]).not.toHaveProperty('cursor');
      expect(mockPrisma.user.findMany.mock.calls[1][0]).toMatchObject({
        cursor: { id: 1000 },
        skip: 1,
        take: 1000,
      });
      expect(mockPrisma.notification.createMany).toHaveBeenCalledTimes(3);
      expect(mockPrisma.notification.createMany.mock.calls.map((c: any[]) => c[0].data.length)).toEqual([
        500, 500, 2,
      ]);
    });

    it('send 未知或缺失 targetType 必须报参数错误，不能静默按全员群发', async () => {
      mockPrisma.user.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);

      for (const targetType of ['unknown', undefined, '']) {
        await expect(
          service.send({ title: '测试', targetType } as any),
        ).rejects.toThrow(BadRequestException);
      }
      expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('send 未知 targetType 返回已注册错误码 7006「接收范围无效」', async () => {
      try {
        await service.send({ title: '测试', targetType: 'unknown' } as any);
        throw new Error('预期抛出异常');
      } catch (e: any) {
        const payload = e.getResponse?.() ?? e.response ?? e;
        expect(payload.code).toBe(7006);
        expect(messageOf(payload.code)).toBe('接收范围无效');
      }
    });

    it('createMany 对重复 userId 去重，避免同一个人收到多条重复通知', async () => {
      mockPrisma.notification.createMany.mockImplementation(async ({ data }: any) => ({ count: data.length }));

      const result = await service.createMany([1, 1, 2, 2, 1], { title: '去重' });

      expect(result.count).toBe(2);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          { userId: 1, title: '去重', channels: { in_app: 'sent' } },
          { userId: 2, title: '去重', channels: { in_app: 'sent' } },
        ],
      });
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(2);
    });

    it('list 按 createdAt + id 倒序，保证同一时间创建的通知翻页顺序稳定', async () => {
      mockPrisma.notification.count.mockResolvedValue(0);
      mockPrisma.notification.findMany.mockResolvedValue([]);

      await service.list(1, { page: 1, pageSize: 20 });

      expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      );
    });

    it('markRead 传入非法 id 返回参数错误，而不是把 NaN 丢给 Prisma 变成 500', async () => {
      await expect(service.markRead(Number.NaN, 1)).rejects.toThrow(BadRequestException);
      await expect(service.markRead(0, 1)).rejects.toThrow(BadRequestException);
      expect(mockPrisma.notification.findUnique).not.toHaveBeenCalled();
    });

    it('send targetType=department 查不到启用用户时返回 count 0 且不写通知', async () => {
      mockPrisma.user.findMany.mockResolvedValue([]);

      const result = await service.send({ title: '部门通知', targetType: 'department', departmentIds: [9] });

      expect(result).toEqual({ count: 0 });
      expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });
  });
});

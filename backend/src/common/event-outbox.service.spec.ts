import { EventOutboxService } from './event-outbox.service';

function createPrisma() {
  return {
    eventOutbox: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  } as any;
}

describe('EventOutboxService', () => {
  let prisma: any;
  let emitter: any;
  let service: EventOutboxService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = createPrisma();
    emitter = { emitAsync: jest.fn().mockResolvedValue([]), emit: jest.fn() };
    service = new EventOutboxService(prisma, emitter);
  });

  describe('enqueue', () => {
    it('在事务内写入 pending 事件并返回 id', async () => {
      const tx = { eventOutbox: { create: jest.fn().mockResolvedValue({ id: 12 }) } };

      const id = await service.enqueue(tx, 'approval.approved', { instanceId: 1 });

      expect(id).toBe(12);
      expect(tx.eventOutbox.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventName: 'approval.approved',
            status: 'pending',
            payload: { instanceId: 1 },
          }),
          select: { id: true },
        }),
      );
    });

    it('事务替身缺少 eventOutbox 时返回 null（调用方降级直接 emit）', async () => {
      const id = await service.enqueue({}, 'approval.approved', { instanceId: 1 });
      expect(id).toBeNull();
    });
  });

  describe('dispatchPending', () => {
    it('投递到期事件：emitAsync 成功后置 done', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 1, eventName: 'approval.approved', payload: { instanceId: 9 }, status: 'pending', attempts: 0 },
      ]);

      const delivered = await service.dispatchPending();

      expect(delivered).toBe(1);
      expect(emitter.emitAsync).toHaveBeenCalledWith('approval.approved', { instanceId: 9 });
      expect(prisma.eventOutbox.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1 },
          data: expect.objectContaining({ status: 'done' }),
        }),
      );
    });

    it('监听器抛错时重排为 pending 并记录 attempts / lastError', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 2, eventName: 'approval.rejected', payload: {}, status: 'pending', attempts: 1 },
      ]);
      emitter.emitAsync.mockRejectedValue(new Error('db down'));

      const delivered = await service.dispatchPending();

      expect(delivered).toBe(0);
      const update = prisma.eventOutbox.update.mock.calls[0][0];
      expect(update.data.status).toBe('pending');
      expect(update.data.attempts).toBe(2);
      expect(update.data.lastError).toContain('db down');
      expect(update.data.nextAttemptAt instanceof Date).toBe(true);
    });

    it('超过最大重试次数时置为 failed', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 3, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 4 },
      ]);
      emitter.emitAsync.mockRejectedValue(new Error('always fail'));

      await service.dispatchPending();

      expect(prisma.eventOutbox.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 3 },
          data: expect.objectContaining({ status: 'failed', attempts: 5 }),
        }),
      );
    });

    it('并发轮询不重复执行', async () => {
      let resolveFind: (v: any) => void = () => {};
      prisma.eventOutbox.findMany.mockImplementation(
        () => new Promise((r) => { resolveFind = r; }),
      );

      const first = service.dispatchPending();
      const second = service.dispatchPending();
      expect(await second).toBe(0);
      resolveFind([]);
      await first;
      expect(prisma.eventOutbox.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('dispatchById', () => {
    it('事件已 done 时不重复投递', async () => {
      prisma.eventOutbox.findUnique.mockResolvedValue({ id: 5, status: 'done' });
      await service.dispatchById(5);
      expect(emitter.emitAsync).not.toHaveBeenCalled();
    });

    it('投递失败不抛出（由轮询补偿）', async () => {
      prisma.eventOutbox.findUnique.mockResolvedValue({
        id: 5, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 0,
      });
      emitter.emitAsync.mockRejectedValue(new Error('boom'));
      await expect(service.dispatchById(5)).resolves.toBeUndefined();
    });
  });

  describe('错误路径与极限边界补充', () => {
    it('enqueue 事务写入失败时向上抛出，让业务事务整体回滚', async () => {
      const tx = { eventOutbox: { create: jest.fn().mockRejectedValue(new Error('tx rollback')) } };
      await expect(service.enqueue(tx, 'approval.approved', {})).rejects.toThrow('tx rollback');
    });

    it('dispatchById 对不存在 / failed 事件不投递', async () => {
      prisma.eventOutbox.findUnique.mockResolvedValueOnce(null);
      await service.dispatchById(99);
      expect(emitter.emitAsync).not.toHaveBeenCalled();

      prisma.eventOutbox.findUnique.mockResolvedValueOnce({
        id: 6, eventName: 'approval.approved', payload: {}, status: 'failed', attempts: 5,
      });
      await service.dispatchById(6);
      expect(emitter.emitAsync).not.toHaveBeenCalled();
    });

    it('dispatchById 查询异常被捕获，不向调用方抛出', async () => {
      prisma.eventOutbox.findUnique.mockRejectedValue(new Error('db down'));
      await expect(service.dispatchById(1)).resolves.toBeUndefined();
    });

    it('dispatchPending 单批中一条失败不影响后续事件投递，只统计成功条数', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 1, eventName: 'approval.approved', payload: { instanceId: 1 }, status: 'pending', attempts: 0 },
        { id: 2, eventName: 'approval.rejected', payload: { instanceId: 2 }, status: 'pending', attempts: 0 },
      ]);
      emitter.emitAsync
        .mockRejectedValueOnce(new Error('listener 1 down'))
        .mockResolvedValueOnce([]);

      const delivered = await service.dispatchPending();

      expect(delivered).toBe(1);
      expect(emitter.emitAsync).toHaveBeenCalledTimes(2);
      const updates = prisma.eventOutbox.update.mock.calls.map((c: any[]) => c[0].data);
      expect(updates.some((d: any) => d.status === 'done')).toBe(true);
      expect(updates.some((d: any) => d.status === 'pending' && d.attempts === 1)).toBe(true);
    });

    it('CAS 抢占失败（count=0）时不计入已投递且不触发监听器', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 3, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 0 },
      ]);
      prisma.eventOutbox.updateMany.mockResolvedValue({ count: 0 });

      const delivered = await service.dispatchPending();

      expect(delivered).toBe(0);
      expect(emitter.emitAsync).not.toHaveBeenCalled();
      expect(prisma.eventOutbox.update).not.toHaveBeenCalled();
    });

    it('轮询查询异常返回 0，且释放重入标记（下次调用仍可执行）', async () => {
      prisma.eventOutbox.findMany.mockRejectedValueOnce(new Error('db down'));
      await expect(service.dispatchPending()).resolves.toBe(0);

      prisma.eventOutbox.findMany.mockResolvedValueOnce([]);
      await expect(service.dispatchPending()).resolves.toBe(0);
      expect(prisma.eventOutbox.findMany).toHaveBeenCalledTimes(2);
    });

    it('并发调用 dispatchPending 时第二次直接返回 0（防重入）', async () => {
      let resolveFind!: (rows: any[]) => void;
      prisma.eventOutbox.findMany.mockReturnValue(
        new Promise((resolve) => {
          resolveFind = resolve;
        }),
      );

      const first = service.dispatchPending();
      const second = await service.dispatchPending();

      expect(second).toBe(0);
      resolveFind([]);
      await expect(first).resolves.toBe(0);
    });

    it('非 Error 抛出值按字符串记录；错误信息截断到 2000 字符', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 4, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 0 },
      ]);
      emitter.emitAsync.mockRejectedValueOnce('plain string failure');

      await service.dispatchPending();
      expect(prisma.eventOutbox.update.mock.calls[0][0].data.lastError).toContain('plain string failure');

      prisma.eventOutbox.update.mockClear();
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 4, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 0 },
      ]);
      emitter.emitAsync.mockRejectedValueOnce(new Error('x'.repeat(5000)));
      await service.dispatchPending();
      expect(prisma.eventOutbox.update.mock.calls[0][0].data.lastError).toHaveLength(2000);
    });

    it('attempts=4 失败后达到上限置 failed；attempts=3 失败按指数退避重排', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 5, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 4 },
      ]);
      emitter.emitAsync.mockRejectedValue(new Error('final fail'));
      await service.dispatchPending();
      expect(prisma.eventOutbox.update.mock.calls[0][0].data).toMatchObject({
        status: 'failed',
        attempts: 5,
      });

      prisma.eventOutbox.update.mockClear();
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 6, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 3 },
      ]);
      const before = Date.now();
      await service.dispatchPending();
      const data = prisma.eventOutbox.update.mock.calls[0][0].data;
      expect(data.status).toBe('pending');
      expect(data.attempts).toBe(4);
      // 2^4 * 1000 = 16000ms 退避
      expect(data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 15000);
    });

    it('失败重排时更新异常被吞掉，不阻断整批轮询', async () => {
      prisma.eventOutbox.findMany.mockResolvedValue([
        { id: 7, eventName: 'approval.approved', payload: {}, status: 'pending', attempts: 0 },
      ]);
      emitter.emitAsync.mockRejectedValue(new Error('boom'));
      prisma.eventOutbox.update.mockRejectedValueOnce(new Error('update failed'));

      await expect(service.dispatchPending()).resolves.toBe(0);
    });
  });
});

import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** 单条事件最大投递次数：超过后置为 failed，留待人工排查（lastError 可读） */
const MAX_ATTEMPTS = 5;
/** 派发轮询间隔（ms）与单批条数 */
const POLL_INTERVAL_MS = 10_000;
const BATCH_SIZE = 50;
/** 重试退避上限（ms） */
const MAX_BACKOFF_MS = 60_000;

export interface OutboxRow {
  id: number;
  eventName: string;
  payload: unknown;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
}

/**
 * 事务性事件发件箱（Outbox）。
 *
 * 业务在数据库事务内调用 `enqueue(tx, ...)` 把事件与业务状态同提交；
 * 提交后立即尝试投递一次（低延迟），失败或进程崩溃时由定时轮询补偿，
 * 监听器本身需幂等（各审批监听器已用状态 CAS 做一次性令牌）。
 */
@Injectable()
export class EventOutboxService {
  private readonly logger = new Logger(EventOutboxService.name);
  private dispatching = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * 在给定事务内写入待投递事件。
   * tx 不具备 eventOutbox 模型时（如测试替身）返回 null，由调用方降级为直接 emit。
   */
  async enqueue(
    tx: any,
    eventName: string,
    payload: Record<string, unknown>,
  ): Promise<number | null> {
    if (!tx?.eventOutbox?.create) return null;
    const row = await tx.eventOutbox.create({
      data: {
        eventName,
        payload: payload as Prisma.InputJsonValue,
        status: 'pending',
        nextAttemptAt: new Date(),
      },
      select: { id: true },
    });
    return row.id;
  }

  /**
   * 事务提交后立即投递指定事件；失败只记录不抛出（轮询会继续补偿）。
   */
  async dispatchById(id: number): Promise<void> {
    try {
      const row = await this.prisma.eventOutbox.findUnique({ where: { id } });
      if (!row || row.status === 'done' || row.status === 'failed') return;
      await this.deliver(row as unknown as OutboxRow);
    } catch (err) {
      this.logger.warn(
        `事件 ${id} 即时投递失败，等待补偿: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 定时补偿：扫描到期的 pending / 卡在 processing 的事件并逐条投递 */
  @Interval(POLL_INTERVAL_MS)
  async dispatchPending(): Promise<number> {
    if (this.dispatching) return 0;
    this.dispatching = true;
    try {
      const rows = await this.prisma.eventOutbox.findMany({
        where: {
          status: { in: ['pending', 'processing'] },
          nextAttemptAt: { lte: new Date() },
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      let delivered = 0;
      for (const row of rows) {
        const ok = await this.deliver(row as unknown as OutboxRow);
        if (ok) delivered++;
      }
      return delivered;
    } catch (err) {
      this.logger.error(
        `事件发件箱轮询失败: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    } finally {
      this.dispatching = false;
    }
  }

  /**
   * 投递单条事件：先 CAS 抢占为 processing，再用 emitAsync 等待所有监听器完成。
   * 成功置 done；失败按指数退避重排，超过最大次数置 failed 并记录 lastError。
   */
  private async deliver(row: OutboxRow): Promise<boolean> {
    const claimed = await this.prisma.eventOutbox.updateMany({
      where: { id: row.id, status: { in: ['pending', 'processing'] } },
      data: { status: 'processing' },
    });
    if (claimed.count === 0) return false;

    try {
      await this.eventEmitter.emitAsync(row.eventName, row.payload);
      await this.prisma.eventOutbox.update({
        where: { id: row.id },
        data: { status: 'done', processedAt: new Date(), lastError: null },
      });
      return true;
    } catch (err) {
      const attempts = (row.attempts || 0) + 1;
      const message = err instanceof Error ? err.message : String(err);
      if (attempts >= MAX_ATTEMPTS) {
        this.logger.error(
          `事件 ${row.eventName}#${row.id} 投递失败已达上限（${attempts} 次）: ${message}`,
        );
        await this.prisma.eventOutbox
          .update({
            where: { id: row.id },
            data: { status: 'failed', attempts, lastError: message.slice(0, 2000) },
          })
          .catch(() => {});
      } else {
        const backoff = Math.min(2 ** attempts * 1000, MAX_BACKOFF_MS);
        this.logger.warn(
          `事件 ${row.eventName}#${row.id} 第 ${attempts} 次投递失败，${backoff}ms 后重试: ${message}`,
        );
        await this.prisma.eventOutbox
          .update({
            where: { id: row.id },
            data: {
              status: 'pending',
              attempts,
              lastError: message.slice(0, 2000),
              nextAttemptAt: new Date(Date.now() + backoff),
            },
          })
          .catch(() => {});
      }
      return false;
    }
  }
}

import { Logger } from '@nestjs/common';
import { DistributedLockService, LockAcquisitionError } from './distributed-lock.service';

type CronErrorNotifier = (resource: string, error: unknown) => void | Promise<unknown>;

let cronErrorNotifier: CronErrorNotifier | undefined;

/** 由应用启动时注册定时任务失败告警（默认无操作，便于单测与独立调用） */
export function setCronErrorNotifier(notifier: CronErrorNotifier | undefined) {
  cronErrorNotifier = notifier;
}

/**
 * 定时任务多实例防重入：同一资源同一时刻只允许一个实例执行。
 * 拿不到锁说明其他实例正在跑，本次直接跳过（不排队，避免任务堆积）。
 * 执行异常时记录日志并触发告警回调，然后继续向上抛出。
 * lockService 缺省时退化为进程内直接执行，兼容单实例与单测。
 */
export async function runWithCronLock(
  lockService: DistributedLockService | undefined,
  resource: string,
  logger: Logger,
  fn: () => Promise<void>,
  ttlMs = 10 * 60 * 1000,
): Promise<boolean> {
  const run = async () => {
    try {
      await fn();
    } catch (err) {
      logger.error(
        `定时任务 ${resource} 执行失败: ${err instanceof Error ? err.message : String(err)}`,
        err instanceof Error ? err.stack : undefined,
      );
      try {
        await cronErrorNotifier?.(resource, err);
      } catch {
        // 告警失败不影响原始异常抛出
      }
      throw err;
    }
  };

  if (!lockService) {
    await run();
    return true;
  }
  try {
    return await lockService.withLock(resource, ttlMs, async () => {
      await run();
      return true;
    });
  } catch (err) {
    if (err instanceof LockAcquisitionError) {
      logger.warn(`定时任务 ${resource} 正在其他实例执行，本次跳过`);
      return false;
    }
    throw err;
  }
}

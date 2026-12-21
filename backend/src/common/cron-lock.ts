import { Logger } from '@nestjs/common';
import { DistributedLockService, LockAcquisitionError } from './distributed-lock.service';

/**
 * 定时任务多实例防重入：同一资源同一时刻只允许一个实例执行。
 * 拿不到锁说明其他实例正在跑，本次直接跳过（不排队，避免任务堆积）。
 * lockService 缺省时退化为进程内直接执行，兼容单实例与单测。
 */
export async function runWithCronLock(
  lockService: DistributedLockService | undefined,
  resource: string,
  logger: Logger,
  fn: () => Promise<void>,
  ttlMs = 10 * 60 * 1000,
): Promise<boolean> {
  if (!lockService) {
    await fn();
    return true;
  }
  try {
    return await lockService.withLock(resource, ttlMs, async () => {
      await fn();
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

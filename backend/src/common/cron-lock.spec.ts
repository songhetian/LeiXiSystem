import { Logger } from '@nestjs/common';
import { runWithCronLock } from './cron-lock';
import { LockAcquisitionError } from './distributed-lock.service';

describe('runWithCronLock', () => {
  const logger = new Logger('CronLockTest');

  it('没有锁服务时直接执行任务', async () => {
    const fn = jest.fn().mockResolvedValue(undefined);
    await expect(runWithCronLock(undefined, 'cron:test', logger, fn)).resolves.toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('拿到锁时在锁内执行任务', async () => {
    const fn = jest.fn().mockResolvedValue(undefined);
    const lockService = {
      withLock: jest.fn(async (_resource: string, _ttl: number, run: () => Promise<boolean>) => run()),
    } as any;

    await expect(runWithCronLock(lockService, 'cron:test', logger, fn)).resolves.toBe(true);
    expect(lockService.withLock).toHaveBeenCalledWith('cron:test', 600000, expect.any(Function));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('锁被其他实例占用时跳过本次任务且不抛错', async () => {
    const fn = jest.fn().mockResolvedValue(undefined);
    const lockService = {
      withLock: jest.fn().mockRejectedValue(new LockAcquisitionError('cron:test')),
    } as any;

    await expect(runWithCronLock(lockService, 'cron:test', logger, fn)).resolves.toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it('任务内部异常继续向上抛出，由调用方统一记录', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('db down'));
    const lockService = {
      withLock: jest.fn(async (_resource: string, _ttl: number, run: () => Promise<boolean>) => run()),
    } as any;

    await expect(runWithCronLock(lockService, 'cron:test', logger, fn)).rejects.toThrow('db down');
  });
});

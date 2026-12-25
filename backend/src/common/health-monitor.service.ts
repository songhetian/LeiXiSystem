import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from './redis/redis.service';
import { AlertService } from './alert.service';

/**
 * 健康检查自监控：每分钟探测数据库与 Redis 连通性，
 * 连续 3 次失败时发送一次告警，恢复后发送恢复通知。
 */
@Injectable()
export class HealthMonitorService {
  private static readonly logger = new Logger(HealthMonitorService.name);
  private static readonly FAILURE_THRESHOLD = 3;

  private consecutiveFailures = 0;
  private alerted = false;
  private lastProblems: string[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly alertService: AlertService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async check() {
    const problems: string[] = [];

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (e) {
      problems.push(`数据库连接失败: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (this.redis.isEnabled) {
      try {
        const pong = await this.redis.ping();
        if (pong !== 'PONG') problems.push(`Redis ping 异常: ${pong}`);
      } catch (e) {
        problems.push(`Redis 连接失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (problems.length === 0) {
      if (this.alerted) {
        await this.alertService
          .notify(
            '[雷犀系统] 健康检查已恢复',
            `此前的异常已恢复（此前问题：${this.lastProblems.join('；') || '未知'}）`,
            'health-recovered',
          )
          .catch(() => undefined);
        this.alerted = false;
      }
      this.consecutiveFailures = 0;
      this.lastProblems = [];
      return;
    }

    this.consecutiveFailures += 1;
    this.lastProblems = problems;
    HealthMonitorService.logger.warn(
      `健康检查失败（连续第 ${this.consecutiveFailures} 次）: ${problems.join('；')}`,
    );
    if (this.consecutiveFailures >= HealthMonitorService.FAILURE_THRESHOLD && !this.alerted) {
      this.alerted = true;
      await this.alertService
        .notify(
          '[雷犀系统] 健康检查异常',
          `连续 ${this.consecutiveFailures} 次健康检查失败：\n${problems.join('\n')}`,
          'health-check',
        )
        .catch(() => undefined);
    }
  }
}

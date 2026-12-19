import { Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { DistributedLockService } from '../common/distributed-lock.service';
import { withEventRetry } from '../common/event-retry.util';
import { Prisma } from '@prisma/client';
import { isMonthlyDays } from './vacation-monthly';
import { getOvertimeToLeaveHours, overtimeHoursToLeaveDays } from './overtime-conversion';
import { resolveDailyStatus, type DailyStatusInput } from './daily-status';
import { dayTypeFlags } from './engine/workday-calendar';
import { loadHolidayCalendar } from './holiday-calendar';
import { aggregateCompTimeBySource, planCompTimeDeduction } from './engine/comp-time-ledger';
import { AttendanceDailyService } from './attendance-daily.service';
import { beijingBusinessDate, beijingDateTime } from '../common/date.util';

const BALANCE_LOCK_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class AttendanceApprovalListener {
  private readonly logger = new Logger(AttendanceApprovalListener.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly lockService?: DistributedLockService,
    @Optional() private readonly dailyService?: AttendanceDailyService,
  ) {}

  /** 按员工维度串行化额度扣减（与 VacationService 共用同一锁键） */
  private withBalanceLock<T>(employeeId: number, fn: () => Promise<T>): Promise<T> {
    if (!this.lockService) return fn();
    return this.lockService.withLock(`vacation:balance:${employeeId}`, BALANCE_LOCK_TTL_MS, fn);
  }

  @OnEvent('approval.approved')
  async handleApproved(payload: any) {
    const { instanceId, workflowCode } = payload;
    if (!workflowCode) return;

    await withEventRetry(
      async () => {
        if (workflowCode === 'leave') {
          await this.handleLeaveApproved(instanceId);
        } else if (workflowCode === 'overtime') {
          await this.handleOvertimeApproved(instanceId);
        } else if (workflowCode === 'punch_makeup') {
          await this.handlePunchMakeupApproved(instanceId);
        } else if (workflowCode === 'outing' || workflowCode === 'business_trip') {
          await this.handleFieldWorkApproved(instanceId, payload);
        }
      },
      `approval.approved (${workflowCode})`,
      payload,
      this.logger,
    );
  }

  @OnEvent('approval.rejected')
  async handleRejected(payload: any) {
    const { instanceId, workflowCode } = payload;
    if (!workflowCode) return;

    await withEventRetry(
      async () => {
        if (workflowCode === 'leave') {
          await this.handleLeaveRejected(instanceId);
        } else if (workflowCode === 'overtime') {
          await this.handleOvertimeRejected(instanceId);
        } else if (workflowCode === 'punch_makeup') {
          await this.handlePunchMakeupRejected(instanceId);
        } else if (workflowCode === 'outing' || workflowCode === 'business_trip') {
          await this.handleFieldWorkRejected(instanceId, payload);
        }
      },
      `approval.rejected (${workflowCode})`,
      payload,
      this.logger,
    );
  }

  @OnEvent('approval.withdrawn')
  async handleWithdrawn(payload: any) {
    const { instanceId, workflowCode } = payload;
    if (!workflowCode) return;

    await withEventRetry(
      async () => {
        if (workflowCode === 'leave') {
          await this.handleLeaveWithdrawn(instanceId);
        } else if (workflowCode === 'overtime') {
          await this.handleOvertimeWithdrawn(instanceId);
        } else if (workflowCode === 'punch_makeup') {
          await this.handlePunchMakeupWithdrawn(instanceId);
        } else if (workflowCode === 'outing' || workflowCode === 'business_trip') {
          await this.handleFieldWorkWithdrawn(instanceId);
        }
      },
      `approval.withdrawn (${workflowCode})`,
      payload,
      this.logger,
    );
  }

  @OnEvent('approval.resubmitted')
  async handleResubmitted(payload: any) {
    const { instanceId, workflowCode } = payload;
    if (!workflowCode) return;

    await withEventRetry(
      async () => {
        if (workflowCode === 'leave') {
          await this.handleLeaveResubmitted(instanceId);
        } else if (workflowCode === 'overtime') {
          await this.handleOvertimeResubmitted(instanceId);
        } else if (workflowCode === 'punch_makeup') {
          await this.handlePunchMakeupResubmitted(instanceId);
        } else if (workflowCode === 'outing' || workflowCode === 'business_trip') {
          await this.handleFieldWorkResubmitted(instanceId);
        }
      },
      `approval.resubmitted (${workflowCode})`,
      payload,
      this.logger,
    );
  }

  private async handleLeaveApproved(instanceId: number) {
    const record = await this.prisma.leaveRecord.findFirst({
      where: { approvalInstanceId: instanceId },
      include: { vacationType: true },
    });
    if (!record) return;

    // 离职结算后审批通过：不再扣减已清零的额度（仅迁移审批状态并留痕）
    const activeSettlement = await this.prisma.resignSettlement?.findFirst?.({
      where: { employeeId: record.employeeId, voidedAt: null },
    });
    if (activeSettlement) {
      this.logger.error(
        `请假审批通过但员工已完成离职结算，跳过额度扣减：leaveId=${record.id}, employeeId=${record.employeeId}`,
      );
      await this.prisma.$transaction(async (tx) => {
        await tx.leaveRecord.updateMany({
          where: { id: record.id, status: 'approving' },
          data: { status: 'approved', approvedAt: new Date() },
        });
      });
      return;
    }

    // 业务日以 UTC 存储，必须用 getUTC* 取年份：负时区宿主机上本地 getFullYear()
    // 会把 UTC 午夜的跨年日期退回上一年，导致扣减落到不存在的额度行。
    const year = record.startDate.getUTCFullYear();
    const month = record.month ?? 0;
    let deducted = false;

    // 幂等：以「approving → approved」条件更新作为一次性令牌。
    // VacationService.approveLeave（审批回调）与本监听是两条独立路径，
    // 共用同一令牌，只有抢到状态迁移的一方执行扣减。
    await this.withBalanceLock(record.employeeId, () =>
      this.prisma.$transaction(async (tx) => {
        const claimed = await tx.leaveRecord.updateMany({
          where: { id: record.id, status: 'approving' },
          data: { status: 'approved', approvedAt: new Date() },
        });
        if (claimed.count === 0) return;

        const balance = await tx.vacationBalance.findUnique({
          where: {
            employeeId_vacationTypeId_year_month: {
              employeeId: record.employeeId,
              vacationTypeId: record.vacationTypeId,
              year,
              month,
            },
          },
        });

        // 与 VacationService.deductLeaveBalance 保持同一口径：额度行缺失时不阻断审批通过，
        // 但绝不伪造 totalDays=0 的额度行（那会让「剩余天数」直接变成负数），仅记日志待人工补额度。
        if (!balance) {
          this.logger.error(
            `请假审批通过但休假额度行缺失，未扣减：leaveId=${record.id}, employeeId=${record.employeeId}, vacationTypeId=${record.vacationTypeId}, year=${year}, month=${month}`,
          );
          return;
        }

        const newUsed = new Prisma.Decimal(balance.usedDays).plus(record.days);
        // 锁内复核余额：防止并发审批叠加扣成负数
        if (newUsed.greaterThan(balance.totalDays)) {
          this.logger.error(
            `请假审批通过但休假额度不足，跳过扣减：leaveId=${record.id}, employeeId=${record.employeeId}`,
          );
          return;
        }

        // 调休来源分账（ADR-0044）：按固定顺序拆分本次扣减，写入 sourceBreakdown
        let sourceBreakdown: Record<string, number> | null = null;
        if (record.vacationType?.countsAsCompTime) {
          const changes = await tx.vacationBalanceChange.findMany({
            where: { employeeId: record.employeeId, balance: { vacationTypeId: record.vacationTypeId } },
          });
          const plan = planCompTimeDeduction(aggregateCompTimeBySource(changes), Number(record.days));
          if (Object.keys(plan.breakdown).length > 0) {
            sourceBreakdown = plan.breakdown as Record<string, number>;
          }
        }

        // 流水口径与 VacationService 一致，统一记「剩余天数」（totalDays - usedDays）
        const balanceBefore = new Prisma.Decimal(balance.totalDays).minus(balance.usedDays);
        const balanceAfter = new Prisma.Decimal(balance.totalDays).minus(newUsed);

        await tx.vacationBalance.update({
          where: { id: balance.id },
          data: { usedDays: newUsed },
        });

        await tx.vacationBalanceChange.create({
          data: {
            employeeId: record.employeeId,
            balanceId: balance.id,
            changeType: 'deduction',
            amount: record.days,
            balanceBefore,
            balanceAfter,
            reason: `请假审批通过`,
            ...(sourceBreakdown ? { sourceBreakdown } : {}),
            referenceType: 'leave_record',
            referenceId: record.id,
          },
        });

        deducted = true;
      }),
    );

    if (deducted) {
      this.logger.log(`请假审批通过，扣减假期余额：leaveId=${record.id}, days=${record.days}`);
    }
  }

  private async handleLeaveRejected(instanceId: number) {
    const record = await this.prisma.leaveRecord.findFirst({
      where: { approvalInstanceId: instanceId },
      include: { vacationType: true },
    });
    if (!record) return;

    await this.prisma.$transaction(async (tx) => {
      // 必须以「事务内最新状态」决定是否退款：事件可能在本条记录的「通过」事务
      // 提交前就被读取（那时还是 approving），提交后却仍抢到驳回。若沿用事务外
      // 旧快照判定，就会出现「状态被改成 rejected 但额度没有退回」的永久少退。
      const current = await tx.leaveRecord.findUnique({ where: { id: record.id } });
      if (!current) return;
      // 收紧幂等令牌：仅「审批中/已通过」可驳回；draft/已驳回等状态不应被事件改写
      if (current.status !== 'approving' && current.status !== 'approved') return;

      const claimed = await tx.leaveRecord.updateMany({
        where: { id: record.id, status: current.status },
        data: { status: 'rejected' },
      });
      if (claimed.count === 0) return;

      if (current.status === 'approved') {
        await this.refundLeaveBalance(tx, current);
      }
    });
  }

  private async handleLeaveWithdrawn(instanceId: number) {
    const record = await this.prisma.leaveRecord.findFirst({
      where: { approvalInstanceId: instanceId },
      include: { vacationType: true },
    });
    if (!record) return;

    await this.prisma.$transaction(async (tx) => {
      // 同 handleLeaveRejected：以事务内最新状态判定，避免撤回后额度不退回。
      const current = await tx.leaveRecord.findUnique({ where: { id: record.id } });
      if (!current) return;
      if (current.status !== 'approving' && current.status !== 'approved') return;

      const claimed = await tx.leaveRecord.updateMany({
        where: { id: record.id, status: current.status },
        data: { status: 'draft', approvalInstanceId: null },
      });
      if (claimed.count === 0) return;

      if (current.status === 'approved') {
        await this.refundLeaveBalance(tx, current);
      }
    });
  }

  private async refundLeaveBalance(
    tx: Prisma.TransactionClient,
    record: {
      id: number;
      employeeId: number;
      vacationTypeId: number;
      month?: number | null;
      days: Prisma.Decimal;
      startDate: Date;
    },
  ) {
    // 年份必须与扣减时一致（扣减用 startDate 年份），否则跨年撤回会找不到额度而静默丢失
    const year = record.startDate.getUTCFullYear();
    const month = record.month ?? 0;
    const balance = await tx.vacationBalance.findUnique({
      where: {
        employeeId_vacationTypeId_year_month: {
          employeeId: record.employeeId,
          vacationTypeId: record.vacationTypeId,
          year,
          month,
        },
      },
    });

    if (!balance) return;

    const newUsed = Prisma.Decimal.max(
      new Prisma.Decimal(0),
      new Prisma.Decimal(balance.usedDays).sub(record.days),
    );
    // 口径与扣减一致：流水统一记「剩余天数」（totalDays - usedDays）
    const balanceBefore = new Prisma.Decimal(balance.totalDays).minus(balance.usedDays);
    const balanceAfter = new Prisma.Decimal(balance.totalDays).minus(newUsed);

    await tx.vacationBalance.update({
      where: { id: balance.id },
      data: { usedDays: newUsed },
    });

    // 按原扣减拆分明细退回（ADR-0044）；历史无明细流水按兼容口径退回 overtime
    const originalDeduction = await tx.vacationBalanceChange.findFirst({
      where: { referenceType: 'leave_record', referenceId: record.id, changeType: 'deduction' },
      orderBy: { id: 'desc' },
    });
    const sourceBreakdown = originalDeduction?.sourceBreakdown ?? null;

    await tx.vacationBalanceChange.create({
      data: {
        employeeId: record.employeeId,
        balanceId: balance.id,
        changeType: 'addition',
        amount: record.days,
        balanceBefore,
        balanceAfter,
        reason: '请假驳回/撤回，退回假期',
        ...(sourceBreakdown ? { sourceBreakdown: sourceBreakdown as Prisma.InputJsonValue } : {}),
        referenceType: 'leave_record',
        referenceId: record.id,
      },
    });
  }

  private async handleOvertimeApproved(instanceId: number) {
    const record = await this.prisma.overtimeRecord.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (
      record.status === 'approved' &&
      (record.isCompensated || record.compensation === 'overtime_pay' || record.compensation === 'pending')
    ) {
      return;
    }

    // 离职结算后审批通过：禁止再折算调休/改变补偿方式（绕过离职结算）
    const activeSettlement = await this.prisma.resignSettlement?.findFirst?.({
      where: { employeeId: record.employeeId, voidedAt: null },
    });
    if (activeSettlement) {
      this.logger.error(
        `加班审批通过但员工已完成离职结算，跳过补偿折算：overtimeId=${record.id}, employeeId=${record.employeeId}`,
      );
      if (record.status !== 'approved') {
        await this.prisma.$transaction(async (tx) => {
          await tx.overtimeRecord.updateMany({
            where: { id: record.id, status: { not: 'approved' } },
            data: { status: 'approved', approvedAt: new Date() },
          });
        });
      }
      return;
    }

    // 补偿方式互斥（ADR-0042/0043）：「转加班费」或「保留待选」的加班只标记审批通过，
    // 不折算调休。转加班费由月报 overtimePay*Hours → 算薪单独计算；
    // 保留待选在月报生成（确认前）由员工/人事选择，超期自动转调休。
    if (record.compensation === 'overtime_pay' || record.compensation === 'pending') {
      await this.prisma.$transaction(async (tx) => {
        await tx.overtimeRecord.updateMany({
          where: { id: record.id, status: { not: 'approved' } },
          data: { status: 'approved', approvedAt: new Date() },
        });
      });
      return;
    }

    const compensatoryType = await this.prisma.vacationType.findUnique({
      where: { code: 'compensatory' },
    });
    if (!compensatoryType) {
      this.logger.error(`未找到调休假期类型，无法转换加班: overtimeId=${record.id}`);
      await this.prisma.overtimeRecord.update({
        where: { id: record.id },
        data: { status: 'approved', approvedAt: new Date() },
      });
      return;
    }

    const year = record.overtimeDate.getUTCFullYear();
    const hoursPerDay = await getOvertimeToLeaveHours(this.prisma);
    const days = overtimeHoursToLeaveDays(record.hours, hoursPerDay);
    const isMonthlyComp = isMonthlyDays(compensatoryType.monthlyDays);
    const compMonth = isMonthlyComp ? record.overtimeDate.getUTCMonth() + 1 : 0;

    await this.prisma.$transaction(async (tx) => {
      // 一次性令牌：事件是 fire-and-forget 且可能重复投递（审批回调 + 事件监听
      // 是两条独立路径）。只有把 isCompensated 从 false 抢成 true 的一方才能入账，
      // 否则同一笔加班会被折算两次调休。
      const claimed = await tx.overtimeRecord.updateMany({
        where: { id: record.id, isCompensated: false },
        data: {
          status: 'approved',
          approvedAt: new Date(),
          isCompensated: true,
          compensatedAt: new Date(),
        },
      });
      if (claimed.count === 0) return;

      let balance = await tx.vacationBalance.findUnique({
        where: {
          employeeId_vacationTypeId_year_month: {
            employeeId: record.employeeId,
            vacationTypeId: compensatoryType.id,
            year,
            month: compMonth,
          },
        },
      });

      if (!balance) {
        balance = await tx.vacationBalance.create({
          data: {
            employeeId: record.employeeId,
            vacationTypeId: compensatoryType.id,
            year,
            month: compMonth,
            totalDays: 0,
            usedDays: 0,
          },
        });
      }

      const balanceBefore = new Prisma.Decimal(balance.totalDays).minus(balance.usedDays);
      const newTotal = new Prisma.Decimal(balance.totalDays).plus(days);
      const balanceAfter = newTotal.minus(balance.usedDays);

      await tx.vacationBalance.update({
        where: { id: balance.id },
        data: { totalDays: newTotal },
      });

      await tx.vacationBalanceChange.create({
        data: {
          employeeId: record.employeeId,
          balanceId: balance.id,
          changeType: 'conversion',
          amount: days,
          balanceBefore,
          balanceAfter,
          reason: `加班审批通过转调休 ${record.hours}小时`,
          source: 'overtime',
          referenceType: 'overtime_record',
          referenceId: record.id,
        },
      });
    });

    this.logger.log(`加班审批通过，转换调休：overtimeId=${record.id}, hours=${record.hours}, days=${days}`);
  }

  private async handleOvertimeRejected(instanceId: number) {
    const record = await this.prisma.overtimeRecord.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status === 'rejected') return;

    await this.prisma.$transaction(async (tx) => {
      // 以事务内最新状态为准：并发下该加班可能刚被「通过」并折算过调休，
      // 此时驳回必须一并扣回，否则会留下「已驳回却仍占着调休」的错账。
      const current = await tx.overtimeRecord.findUnique({ where: { id: record.id } });
      if (!current) return;
      if (current.status !== 'approving' && current.status !== 'approved') return;

      const claimed = await tx.overtimeRecord.updateMany({
        where: { id: record.id, status: current.status },
        data: { status: 'rejected' },
      });
      if (claimed.count === 0) return;

      if (current.status === 'approved' && current.isCompensated) {
        await this.revertOvertimeCompensatory(tx, current);
      }
    });
  }

  private async handleOvertimeWithdrawn(instanceId: number) {
    const record = await this.prisma.overtimeRecord.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status !== 'approving' && record.status !== 'approved') return;

    await this.prisma.$transaction(async (tx) => {
      const current = await tx.overtimeRecord.findUnique({ where: { id: record.id } });
      if (!current) return;
      if (current.status !== 'approving' && current.status !== 'approved') return;

      const claimed = await tx.overtimeRecord.updateMany({
        where: { id: record.id, status: current.status },
        data: { status: 'draft', approvalInstanceId: null },
      });
      if (claimed.count === 0) return;

      if (current.status === 'approved' && current.isCompensated) {
        await this.revertOvertimeCompensatory(tx, current);
      }
    });
  }

  private async revertOvertimeCompensatory(
    tx: Prisma.TransactionClient,
    record: { id: number; employeeId: number; hours: Prisma.Decimal; overtimeDate: Date },
  ) {
    // 扣回的一次性令牌：只有确实处于「已兑换」状态的加班才能被扣回，
    // 重复投递的驳回/撤回事件不得二次扣回调休。
    const reverted = await tx.overtimeRecord.updateMany({
      where: { id: record.id, isCompensated: true },
      data: { isCompensated: false, compensatedAt: null },
    });
    if (reverted.count === 0) return;

    const compensatoryType = await tx.vacationType.findUnique({
      where: { code: 'compensatory' },
    });
    if (!compensatoryType) return;

    const year = record.overtimeDate.getUTCFullYear();
    const hoursPerDay = await getOvertimeToLeaveHours(tx);
    const days = overtimeHoursToLeaveDays(record.hours, hoursPerDay);
    const isMonthlyComp = isMonthlyDays(compensatoryType.monthlyDays);
    const compMonth = isMonthlyComp ? record.overtimeDate.getUTCMonth() + 1 : 0;

    const balance = await tx.vacationBalance.findUnique({
      where: {
        employeeId_vacationTypeId_year_month: {
          employeeId: record.employeeId,
          vacationTypeId: compensatoryType.id,
          year,
          month: compMonth,
        },
      },
    });

    if (!balance) return;

    const balanceBefore = new Prisma.Decimal(balance.totalDays).minus(balance.usedDays);
    const newTotal = Prisma.Decimal.max(
      new Prisma.Decimal(0),
      new Prisma.Decimal(balance.totalDays).minus(days),
    );
    const balanceAfter = newTotal.minus(balance.usedDays);

    await tx.vacationBalance.update({
      where: { id: balance.id },
      data: { totalDays: newTotal },
    });

    await tx.vacationBalanceChange.create({
      data: {
        employeeId: record.employeeId,
        balanceId: balance.id,
        changeType: 'deduction',
        amount: days,
        balanceBefore,
        balanceAfter,
        reason: '加班驳回/撤回，扣回调休',
        source: 'overtime',
        referenceType: 'overtime_record',
        referenceId: record.id,
      },
    });
  }

  private async handlePunchMakeupApproved(instanceId: number) {
    const record = await this.prisma.punchMakeup.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status === 'approved') return;

    await this.prisma.$transaction(async (tx) => {
      // 一次性令牌：补卡落库（写 attendanceDaily）只在本监听器发生，
      // 因此必须由「approving → approved」条件更新来决定谁写卡，重复投递不得二次写卡。
      const claimed = await tx.punchMakeup.updateMany({
        where: { id: record.id, status: 'approving' },
        data: { status: 'approved', approvedAt: new Date() },
      });
      if (claimed.count === 0) return;

      const daily = await tx.attendanceDaily.findUnique({
        where: {
          employeeId_workDate: {
            employeeId: record.employeeId,
            workDate: record.punchDate,
          },
        },
      });

      if (daily) {
        const updateData: any = { makeupReason: record.reason };
        let wroteCard = false;

        // 补卡只在该方向确实缺卡时生效：已有真实打卡时既不能覆盖打卡时间，
        // 也不能把真实迟到/早退分钟清零（那等于给迟到洗白）。
        if (record.punchType === 'check_in' && record.makeupTime) {
          if (!daily.firstPunch) {
            updateData.firstPunch = record.makeupTime;
            updateData.punchCount = { increment: 1 };
            updateData.lateMinutes = 0;
            wroteCard = true;
          }
        } else if (record.punchType === 'check_out' && record.makeupTime) {
          if (!daily.lastPunch) {
            updateData.lastPunch = record.makeupTime;
            updateData.punchCount = { increment: 1 };
            updateData.earlyMinutes = 0;
            wroteCard = true;
          }
        }

        // 补卡审批通过写入的打卡记录：报表「原始记录」与补卡结果展示依赖 PunchLog
        if (wroteCard && record.makeupTime) {
          const emp = await tx.employee?.findUnique?.({
            where: { id: record.employeeId },
            select: { employeeNo: true },
          });
          if (emp?.employeeNo) {
            await tx.punchLog?.create?.({
              data: {
                employeeNo: emp.employeeNo,
                deviceNo: '补卡审批',
                punchTime: record.makeupTime,
                punchType: record.punchType === 'check_in' ? 'in' : 'out',
                source: 'makeup',
                status: 'matched',
                resultLabel: '补卡审批通过',
                locationNote: record.reason ?? null,
              },
            });
          }
        }

        const refreshed = await tx.attendanceDaily.update({
          where: { id: daily.id },
          data: updateData,
          select: {
            punchCount: true,
            lateMinutes: true,
            earlyMinutes: true,
            absentMinutes: true,
            leaveDays: true,
            status: true,
          },
        });

        const newStatus = await this.resolveDailyStatusInTx(
          tx,
          record.employeeId,
          record.punchDate,
          refreshed,
        );
        if (newStatus !== daily.status) {
          await tx.attendanceDaily.update({
            where: { id: daily.id },
            data: { status: newStatus },
          });
        }
      }
    });

    this.logger.log(`补卡审批通过，更新考勤日报：makeupId=${record.id}`);
  }

  private async handlePunchMakeupRejected(instanceId: number) {
    const record = await this.prisma.punchMakeup.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;

    await this.prisma.$transaction(async (tx) => {
      // 与请假/加班同一口径：以「事务内最新状态」判定。事件可能在「通过」事务
      // 提交前被读取（那时还是 approving）、提交后却仍抢到驳回；若沿用事务外旧快照
      // 直接改写并回滚，会出现「状态被改成 rejected 但已写入的补卡没有撤回」的错账。
      const current = await tx.punchMakeup.findUnique({ where: { id: record.id } });
      if (!current) return;
      if (current.status !== 'approving' && current.status !== 'approved') return;

      const claimed = await tx.punchMakeup.updateMany({
        where: { id: record.id, status: current.status },
        data: { status: 'rejected' },
      });
      if (claimed.count === 0) return;

      // 已通过的补卡被驳回时，必须把本补卡写入的那次打卡一并撤回
      if (current.status === 'approved') {
        await this.revertPunchMakeupApproval(tx, current);
      }
    });
  }

  private async handlePunchMakeupWithdrawn(instanceId: number) {
    const record = await this.prisma.punchMakeup.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;

    await this.prisma.$transaction(async (tx) => {
      // 同 handlePunchMakeupRejected：状态与是否回滚都按事务内最新值判定
      const current = await tx.punchMakeup.findUnique({ where: { id: record.id } });
      if (!current) return;
      if (current.status !== 'approving' && current.status !== 'approved') return;

      const claimed = await tx.punchMakeup.updateMany({
        where: { id: record.id, status: current.status },
        data: { status: 'draft', approvalInstanceId: null },
      });
      if (claimed.count === 0) return;

      if (current.status === 'approved') {
        await this.revertPunchMakeupApproval(tx, current);
      }
    });
  }

  private async handleLeaveResubmitted(instanceId: number) {
    const record = await this.prisma.leaveRecord.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status === 'approving') return;

    await this.prisma.$transaction(async (tx) => {
      await tx.leaveRecord.update({
        where: { id: record.id },
        data: { status: 'approving' },
      });
    });
  }

  private async handleOvertimeResubmitted(instanceId: number) {
    const record = await this.prisma.overtimeRecord.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status === 'approving') return;

    await this.prisma.$transaction(async (tx) => {
      await tx.overtimeRecord.update({
        where: { id: record.id },
        data: { status: 'approving' },
      });
    });
  }

  private async handlePunchMakeupResubmitted(instanceId: number) {
    const record = await this.prisma.punchMakeup.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status === 'approving') return;

    await this.prisma.$transaction(async (tx) => {
      await tx.punchMakeup.update({
        where: { id: record.id },
        data: { status: 'approving' },
      });
    });
  }

  // -----------------------------------------------------------------
  // 外出 / 出差申请审批回调
  // -----------------------------------------------------------------

  private async handleFieldWorkApproved(instanceId: number, payload?: any) {
    const record = await this.prisma.attendanceFieldWork.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;

    const approverId = payload?.userId ?? payload?.approverId ?? null;
    const claimed = await this.prisma.attendanceFieldWork.updateMany({
      where: { id: record.id, status: 'approving' },
      data: { status: 'approved', approvedAt: new Date(), approverId },
    });
    if (claimed.count > 0) {
      await this.recalcFieldWorkDaily(record);
    }
  }

  private async handleFieldWorkRejected(instanceId: number, payload?: any) {
    const record = await this.prisma.attendanceFieldWork.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;

    const approverId = payload?.userId ?? payload?.approverId ?? null;
    const claimed = await this.prisma.attendanceFieldWork.updateMany({
      where: { id: record.id, status: { in: ['approving', 'approved'] } },
      data: {
        status: 'rejected',
        approverId,
        approvalNote: payload?.comment ?? null,
      },
    });
    if (claimed.count > 0) {
      await this.recalcFieldWorkDaily(record);
    }
  }

  private async handleFieldWorkWithdrawn(instanceId: number) {
    const record = await this.prisma.attendanceFieldWork.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;

    const claimed = await this.prisma.attendanceFieldWork.updateMany({
      where: { id: record.id, status: { in: ['approving', 'approved'] } },
      data: { status: 'cancelled' },
    });
    if (claimed.count > 0) {
      await this.recalcFieldWorkDaily(record);
    }
  }

  private async handleFieldWorkResubmitted(instanceId: number) {
    const record = await this.prisma.attendanceFieldWork.findFirst({
      where: { approvalInstanceId: instanceId },
    });
    if (!record) return;
    if (record.status === 'approving') return;

    await this.prisma.attendanceFieldWork.updateMany({
      where: { id: record.id, status: { not: 'approving' } },
      data: { status: 'approving' },
    });
  }

  /** 审批状态变化后重算该员工被外出/出差覆盖的业务日日报（外出/出差时长汇总依赖重算） */
  private async recalcFieldWorkDaily(record: {
    employeeId: number;
    startTime: Date;
    endTime: Date;
  }) {
    if (!this.dailyService) return;
    try {
      const startDay = beijingBusinessDate(record.startTime);
      const endDay = beijingBusinessDate(record.endTime);
      const endAtMidnight = record.endTime.getTime() === beijingDateTime(endDay, '00:00').getTime();
      const end =
        endAtMidnight && endDay.getTime() > startDay.getTime()
          ? new Date(endDay.getTime() - 86_400_000)
          : endDay;
      await this.dailyService.recalculateForEmployee(
        record.employeeId,
        startDay.toISOString().slice(0, 10),
        end.toISOString().slice(0, 10),
      );
    } catch (err) {
      this.logger.warn(
        `外出/出差审批状态变化后重算日报失败：employeeId=${record.employeeId}, ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async revertPunchMakeupApproval(
    tx: any,
    record: {
      id: number;
      employeeId: number;
      punchDate: Date;
      punchType: string;
      makeupTime?: Date | null;
    },
  ) {
    // 补卡审批通过写入的 PunchLog 同步作废：保留原始记录但标记无效，避免报表仍显示有效补卡
    if (record.makeupTime) {
      const emp = await tx.employee?.findUnique?.({
        where: { id: record.employeeId },
        select: { employeeNo: true },
      });
      if (emp?.employeeNo) {
        await tx.punchLog?.updateMany?.({
          where: {
            employeeNo: emp.employeeNo,
            punchTime: record.makeupTime,
            deviceNo: '补卡审批',
            source: 'makeup',
          },
          data: { status: 'ignored', resultLabel: '打卡无效:此记录已被更新' },
        });
      }
    }

    const daily = await tx.attendanceDaily.findUnique({
      where: {
        employeeId_workDate: {
          employeeId: record.employeeId,
          workDate: record.punchDate,
        },
      },
    });
    if (!daily) return;

    // 只有「审批时确实由本补卡写入」的打卡才能被撤回清除。审批时若该方向已有
    // 真实打卡则不会覆盖，撤回时若无条件清空会把真实打卡一并抹掉，并让
    // punchCount 减到与真实打卡数不符（甚至为负）。
    const writtenByThisMakeup = (current: Date | null | undefined) =>
      !!record.makeupTime && !!current && current.getTime() === record.makeupTime.getTime();

    const updateData: any = {};
    if (record.punchType === 'check_in') {
      if (writtenByThisMakeup(daily.firstPunch)) {
        updateData.firstPunch = null;
        updateData.punchCount = { decrement: 1 };
      }
    } else if (record.punchType === 'check_out') {
      if (writtenByThisMakeup(daily.lastPunch)) {
        updateData.lastPunch = null;
        updateData.punchCount = { decrement: 1 };
      }
    }

    if (Object.keys(updateData).length > 0) {
      const refreshed = await tx.attendanceDaily.update({
        where: { id: daily.id },
        data: updateData,
        select: {
          punchCount: true,
          lateMinutes: true,
          earlyMinutes: true,
          absentMinutes: true,
          leaveDays: true,
          status: true,
        },
      });

      const newStatus = await this.resolveDailyStatusInTx(
        tx,
        record.employeeId,
        record.punchDate,
        refreshed,
      );
      if (newStatus !== daily.status) {
        await tx.attendanceDaily.update({
          where: { id: daily.id },
          data: { status: newStatus },
        });
      }
    }
  }

  /**
   * 重算日报状态 —— 与「日报生成」共用 `resolveDailyStatus` 唯一口径。
   *
   * 休息日/法定节假日标记与当日已批补卡数必须一并喂进去：否则周末行会被重算洗成
   * 缺勤（虚增月报缺勤天数、多扣薪），补卡行的 makeup 标记也会被抹掉。
   */
  private async resolveDailyStatusInTx(
    tx: any,
    employeeId: number,
    workDate: Date,
    daily: DailyStatusInput,
  ) {
    const calendar = await loadHolidayCalendar(tx, workDate, workDate);
    const { isWeekend, isHoliday } = dayTypeFlags(workDate, calendar);
    const makeupCount = await tx.punchMakeup.count({
      where: { employeeId, punchDate: workDate, status: 'approved' },
    });
    return resolveDailyStatus({ ...daily, isWeekend, isHoliday, makeupCount });
  }
}

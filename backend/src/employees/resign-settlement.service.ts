import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ERROR_CODES } from '../common/error-codes';
import {
  loadOvertimeRuleContext,
  resolveOvertimeRuleFromContext,
  resolvePendingAction,
} from '../attendance/overtime-rules';
import {
  aggregateCompTimeBySource,
  parseCashableSources,
} from '../attendance/engine/comp-time-ledger';
import { getOvertimeToLeaveHours, overtimeHoursToLeaveDays } from '../attendance/overtime-conversion';
import { isMonthlyDays } from '../attendance/vacation-monthly';

const RESIGN_PENDING_ACTION_KEY = 'attendance.resign_pending_action';
const CASHOUT_RATE_KEY = 'attendance.comp_time_cashout_rate';
const CASHABLE_SOURCES_KEY = 'attendance.comp_time_cashable_sources';

/**
 * 离职结算（ADR-0044）。
 *
 * 幂等：resignSettlement.employeeId 唯一，重复触发直接返回既有结算单。
 * 结算内容：
 *  1) 已批「保留待选」加班强制确定（员工有效策略优先，keep 回退 resignPendingAction 默认转加班费）；
 *  2) 剩余调休按来源处理：可折现来源按 天数 × (月基本工资 ÷ 21.75) × 折现系数 折现，
 *     不可折现来源清零；均写 deduction 流水并清空余额，避免离职后残留额度。
 */
@Injectable()
export class ResignSettlementService {
  constructor(private readonly prisma: PrismaService) {}

  async get(employeeId: number) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true,
        employeeNo: true,
        name: true,
        status: true,
        resignDate: true,
        salary: true,
        departmentId: true,
      },
    });
    if (!employee) {
      throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '员工不存在' });
    }
    const settlement = await this.prisma.resignSettlement.findFirst({
      where: { employeeId, voidedAt: null },
      orderBy: { id: 'desc' },
    });
    return { employee, settlement };
  }

  /** 员工复职时作废其有效离职结算单（保留历史记录可追溯，不删除） */
  async voidActiveForRehire(employeeId: number, userId?: number) {
    const result = await this.prisma.resignSettlement.updateMany({
      where: { employeeId, voidedAt: null },
      data: { voidedAt: new Date(), voidedBy: userId ?? null },
    });
    return { voided: result.count };
  }

  async settle(employeeId: number, userId?: number) {
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee) {
      throw new NotFoundException({ code: ERROR_CODES.EMPLOYEE_NOT_FOUND, message: '员工不存在' });
    }
    const existing = await this.prisma.resignSettlement.findFirst({
      where: { employeeId, voidedAt: null },
    });
    if (existing) return existing;

    if (!employee.resignDate || employee.status !== 'resigned') {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.EMPLOYEE_NOT_RESIGNED,
        message: '员工未离职，无法办理离职结算',
      });
    }
    const resignDate = new Date(employee.resignDate);

    const settingRows = await this.prisma.systemSetting.findMany({
      where: {
        key: {
          in: [RESIGN_PENDING_ACTION_KEY, CASHOUT_RATE_KEY, CASHABLE_SOURCES_KEY],
        },
      },
    });
    const settingMap = new Map<string, string>();
    for (const row of settingRows ?? []) settingMap.set(row.key, row.value);

    const resignPendingAction =
      settingMap.get(RESIGN_PENDING_ACTION_KEY) === 'comp_time' ? 'comp_time' : 'overtime_pay';
    const rateRaw = Number(settingMap.get(CASHOUT_RATE_KEY) ?? 1);
    const cashoutRate = Number.isFinite(rateRaw) && rateRaw >= 0 && rateRaw <= 5 ? rateRaw : 1;
    const cashableSources = parseCashableSources(settingMap.get(CASHABLE_SOURCES_KEY));

    const ruleCtx = await loadOvertimeRuleContext(this.prisma, [employeeId]);
    const rule = resolveOvertimeRuleFromContext(ruleCtx, employeeId);
    const pendingAction = resolvePendingAction(rule, resignPendingAction);

    const resignMonth = resignDate.toISOString().slice(0, 7);
    const [compensatoryType, pendingRecords, unapprovedRecords, salaryAdj] = await Promise.all([
      this.prisma.vacationType.findUnique({ where: { code: 'compensatory' } }),
      this.prisma.overtimeRecord.findMany({
        where: {
          employeeId,
          status: 'approved',
          compensation: 'pending',
          overtimeDate: { lte: resignDate },
        },
        select: { id: true, employeeId: true, overtimeDate: true, hours: true },
      }),
      // ADR-0044 优化：离职日前已提交未审批的加班须先审批通过或作废，阻断结算
      this.prisma.overtimeRecord.findMany({
        where: {
          employeeId,
          status: { in: ['pending', 'approving'] },
          overtimeDate: { lte: resignDate },
        },
        select: { id: true, overtimeDate: true },
      }),
      // 离职月生效薪资与算薪口径一致（生效月 ≤ 离职月的最新一条调整）
      this.prisma.salaryAdjustment.findFirst({
        where: { employeeId, effectiveMonth: { lte: resignMonth } },
        orderBy: [{ effectiveMonth: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);

    if (unapprovedRecords.length > 0) {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.OVERTIME_STATUS_INVALID,
        message: `存在 ${unapprovedRecords.length} 条未审批的加班申请，请先审批通过或驳回后再办理离职结算`,
      });
    }

    const effectiveSalary = new Prisma.Decimal(salaryAdj ? salaryAdj.amount : (employee.salary ?? 0));

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingTx = await tx.resignSettlement.findFirst({
          where: { employeeId, voidedAt: null },
        });
        if (existingTx) return existingTx;

        let overtimePayHours = new Prisma.Decimal(0);

        // 1. 保留待选加班强制结算
        if (pendingAction === 'overtime_pay') {
          for (const record of pendingRecords) {
            const claimed = await tx.overtimeRecord.updateMany({
              where: { id: record.id, compensation: 'pending' },
              data: { compensation: 'overtime_pay' },
            });
            if (claimed.count > 0) {
              overtimePayHours = overtimePayHours.plus(record.hours);
            }
          }
        } else if (compensatoryType) {
          const hoursPerDay = await getOvertimeToLeaveHours(tx);
          const isMonthlyComp = isMonthlyDays(compensatoryType.monthlyDays);
          for (const record of pendingRecords) {
            const claimed = await tx.overtimeRecord.updateMany({
              where: { id: record.id, compensation: 'pending', isCompensated: false },
              data: { compensation: 'comp_time', isCompensated: true, compensatedAt: new Date() },
            });
            if (claimed.count === 0) continue;

            const days = overtimeHoursToLeaveDays(record.hours, hoursPerDay);
            const year = record.overtimeDate.getUTCFullYear();
            const month = isMonthlyComp ? record.overtimeDate.getUTCMonth() + 1 : 0;
            let balance = await tx.vacationBalance.findUnique({
              where: {
                employeeId_vacationTypeId_year_month: {
                  employeeId,
                  vacationTypeId: compensatoryType.id,
                  year,
                  month,
                },
              },
            });
            if (!balance) {
              balance = await tx.vacationBalance.create({
                data: {
                  employeeId,
                  vacationTypeId: compensatoryType.id,
                  year,
                  month,
                  totalDays: 0,
                  usedDays: 0,
                },
              });
            }
            const balanceBefore = new Prisma.Decimal(balance.totalDays).minus(balance.usedDays);
            const newTotal = new Prisma.Decimal(balance.totalDays).plus(days);
            const balanceAfter = newTotal.minus(balance.usedDays);
            await tx.vacationBalance.update({ where: { id: balance.id }, data: { totalDays: newTotal } });
            await tx.vacationBalanceChange.create({
              data: {
                employeeId,
                balanceId: balance.id,
                changeType: 'conversion',
                amount: days,
                balanceBefore,
                balanceAfter,
                reason: `离职结算保留待选转调休 ${record.hours}小时`,
                source: 'overtime',
                referenceType: 'overtime_record',
                referenceId: record.id,
                createdBy: userId ?? null,
              },
            });
          }
        }

        // 先建结算单拿到 id，后续清零流水引用它。
        // 复职后再次离职且离职日期相同：复用原（已作废）结算单并刷新内容，保持唯一键幂等。
        const sameDateSettlement = await tx.resignSettlement.findFirst({
          where: { employeeId, resignDate },
        });
        const initialSettlementData = {
          employeeId,
          resignDate,
          overtimePayHours,
          cashoutDays: new Prisma.Decimal(0),
          cashoutAmount: new Prisma.Decimal(0),
          clearedDays: new Prisma.Decimal(0),
          detail: { pendingAction, cashoutRate, cashableSources, sources: [] },
          settledBy: userId ?? null,
          voidedAt: null,
          voidedBy: null,
        };
        let settlement = sameDateSettlement
          ? await tx.resignSettlement.update({
              where: { id: sameDateSettlement.id },
              data: initialSettlementData,
            })
          : await tx.resignSettlement.create({ data: initialSettlementData });

        let cashoutDays = new Prisma.Decimal(0);
        let clearedDays = new Prisma.Decimal(0);
        let cashoutAmount = new Prisma.Decimal(0);
        const sourceDetails: Array<Record<string, unknown>> = [];

        // 2. 剩余调休按来源处理
        if (compensatoryType) {
          const changes = await tx.vacationBalanceChange.findMany({
            where: { employeeId, balance: { vacationTypeId: compensatoryType.id } },
            select: {
              changeType: true,
              amount: true,
              source: true,
              sourceBreakdown: true,
              referenceType: true,
            },
          });
          const bySource = aggregateCompTimeBySource(changes);
          const dailyWage = effectiveSalary.dividedBy(21.75);

          const balances = await tx.vacationBalance.findMany({
            where: { employeeId, vacationTypeId: compensatoryType.id },
            orderBy: [{ year: 'asc' }, { month: 'asc' }],
          });
          const remainingByBalance = balances.map((b) => ({
            id: b.id,
            remaining: new Prisma.Decimal(b.totalDays).minus(b.usedDays),
          }));

          for (const item of bySource) {
            if (item.balanceDays <= 0) {
              sourceDetails.push({
                source: item.source,
                accruedDays: item.accruedDays,
                usedDays: item.usedDays,
                balanceDays: item.balanceDays,
                cashable: cashableSources.includes(item.source),
                cashoutDays: 0,
                cashoutAmount: 0,
                clearedDays: 0,
              });
              continue;
            }
            const balanceDays = new Prisma.Decimal(item.balanceDays);
            const cashable = cashableSources.includes(item.source);
            let sourceCashoutDays = new Prisma.Decimal(0);
            let sourceCashoutAmount = new Prisma.Decimal(0);
            let sourceClearedDays = new Prisma.Decimal(0);

            if (cashable) {
              sourceCashoutDays = balanceDays;
              sourceCashoutAmount = balanceDays
                .times(dailyWage)
                .times(cashoutRate)
                .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
              cashoutDays = cashoutDays.plus(sourceCashoutDays);
              cashoutAmount = cashoutAmount.plus(sourceCashoutAmount);
            } else {
              sourceClearedDays = balanceDays;
              clearedDays = clearedDays.plus(sourceClearedDays);
            }

            // 清零该来源剩余额度（折现与作废均消耗额度，避免离职后残留）
            let toClear = balanceDays;
            for (const row of remainingByBalance) {
              if (toClear.lte(0)) break;
              if (row.remaining.lte(0)) continue;
              const take = Prisma.Decimal.min(row.remaining, toClear);
              if (take.lte(0)) continue;
              const bal = balances.find((b) => b.id === row.id)!;
              const previousUsed = new Prisma.Decimal(bal.usedDays);
              const newUsed = previousUsed.plus(take);
              await tx.vacationBalance.update({
                where: { id: bal.id },
                data: { usedDays: newUsed },
              });
              // 同一余额行可能被多个来源连续扣减，更新本地快照避免 usedDays 被覆盖回旧值
              bal.usedDays = newUsed;
              await tx.vacationBalanceChange.create({
                data: {
                  employeeId,
                  balanceId: bal.id,
                  changeType: 'deduction',
                  amount: take,
                  balanceBefore: new Prisma.Decimal(bal.totalDays).minus(previousUsed),
                  balanceAfter: new Prisma.Decimal(bal.totalDays).minus(newUsed),
                  reason: cashable ? '离职结算调休折现' : '离职结算清零',
                  source: item.source,
                  sourceBreakdown: { [item.source]: take.toNumber() } as Prisma.InputJsonValue,
                  referenceType: 'resign_settlement',
                  referenceId: settlement.id,
                  createdBy: userId ?? null,
                },
              });
              row.remaining = row.remaining.minus(take);
              toClear = toClear.minus(take);
            }

            sourceDetails.push({
              source: item.source,
              accruedDays: item.accruedDays,
              usedDays: item.usedDays,
              balanceDays: item.balanceDays,
              cashable,
              cashoutDays: sourceCashoutDays.toNumber(),
              cashoutAmount: sourceCashoutAmount.toNumber(),
              clearedDays: sourceClearedDays.toNumber(),
            });
          }
        }

        settlement = await tx.resignSettlement.update({
          where: { id: settlement.id },
          data: {
            cashoutDays,
            cashoutAmount,
            clearedDays,
            detail: {
              pendingAction,
              cashoutRate,
              cashableSources,
              sources: sourceDetails,
            } as Prisma.InputJsonValue,
          },
        });
        return settlement;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const again = await this.prisma.resignSettlement.findFirst({
          where: { employeeId, voidedAt: null },
        });
        if (again) return again;
      }
      throw err;
    }
  }
}

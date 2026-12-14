// 参保管理服务（社保公积金）：方案 + 员工参保登记的唯一管理入口。
//
// 背景：SocialInsurancePlan / SocialInsuranceEnrollment 表早已建好但零消费
// （算薪此前对全员一刀切固定扣 500）。本服务补上管理入口，社保金额计算
// 委托 payroll/engine/social-insurance.ts（口径单一来源），算薪批次
// payroll.service.createRun 按参保记录扣个人承担部分 —— 有的人有五险、有的人没有。
//
// 口径：
//  - 方案 rates 结构在保存时校验（险种编码 → { company, personal }，百分比 0~100），
//    引擎只信任已校验的形状，结构异常时返回全 0 而不是崩掉算薪
//  - 参保登记唯一键 (employeeId, month)：month 为申报月份（可空 = 历史登记，不参与唯一约束）
//  - 登记时按方案现场计算各险种金额写入 amounts JSON，算薪优先取当月申报值

import { Injectable, ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { computeInsuranceAmounts, type InsuranceRates } from './engine/social-insurance';
import { ERROR_CODES } from '../common/error-codes';

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const ENROLLMENT_STATUSES = ['pending', 'insured', 'stopping', 'stopped'];

/** 校验 rates JSON：非空对象，每项 { company?, personal? } 为 0~100 的数字 */
function validateRates(rates: unknown): InsuranceRates {
  if (!rates || typeof rates !== 'object' || Array.isArray(rates) || Object.keys(rates).length === 0) {
    throw new BadRequestException({
      code: ERROR_CODES.PARAM_INVALID,
      message: '险种比例不能为空，至少配置一个险种',
    });
  }
  for (const [code, pair] of Object.entries(rates as Record<string, unknown>)) {
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: `险种 ${code} 的比例结构不合法`,
      });
    }
    for (const side of ['company', 'personal'] as const) {
      const raw = (pair as Record<string, unknown>)[side];
      if (raw === undefined || raw === null) continue;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        throw new BadRequestException({
          code: ERROR_CODES.PARAM_INVALID,
          message: `险种 ${code} 的 ${side} 比例必须是 0~100 之间的数字（百分比）`,
        });
      }
    }
  }
  return rates as InsuranceRates;
}

function numeric(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '基数上下限必须是非负数字' });
  }
  return n;
}

function assertMonth(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const s = String(value);
  if (!MONTH_PATTERN.test(s)) {
    throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: `${label}格式不合法，应为 YYYY-MM` });
  }
  return s;
}

@Injectable()
export class SocialInsuranceService {
  constructor(private readonly prisma: PrismaService) {}

  // ===== 参保方案 =====

  async listPlans() {
    return this.prisma.socialInsurancePlan.findMany({
      orderBy: [{ status: 'asc' }, { id: 'asc' }],
    });
  }

  async createPlan(data: {
    code: string;
    name: string;
    city: string;
    rates: unknown;
    baseMin: unknown;
    baseMax: unknown;
    description?: string;
  }) {
    const rates = validateRates(data.rates);
    const baseMin = numeric(data.baseMin);
    const baseMax = numeric(data.baseMax);
    if (baseMin > baseMax) {
      throw new BadRequestException({
        code: ERROR_CODES.PARAM_INVALID,
        message: '缴费基数下限不能大于上限',
      });
    }
    const existing = await this.prisma.socialInsurancePlan.findUnique({ where: { code: data.code } });
    if (existing) {
      throw new ConflictException({ code: ERROR_CODES.SOCIAL_PLAN_DUPLICATE, detail: `编码 ${data.code}` });
    }
    return this.prisma.socialInsurancePlan.create({
      data: {
        code: data.code,
        name: data.name,
        city: data.city,
        rates: rates as Prisma.InputJsonValue,
        baseMin: new Prisma.Decimal(baseMin),
        baseMax: new Prisma.Decimal(baseMax),
        description: data.description,
      },
    });
  }

  async updatePlan(
    id: number,
    data: { name?: string; city?: string; rates?: unknown; baseMin?: unknown; baseMax?: unknown; status?: string; description?: string },
  ) {
    const plan = await this.prisma.socialInsurancePlan.findUnique({ where: { id } });
    if (!plan) {
      throw new NotFoundException({ code: ERROR_CODES.SOCIAL_PLAN_NOT_FOUND, detail: `方案 id=${id}` });
    }
    const patch: Prisma.SocialInsurancePlanUpdateInput = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.city !== undefined) patch.city = data.city;
    if (data.description !== undefined) patch.description = data.description;
    if (data.status !== undefined) patch.status = data.status;
    if (data.rates !== undefined) patch.rates = validateRates(data.rates) as Prisma.InputJsonValue;
    if (data.baseMin !== undefined || data.baseMax !== undefined) {
      const baseMin = data.baseMin !== undefined ? numeric(data.baseMin) : Number(plan.baseMin);
      const baseMax = data.baseMax !== undefined ? numeric(data.baseMax) : Number(plan.baseMax);
      if (baseMin > baseMax) {
        throw new BadRequestException({
          code: ERROR_CODES.PARAM_INVALID,
          message: '缴费基数下限不能大于上限',
        });
      }
      patch.baseMin = new Prisma.Decimal(baseMin);
      patch.baseMax = new Prisma.Decimal(baseMax);
    }
    return this.prisma.socialInsurancePlan.update({ where: { id }, data: patch });
  }

  /** 按方案与申报基数预演各险种金额（参保/改基数的确认弹窗用） */
  async previewAmounts(planId: number, baseAmount: number) {
    const plan = await this.prisma.socialInsurancePlan.findUnique({ where: { id: planId } });
    if (!plan) {
      throw new NotFoundException({ code: ERROR_CODES.SOCIAL_PLAN_NOT_FOUND, detail: `方案 id=${planId}` });
    }
    return computeInsuranceAmounts(
      plan.rates as InsuranceRates,
      Number(baseAmount),
      Number(plan.baseMin),
      Number(plan.baseMax),
    );
  }

  // ===== 员工参保登记 =====

  async listEnrollments(params: { month?: string; status?: string; employeeId?: number }) {
    const where: Prisma.SocialInsuranceEnrollmentWhereInput = {};
    if (params.month) where.month = params.month;
    if (params.status) where.status = params.status;
    if (params.employeeId) where.employeeId = params.employeeId;
    return this.prisma.socialInsuranceEnrollment.findMany({
      where,
      include: {
        employee: { select: { id: true, employeeNo: true, name: true, department: { select: { id: true, name: true } } } },
        plan: { select: { id: true, code: true, name: true, city: true } },
      },
      orderBy: [{ month: 'desc' }, { id: 'desc' }],
    });
  }

  async saveEnrollment(data: {
    employeeId: number;
    planId: number;
    baseAmount: unknown;
    startMonth: string;
    month?: string;
    paymentMethod?: string;
    status?: string;
    remark?: string;
  }) {
    const employee = await this.prisma.employee.findUnique({ where: { id: data.employeeId } });
    if (!employee || employee.status === 'resigned' || employee.status === 'retired') {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, detail: '员工不存在或已离职' });
    }
    const plan = await this.prisma.socialInsurancePlan.findUnique({ where: { id: data.planId } });
    if (!plan || plan.status !== 'active') {
      throw new NotFoundException({ code: ERROR_CODES.SOCIAL_PLAN_NOT_FOUND, detail: `方案 id=${data.planId}` });
    }
    const baseAmount = numeric(data.baseAmount);
    if (baseAmount <= 0) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, detail: '缴费基数必须大于 0' });
    }
    const startMonth = assertMonth(data.startMonth, '起缴月份');
    if (!startMonth) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, detail: '起缴月份必填' });
    }
    const month = assertMonth(data.month, '申报月份');
    if (data.status !== undefined && !ENROLLMENT_STATUSES.includes(data.status)) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, detail: `参保状态只能是 ${ENROLLMENT_STATUSES.join('/')}` });
    }

    // 金额按方案现场计算（基数夹上下限），个人承担合计与工资条扣款同口径
    const result = computeInsuranceAmounts(plan.rates as InsuranceRates, baseAmount, Number(plan.baseMin), Number(plan.baseMax));

    // 唯一键 (employeeId, month)：有申报月份才查重；month=null 的历史登记不参与唯一约束
    if (month) {
      const existing = await this.prisma.socialInsuranceEnrollment.findUnique({
        where: { employeeId_month: { employeeId: data.employeeId, month } },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException({ code: ERROR_CODES.SOCIAL_ENROLLMENT_CONFLICT, detail: `员工 ${employee.name} ${month}` });
      }
    }

    const created = await this.prisma.socialInsuranceEnrollment.create({
      data: {
        employeeId: data.employeeId,
        planId: data.planId,
        baseAmount: new Prisma.Decimal(baseAmount),
        startMonth,
        month: month ?? null,
        paymentMethod: data.paymentMethod ?? 'self',
        status: data.status ?? 'insured',
        remark: data.remark,
        amounts: result.amounts as Prisma.InputJsonValue,
      },
    });
    return { ...created, amounts: { ...result.amounts, personalTotal: result.personalTotal }, effectiveBase: result.effectiveBase };
  }

  async updateEnrollment(
    id: number,
    data: { baseAmount?: unknown; status?: string; remark?: string; paymentMethod?: string },
  ) {
    const existing = await this.prisma.socialInsuranceEnrollment.findUnique({
      where: { id },
      include: { plan: { select: { rates: true, baseMin: true, baseMax: true } } },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.SOCIAL_PLAN_NOT_FOUND, detail: `参保记录 id=${id}` });
    }
    const patch: Prisma.SocialInsuranceEnrollmentUpdateInput = {};
    let baseAmount = Number(existing.baseAmount);
    if (data.baseAmount !== undefined) {
      baseAmount = numeric(data.baseAmount);
      if (baseAmount <= 0) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, detail: '缴费基数必须大于 0' });
      }
      patch.baseAmount = new Prisma.Decimal(baseAmount);
    }
    if (data.status !== undefined) {
      if (!ENROLLMENT_STATUSES.includes(data.status)) {
        throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, detail: `参保状态只能是 ${ENROLLMENT_STATUSES.join('/')}` });
      }
      patch.status = data.status;
    }
    if (data.remark !== undefined) patch.remark = data.remark;
    if (data.paymentMethod !== undefined) patch.paymentMethod = data.paymentMethod;

    // 基数变更 → 金额按方案重算，保证 amounts 与基数一致
    if (patch.baseAmount !== undefined && existing.plan) {
      const result = computeInsuranceAmounts(
        existing.plan.rates as InsuranceRates,
        baseAmount,
        Number(existing.plan.baseMin),
        Number(existing.plan.baseMax),
      );
      patch.amounts = result.amounts as Prisma.InputJsonValue;
    }
    return this.prisma.socialInsuranceEnrollment.update({ where: { id }, data: patch });
  }
}

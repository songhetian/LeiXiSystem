// 参保管理服务用例（TDD）
//
// 背景：SocialInsurancePlan / SocialInsuranceEnrollment 表早已建好但零消费。
// 本服务是参保方案与员工参保登记的唯一管理入口，社保金额计算委托
// payroll/engine/social-insurance.ts（口径单一来源），算薪批次按
// 参保记录扣个人承担部分（payroll.service.createRun）。

import { ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { SocialInsuranceService } from './social-insurance.service';
import { messageOf } from '../common/error-messages';
import { ERROR_CODES } from '../common/error-codes';
import { toCents } from '../common/money.util';

/** 各险种比例（百分比）—— 与 seed 演示方案同构 */
const demoRates = {
  pension: { company: 16, personal: 8 },
  medical: { company: 8, personal: 2 },
  unemployment: { company: 0.5, personal: 0.5 },
  injury: { company: 0.4, personal: 0 },
  maternity: { company: 0.8, personal: 0 },
  housing_fund: { company: 12, personal: 12 },
};

function createMockPrisma() {
  return {
    socialInsurancePlan: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 1 }),
      update: jest.fn().mockResolvedValue({ id: 1 }),
    },
    socialInsuranceEnrollment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 1 }),
      update: jest.fn().mockResolvedValue({ id: 1 }),
    },
    employee: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
  };
}

function createService(prisma = createMockPrisma()) {
  return { service: new SocialInsuranceService(prisma as any), prisma };
}

function catchPayload(fn: () => Promise<unknown>) {
  return fn().then(
    () => {
      throw new Error('expected rejection');
    },
    (e) => e.response ?? e,
  );
}

describe('SocialInsuranceService — 参保方案', () => {
  it('创建方案：rates 合法、baseMin<=baseMax → 落库', async () => {
    const { service, prisma } = createService();

    await service.createPlan({
      code: 'BJ-2026',
      name: '北京社保公积金',
      city: '北京',
      rates: demoRates,
      baseMin: 4000,
      baseMax: 20000,
    });

    expect(prisma.socialInsurancePlan.create).toHaveBeenCalled();
  });

  it('方案编码重复 → 409 SOCIAL_PLAN_DUPLICATE（中央文案「参保方案编码已存在」）', async () => {
    const { service, prisma } = createService();
    prisma.socialInsurancePlan.findUnique.mockResolvedValue({ id: 9 });

    const payload = await catchPayload(() =>
      service.createPlan({
        code: 'BJ-2026',
        name: '北京社保公积金',
        city: '北京',
        rates: demoRates,
        baseMin: 4000,
        baseMax: 20000,
      }),
    );

    expect(payload.code).toBe(ERROR_CODES.SOCIAL_PLAN_DUPLICATE);
    expect(messageOf(ERROR_CODES.SOCIAL_PLAN_DUPLICATE)).toBe('参保方案编码已存在');
  });

  it('rates 结构非法（空对象 / 非数字比例 / 比例超过 100）→ 400', async () => {
    const { service } = createService();

    await expect(
      service.createPlan({ code: 'X1', name: 'x', city: 'x', rates: {}, baseMin: 0, baseMax: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.createPlan({
        code: 'X2',
        name: 'x',
        city: 'x',
        rates: { pension: { company: 16, personal: 'abc' } },
        baseMin: 0,
        baseMax: 0,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.createPlan({
        code: 'X3',
        name: 'x',
        city: 'x',
        rates: { pension: { company: 120, personal: 8 } },
        baseMin: 0,
        baseMax: 0,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('baseMin > baseMax → 400（上下限写反）', async () => {
    const { service } = createService();

    await expect(
      service.createPlan({
        code: 'X4',
        name: 'x',
        city: 'x',
        rates: demoRates,
        baseMin: 20000,
        baseMax: 4000,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('preview：按方案与申报基数返回各险种金额与个人合计（委托社保引擎）', async () => {
    const { service, prisma } = createService();
    prisma.socialInsurancePlan.findUnique.mockResolvedValue({
      id: 1,
      rates: demoRates,
      baseMin: '4000',
      baseMax: '20000',
    });

    const r = await service.previewAmounts(1, 5000);

    expect(r.effectiveBase).toBe(5000);
    expect(r.amounts.pension.personal).toBe(400);
    // 400+100+25+0+0+600
    expect(toCents(r.personalTotal)).toBe(toCents(1125));
  });

  it('preview：方案不存在 → 404 SOCIAL_PLAN_NOT_FOUND', async () => {
    const { service, prisma } = createService();

    const payload = await catchPayload(() => service.previewAmounts(99, 5000));

    expect(payload.code).toBe(ERROR_CODES.SOCIAL_PLAN_NOT_FOUND);
    expect(messageOf(ERROR_CODES.SOCIAL_PLAN_NOT_FOUND)).toBe('参保方案不存在或已停用');
  });
});

describe('SocialInsuranceService — 员工参保登记', () => {
  const validInput = {
    employeeId: 7,
    planId: 1,
    baseAmount: 5000,
    startMonth: '2025-01',
    month: '2025-01',
  };

  it('创建参保登记：员工与方案存在 → 落库；金额按方案现场计算（未申报月）', async () => {
    const { service, prisma } = createService();
    prisma.employee.findUnique.mockResolvedValue({ id: 7, status: 'active' });
    prisma.socialInsurancePlan.findUnique.mockResolvedValue({
      id: 1,
      status: 'active',
      rates: demoRates,
      baseMin: '4000',
      baseMax: '20000',
    });
    prisma.socialInsuranceEnrollment.findUnique.mockResolvedValue(null);

    const r = await service.saveEnrollment(validInput);

    // 个人合计 1125 写进 amounts JSON（与工资条扣款一致）
    expect(r.amounts.personalTotal).toBe(1125);
    expect(prisma.socialInsuranceEnrollment.create).toHaveBeenCalled();
  });

  it('员工不存在 / 已离职 → 400', async () => {
    const { service, prisma } = createService();
    prisma.employee.findUnique.mockResolvedValue(null);

    await expect(service.saveEnrollment(validInput)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('方案不存在 / 已停用 → 404 SOCIAL_PLAN_NOT_FOUND', async () => {
    const { service, prisma } = createService();
    prisma.employee.findUnique.mockResolvedValue({ id: 7, status: 'active' });
    prisma.socialInsurancePlan.findUnique.mockResolvedValue({ id: 1, status: 'disabled', rates: demoRates, baseMin: 0, baseMax: 0 });

    const payload = await catchPayload(() => service.saveEnrollment(validInput));

    expect(payload.code).toBe(ERROR_CODES.SOCIAL_PLAN_NOT_FOUND);
  });

  it('同员工同月份已有登记 → 409 SOCIAL_ENROLLMENT_CONFLICT（P2002 兜底）', async () => {
    const { service, prisma } = createService();
    prisma.employee.findUnique.mockResolvedValue({ id: 7, status: 'active' });
    prisma.socialInsurancePlan.findUnique.mockResolvedValue({
      id: 1,
      status: 'active',
      rates: demoRates,
      baseMin: '4000',
      baseMax: '20000',
    });
    prisma.socialInsuranceEnrollment.findUnique.mockResolvedValue({ id: 5 });

    const payload = await catchPayload(() => service.saveEnrollment(validInput));

    expect(payload.code).toBe(ERROR_CODES.SOCIAL_ENROLLMENT_CONFLICT);
    expect(messageOf(ERROR_CODES.SOCIAL_ENROLLMENT_CONFLICT)).toBe(
      '该员工该月份已存在参保记录，可直接编辑原记录',
    );
  });

  it('listEnrollments：include 员工与方案，管理页一屏可见基数/险种金额', async () => {
    const { service, prisma } = createService();

    await service.listEnrollments({ month: '2025-01' });

    const arg = prisma.socialInsuranceEnrollment.findMany.mock.calls[0][0];
    expect(arg.where.month).toBe('2025-01');
    expect(arg.include.employee).toBeTruthy();
    expect(arg.include.plan).toBeTruthy();
  });
});

import {
  loadOvertimeRuleContext,
  resolveOvertimeRule,
  resolveOvertimeRuleFromContext,
  resolvePendingAction,
  type OvertimeRuleContext,
} from './overtime-rules';
import { resolveEffectiveRates } from './overtime-rates';
import { OvertimeRulesService } from './overtime-rules.service';

describe('overtime-rules · 加班补偿三级配置解析（ADR-0044）', () => {
  it('有效倍率 = 日类型覆盖 ?? 统一倍率；未配置覆盖时三种日类型都跟随统一倍率', () => {
    expect(resolveEffectiveRates(1.5, {})).toEqual({ weekday: 1.5, weekend: 1.5, holiday: 1.5 });
    expect(resolveEffectiveRates(2, { weekday: 1.5, holiday: null })).toEqual({
      weekday: 1.5,
      weekend: 2,
      holiday: 2,
    });
  });

  it('字段级继承：员工只覆盖倍率时，补偿策略仍继承部门/全局', () => {
    const ctx: OvertimeRuleContext = {
      global: {
        compensationMode: 'auto_comp_time',
        overtimeRate: 1.5,
        weekdayRate: null,
        weekendRate: null,
        holidayRate: null,
        keepExpireAction: 'comp_time',
      },
      deptRules: new Map([
        [10, { compensationMode: 'auto_overtime_pay', overtimeRate: null, weekdayRate: null, weekendRate: null, holidayRate: null }],
      ]),
      employeeRules: new Map([
        [100, { compensationMode: null, overtimeRate: 2, weekdayRate: null, weekendRate: null, holidayRate: null }],
      ]),
      deptParents: new Map([[10, null]]),
      employeeDept: new Map([[100, 10]]),
    };

    const rule = resolveOvertimeRuleFromContext(ctx, 100);

    expect(rule.compensationMode).toBe('auto_overtime_pay');
    expect(rule.overtimeRate).toBe(2);
    expect(rule.rates).toEqual({ weekday: 2, weekend: 2, holiday: 2 });
  });

  it('多级部门沿 parentId 向上查找，取最近一个非空字段', () => {
    const ctx: OvertimeRuleContext = {
      global: {
        compensationMode: 'keep',
        overtimeRate: 1.5,
        weekdayRate: null,
        weekendRate: null,
        holidayRate: null,
        keepExpireAction: 'comp_time',
      },
      deptRules: new Map([
        [10, { compensationMode: 'auto_comp_time', overtimeRate: null, weekdayRate: 1.2, weekendRate: null, holidayRate: null }],
        [20, { compensationMode: null, overtimeRate: 1.8, weekdayRate: 1.4, weekendRate: null, holidayRate: null }],
      ]),
      employeeRules: new Map(),
      deptParents: new Map([
        [20, 10],
        [10, null],
      ]),
      employeeDept: new Map([[200, 20]]),
    };

    const rule = resolveOvertimeRuleFromContext(ctx, 200);

    expect(rule.compensationMode).toBe('auto_comp_time');
    // 部门 20 的 overtimeRate=1.8 优先于部门 10（未设）
    expect(rule.overtimeRate).toBe(1.8);
    // 部门 20 的 weekdayRate=1.4 覆盖部门 10 的 1.2
    expect(rule.rates.weekday).toBe(1.4);
    // 没有覆盖的日类型跟随统一倍率 1.8
    expect(rule.rates.weekend).toBe(1.8);
    expect(rule.rates.holiday).toBe(1.8);
  });

  it('员工无规则、部门无规则时回退全局设置（默认 keep + 统一 1.5）', () => {
    const ctx: OvertimeRuleContext = {
      global: {
        compensationMode: 'keep',
        overtimeRate: 1.5,
        weekdayRate: null,
        weekendRate: null,
        holidayRate: null,
        keepExpireAction: 'comp_time',
      },
      deptRules: new Map(),
      employeeRules: new Map(),
      deptParents: new Map(),
      employeeDept: new Map(),
    };

    const rule = resolveOvertimeRuleFromContext(ctx, 1);

    expect(rule.compensationMode).toBe('keep');
    expect(rule.overtimeRate).toBe(1.5);
    expect(rule.rates).toEqual({ weekday: 1.5, weekend: 1.5, holiday: 1.5 });
  });

  it('resolvePendingAction：员工有效策略优先，keep 时回退兜底动作', () => {
    expect(resolvePendingAction({ compensationMode: 'auto_comp_time', keepExpireAction: 'comp_time' }, 'overtime_pay')).toBe('comp_time');
    expect(resolvePendingAction({ compensationMode: 'auto_overtime_pay', keepExpireAction: 'comp_time' }, 'comp_time')).toBe('overtime_pay');
    expect(resolvePendingAction({ compensationMode: 'keep', keepExpireAction: 'comp_time' }, 'overtime_pay')).toBe('overtime_pay');
    expect(resolvePendingAction({ compensationMode: 'keep', keepExpireAction: 'comp_time' }, 'comp_time')).toBe('comp_time');
  });

  it('loadOvertimeRuleContext / resolveOvertimeRule 从数据库行加载并解析', async () => {
    const client = {
      systemSetting: {
        findMany: jest.fn().mockResolvedValue([
          { key: 'attendance.overtime_rate', value: '2' },
          { key: 'attendance.overtime_weekday_rate', value: '1.2' },
          { key: 'attendance.overtime_compensation_mode', value: 'auto_comp_time' },
        ]),
      },
      overtimeCompensationRule: {
        findMany: jest.fn().mockResolvedValue([
          { scope: 'department', targetId: 5, compensationMode: 'auto_overtime_pay', overtimeRate: null, weekdayRate: null, weekendRate: null, holidayRate: null },
        ]),
      },
      department: {
        findMany: jest.fn().mockResolvedValue([{ id: 5, parentId: null }]),
      },
      employee: {
        findMany: jest.fn().mockResolvedValue([{ id: 9, departmentId: 5 }]),
      },
    } as any;

    const rule = await resolveOvertimeRule(client, 9);

    expect(rule.compensationMode).toBe('auto_overtime_pay');
    expect(rule.overtimeRate).toBe(2);
    expect(rule.rates).toEqual({ weekday: 1.2, weekend: 2, holiday: 2 });

    const ctx = await loadOvertimeRuleContext(client, [9]);
    expect(ctx.global.keepExpireAction).toBe('comp_time');
  });
});

describe('OvertimeRulesService · 接口优化（ADR-0044 优化）', () => {
  function createService() {
    const prisma: any = {
      overtimeCompensationRule: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn(),
        update: jest.fn(),
      },
      department: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({ id: 5, name: '技术部' }),
      },
      employee: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const settingsService = {
      getSettings: jest.fn().mockResolvedValue({
        overtimeRate: 1.5,
        overtimeWeekdayRate: null,
        overtimeWeekendRate: null,
        overtimeHolidayRate: null,
        overtimeCompensationMode: 'keep',
        overtimeKeepExpireAction: 'comp_time',
        resignPendingAction: 'overtime_pay',
        compTimeCashoutRate: 1,
        compTimeCashableSources: 'overtime',
      }),
    };
    return {
      prisma,
      service: new OvertimeRulesService(prisma, settingsService as any),
    };
  }

  it('listRules 不再全量加载员工：规则员工按需查、选项仅取受限首屏', async () => {
    const { prisma, service } = createService();
    prisma.overtimeCompensationRule.findMany.mockResolvedValue([
      {
        id: 1,
        scope: 'employee',
        targetId: 9,
        compensationMode: null,
        overtimeRate: null,
        weekdayRate: null,
        weekendRate: null,
        holidayRate: null,
        remark: null,
        updatedBy: 1,
        updatedAt: new Date(),
      },
    ]);
    prisma.employee.findMany.mockImplementation((args: any) => {
      if (args?.where?.id?.in) {
        return Promise.resolve([{ id: 9, name: '张三', employeeNo: 'E009', departmentId: 5 }]);
      }
      return Promise.resolve([{ id: 9, name: '张三', employeeNo: 'E009', departmentId: 5 }]);
    });
    prisma.employee.count.mockResolvedValue(120);

    const result = await service.listRules({ keyword: '张' });

    expect(result.employees[0].targetName).toBe('张三（E009）');
    expect(result.options.employees).toHaveLength(1);
    expect(result.options.employeeTotal).toBe(120);
    const optionCall = prisma.employee.findMany.mock.calls.find(
      (c: any[]) => !c[0]?.where?.id?.in,
    );
    expect(optionCall?.[0]?.take).toBe(50);
    expect(optionCall?.[0]?.where?.OR).toEqual([
      { name: { contains: '张' } },
      { employeeNo: { contains: '张' } },
    ]);
  });

  it('listEmployeeOptions 支持关键词与分页（skip/take + 总数）', async () => {
    const { prisma, service } = createService();
    prisma.employee.findMany.mockResolvedValue([
      { id: 21, name: '李四', employeeNo: 'E021', departmentId: 3 },
    ]);
    prisma.employee.count.mockResolvedValue(35);

    const result = await service.listEmployeeOptions({ keyword: '李', page: 2, pageSize: 10 });

    expect(result).toEqual({
      list: [{ id: 21, name: '李四', employeeNo: 'E021', departmentId: 3 }],
      total: 35,
      page: 2,
      pageSize: 10,
    });
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ name: { contains: '李' } }, { employeeNo: { contains: '李' } }] },
        skip: 10,
        take: 10,
      }),
    );
    expect(prisma.employee.count).toHaveBeenCalledWith({
      where: { OR: [{ name: { contains: '李' } }, { employeeNo: { contains: '李' } }] },
    });
  });

  it('upsertRule 并发首次创建命中 P2002 时回退 update 重试', async () => {
    const { prisma, service } = createService();
    const saved = {
      id: 8,
      scope: 'department',
      targetId: 5,
      compensationMode: 'auto_overtime_pay',
      overtimeRate: null,
      weekdayRate: null,
      weekendRate: null,
      holidayRate: null,
      remark: null,
      updatedBy: 1,
      updatedAt: new Date(),
    };
    prisma.overtimeCompensationRule.upsert.mockRejectedValue({ code: 'P2002' });
    prisma.overtimeCompensationRule.update.mockResolvedValue(saved);

    const result = await service.upsertRule(
      'department',
      5,
      { compensationMode: 'auto_overtime_pay' },
      1,
    );

    expect(prisma.overtimeCompensationRule.update).toHaveBeenCalledWith({
      where: { scope_targetId: { scope: 'department', targetId: 5 } },
      data: expect.objectContaining({ compensationMode: 'auto_overtime_pay', updatedBy: 1 }),
    });
    expect(result.id).toBe(8);
    expect(result.compensationMode).toBe('auto_overtime_pay');
  });
});

import { AttendanceGroupsService } from './attendance-groups.service';
import { UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

function createMockPrisma() {
  return {
    attendanceGroup: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    employee: {
      findUnique: jest.fn(),
    },
  } as any;
}

// 捕获异常 payload：全局过滤器会用 ERROR_MESSAGES[code] 覆盖抛出 message
async function catchPayload(fn: () => Promise<unknown>): Promise<any> {
  try {
    await fn();
  } catch (e: any) {
    return e.getResponse?.() ?? e.response ?? e;
  }
  throw new Error('预期抛出异常，但未抛出');
}

describe('AttendanceGroupsService - 负责人存在性校验', () => {
  let service: AttendanceGroupsService;
  let prisma: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new AttendanceGroupsService(prisma);
  });

  afterEach(() => jest.clearAllMocks());

  it('创建时负责人不存在 → 422 PARAM_INVALID + detail 明细，不再等 Prisma P2003 变 500', async () => {
    prisma.employee.findUnique.mockResolvedValue(null);

    const payload = await catchPayload(() =>
      service.create({ code: 'G1', name: '考勤组一', leaderId: 999 }),
    );

    expect(payload.code).toBe(4000);
    // 全局过滤器按「中央文案（明细）」拼接：PARAM_INVALID 的中央文案是「参数校验失败」，
    // 明细只能放 detail（message 会被 messageOf(code) 覆盖）
    expect(payload.detail).toBe('考勤组负责人不存在');
    expect(prisma.attendanceGroup.create).not.toHaveBeenCalled();
  });

  it('创建时负责人已离职（非在职状态）→ 同样拒绝', async () => {
    prisma.employee.findUnique.mockResolvedValue({ id: 5, status: 'resigned' });

    await expect(
      service.create({ code: 'G1', name: '考勤组一', leaderId: 5 }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.attendanceGroup.create).not.toHaveBeenCalled();
  });

  it('负责人存在且在职 → 正常创建', async () => {
    prisma.employee.findUnique.mockResolvedValue({ id: 5, status: 'active' });
    prisma.attendanceGroup.create.mockResolvedValue({ id: 1, leaderId: 5 });

    const row = await service.create({ code: 'G1', name: '考勤组一', leaderId: 5 });

    expect(row).toMatchObject({ id: 1, leaderId: 5 });
    expect(prisma.employee.findUnique).toHaveBeenCalledWith({
      where: { id: 5 },
      select: { id: true, status: true },
    });
  });

  it('不指定负责人（null/undefined）→ 不做校验，直接创建', async () => {
    prisma.attendanceGroup.create.mockResolvedValue({ id: 2, leaderId: null });

    await service.create({ code: 'G2', name: '考勤组二' });

    expect(prisma.employee.findUnique).not.toHaveBeenCalled();
    expect(prisma.attendanceGroup.create).toHaveBeenCalledTimes(1);
  });

  it('更新时把负责人改成不存在的员工 → 422，不落库', async () => {
    prisma.attendanceGroup.findUnique.mockResolvedValue({ id: 1 });
    prisma.employee.findUnique.mockResolvedValue(null);

    const payload = await catchPayload(() => service.update(1, { leaderId: 999 }));

    expect(payload.code).toBe(4000);
    expect(payload.detail).toBe('考勤组负责人不存在');
    expect(prisma.attendanceGroup.update).not.toHaveBeenCalled();
  });

  it('更新时把负责人清空（null）→ 不校验，直接落库', async () => {
    prisma.attendanceGroup.findUnique.mockResolvedValue({ id: 1 });
    prisma.attendanceGroup.update.mockResolvedValue({ id: 1, leaderId: null });

    await service.update(1, { leaderId: null });

    expect(prisma.employee.findUnique).not.toHaveBeenCalled();
    expect(prisma.attendanceGroup.update).toHaveBeenCalledTimes(1);
  });

  it('编码冲突（P2002）仍是 409 语义，不被负责人校验路径吞掉', async () => {
    prisma.employee.findUnique.mockResolvedValue({ id: 5, status: 'active' });
    prisma.attendanceGroup.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }),
    );

    const payload = await catchPayload(() =>
      service.create({ code: 'G1', name: '考勤组一', leaderId: 5 }),
    );

    expect(payload.code).toBe(4000);
    // detail 规约：最终展示为「参数校验失败（考勤组编码已存在）」
    expect(payload.detail).toBe('考勤组编码已存在');
  });
});

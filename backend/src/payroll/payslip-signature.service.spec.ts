// 工资条签字 service 单测 —— TDD 先红
//
// 关注三件事：
// 1. 门禁：签字属于工资条高敏操作，必须与「看明细」同一把二级密码通行证；
// 2. 两档方式：click 不需要笔迹；handwriting 必须带合法笔迹，且文件走 files 存储；
// 3. 幂等：payslip_signatures 对 payslipId 唯一，重签必须 upsert 覆盖而不是插第二行。
import { Readable } from 'stream';
import { Prisma } from '@prisma/client';
import { PayslipService } from './payslip.service';
import { DataScopeService } from '../common/data-scope.service';
import { LocalFallbackStore } from '../common/local-fallback-store';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function createMockPrisma() {
  return {
    payslip: { findUnique: jest.fn() },
    payslipSignature: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
    employee: { findUnique: jest.fn() },
  } as any;
}

function createMockRedis() {
  return {
    isEnabled: false,
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  } as any;
}

function createMockFiles() {
  return {
    save: jest.fn().mockResolvedValue({ url: '/uploads/payslip-signature/payslip-9.png', fileName: 'payslip-9.png' }),
    openStream: jest.fn().mockResolvedValue({ stream: Readable.from([Buffer.from('89504e47', 'hex')]) }),
  } as any;
}

const PAYSLIP = { id: 9, employeeId: 3, month: '2026-11', status: 'viewed' };

describe('PayslipService — 工资条签字', () => {
  let service: PayslipService;
  let prisma: ReturnType<typeof createMockPrisma>;
  let files: ReturnType<typeof createMockFiles>;
  let local: LocalFallbackStore;
  const dataScope = {} as DataScopeService;

  /** 默认已通过二级密码（通行证写在进程内兜底存储里） */
  function build(verified = true) {
    local = new LocalFallbackStore();
    if (verified) local.set('payslip:privacy-ok:1', '1', 300);
    service = new PayslipService(prisma, dataScope, createMockRedis(), local, files);
  }

  beforeEach(() => {
    prisma = createMockPrisma();
    files = createMockFiles();
    prisma.employee.findUnique.mockResolvedValue({ id: 3, userId: 1, employeeNo: 'E003', name: '张三' });
    prisma.payslip.findUnique.mockResolvedValue(PAYSLIP);
    prisma.payslipSignature.upsert.mockImplementation(
      async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => ({
        id: 1,
        payslipId: 9,
        ...create,
        ...update,
      }),
    );
    build();
  });

  afterEach(() => {
    jest.clearAllMocks();
    local.onModuleDestroy();
  });

  describe('门禁', () => {
    it('未完成二级密码验证时不签发（3013），且不落库', async () => {
      build(false);

      await expect(service.signMyPayslip(1, 9, { method: 'click' })).rejects.toMatchObject({
        response: { code: 3013 },
      });
      expect(prisma.payslipSignature.upsert).not.toHaveBeenCalled();
    });

    it('不是本人的工资条按 3011 处理（不暴露他人工资条是否存在）', async () => {
      prisma.payslip.findUnique.mockResolvedValue({ ...PAYSLIP, employeeId: 999 });

      await expect(service.signMyPayslip(1, 9, { method: 'click' })).rejects.toMatchObject({
        response: { code: 3011 },
      });
      expect(prisma.payslipSignature.upsert).not.toHaveBeenCalled();
    });
  });

  describe('方式与笔迹校验', () => {
    it('方式非法按 3018 拒绝（不能签出无意义的凭证）', async () => {
      await expect(service.signMyPayslip(1, 9, { method: 'pen' })).rejects.toMatchObject({
        response: { code: 3018 },
      });
      expect(prisma.payslipSignature.upsert).not.toHaveBeenCalled();
    });

    it('手写签名没带笔迹按 3019 拒绝', async () => {
      await expect(service.signMyPayslip(1, 9, { method: 'handwriting' })).rejects.toMatchObject({
        response: { code: 3019 },
      });
      expect(files.save).not.toHaveBeenCalled();
    });

    it('手写笔迹不是合法图片（例如 svg/html）按 3019 拒绝', async () => {
      await expect(
        service.signMyPayslip(1, 9, {
          method: 'handwriting',
          image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        }),
      ).rejects.toMatchObject({ response: { code: 3019 } });
      expect(files.save).not.toHaveBeenCalled();
    });

    it('笔迹超过体积上限按 3020 拒绝（与格式错误区分文案）', async () => {
      const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(600 * 1024)]);
      await expect(
        service.signMyPayslip(1, 9, {
          method: 'handwriting',
          image: `data:image/png;base64,${big.toString('base64')}`,
        }),
      ).rejects.toMatchObject({ response: { code: 3020 } });
      expect(files.save).not.toHaveBeenCalled();
    });
  });

  describe('签发', () => {
    it('点击确认：不写笔迹文件，落 signed + 时间 + IP，笔迹字段显式置空', async () => {
      const result = await service.signMyPayslip(1, 9, { method: 'click' }, { ip: '1.2.3.4' });

      expect(files.save).not.toHaveBeenCalled();
      const arg = prisma.payslipSignature.upsert.mock.calls[0][0];
      expect(arg.where).toEqual({ payslipId: 9 });
      expect(arg.create).toMatchObject({
        payslipId: 9,
        employeeId: 3,
        method: 'click',
        status: 'signed',
        clientIp: '1.2.3.4',
        signatureImage: null,
      });
      expect(arg.create.signedAt).toBeInstanceOf(Date);
      // 重签同一条时 update 必须把上一位的笔迹清掉，否则会残留旧签名图
      expect(arg.update).toMatchObject({ method: 'click', status: 'signed', signatureImage: null });
      expect(result).toMatchObject({ method: 'click', status: 'signed', methodLabel: '点击确认' });
    });

    it('手写签名：先存文件再 upsert 笔迹地址，目录用 payslip-signature', async () => {
      const result = await service.signMyPayslip(
        1,
        9,
        { method: 'handwriting', image: PNG_DATA_URL },
        { ip: '1.2.3.4' },
      );

      expect(files.save).toHaveBeenCalledTimes(1);
      const [buffer, name, bizType] = files.save.mock.calls[0];
      expect(Buffer.isBuffer(buffer)).toBe(true);
      expect(name).toBe('payslip-9.png');
      expect(bizType).toBe('payslip-signature');

      const arg = prisma.payslipSignature.upsert.mock.calls[0][0];
      expect(arg.create).toMatchObject({
        method: 'handwriting',
        status: 'signed',
        signatureImage: '/uploads/payslip-signature/payslip-9.png',
      });
      expect(result).toMatchObject({
        method: 'handwriting',
        methodLabel: '手写签名',
        status: 'signed',
        imageUrl: '/uploads/payslip-signature/payslip-9.png',
        imageDataUrl: null,
      });
    });

    it('未传 IP 时 clientIp 记为 null（不伪造 0.0.0.0）', async () => {
      await service.signMyPayslip(1, 9, { method: 'click' });

      expect(prisma.payslipSignature.upsert.mock.calls[0][0].create.clientIp).toBeNull();
    });
  });

  describe('读取签字状态', () => {
    it('未签过返回待签摘要，不抛错（页面要能直接渲染）', async () => {
      const result = await service.getMySignature(1, 9);

      expect(result).toMatchObject({
        method: null,
        methodLabel: '未签字',
        status: 'pending',
        statusLabel: '待签字',
        imageDataUrl: null,
      });
    });

    it('手写已签：把入库 URL 回读成 dataURL，供打印稿内嵌（打印窗口不继承登录态）', async () => {
      prisma.payslipSignature.findUnique.mockResolvedValue({
        payslipId: 9,
        method: 'handwriting',
        status: 'signed',
        signedAt: new Date('2026-12-01T02:03:04.000Z'),
        signatureImage: '/uploads/payslip-signature/payslip-9.png',
      });

      const result = await service.getMySignature(1, 9);

      expect(files.openStream).toHaveBeenCalledWith('/uploads/payslip-signature/payslip-9.png');
      expect(result.imageDataUrl).toBe('data:image/png;base64,iVBORw==');
      expect(result.signedAt).toBe('2026-12-01T02:03:04.000Z');
    });

    it('笔迹文件丢失时降级为不带图，不让详情/打印直接失败', async () => {
      prisma.payslipSignature.findUnique.mockResolvedValue({
        payslipId: 9,
        method: 'handwriting',
        status: 'signed',
        signedAt: new Date(),
        signatureImage: '/uploads/payslip-signature/gone.png',
      });
      files.openStream.mockRejectedValue(new Error('ENOENT'));

      const result = await service.getMySignature(1, 9);

      expect(result.imageDataUrl).toBeNull();
      expect(result.status).toBe('signed');
    });

    it('管理端读取同样要求数据权限：越权按 3011，不返回笔迹', async () => {
      const scopedPrisma = prisma;
      const scope = { all: false, ids: [7], selfEmployeeId: null };
      const scopedService = new PayslipService(
        scopedPrisma,
        { visibleScope: jest.fn().mockResolvedValue(scope) } as unknown as DataScopeService,
        createMockRedis(),
        local,
        files,
      );
      scopedPrisma.payslip.findUnique.mockResolvedValue({
        id: 9,
        employeeId: 3,
        itemsJson: '[]',
        totalAmount: new Prisma.Decimal(0),
        employee: { id: 3, employeeNo: 'E003', name: '张三', department: { id: 8, name: '研发部' } },
      });

      await expect(scopedService.getPayslipSignature(1, 9)).rejects.toMatchObject({
        response: { code: 3011 },
      });
      expect(files.openStream).not.toHaveBeenCalled();
    });
  });
});

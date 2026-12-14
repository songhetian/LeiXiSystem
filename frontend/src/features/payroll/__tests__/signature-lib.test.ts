import {
  MAX_SIGNATURE_IMAGE_BYTES,
  SIGNATURE_METHOD_OPTIONS,
  dataUrlByteLength,
  describeSignature,
  isUsableSignatureImage,
  toCanvasPoint,
  type PayslipSignatureSummary,
} from '@/features/payroll/lib/signature';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('签名口径 — 方式选项', () => {
  it('两档方式都在（基础版点击确认 / 专业版手写签名），并各带一句差异说明', () => {
    expect(SIGNATURE_METHOD_OPTIONS.map((o) => o.value)).toEqual(['click', 'handwriting']);
    expect(SIGNATURE_METHOD_OPTIONS[0].label).toBe('点击确认');
    expect(SIGNATURE_METHOD_OPTIONS[1].label).toBe('手写签名');
    for (const option of SIGNATURE_METHOD_OPTIONS) {
      expect(option.hint.length).toBeGreaterThan(0);
    }
  });
});

describe('签名口径 — 笔迹体积与提交前校验', () => {
  it('按 base64 长度换算解码后字节数（4 字符≈3 字节，扣 padding）', () => {
    // 'AAAA' → 3 字节；'AAA=' → 2 字节；'AA==' → 1 字节
    expect(dataUrlByteLength('data:image/png;base64,AAAA')).toBe(3);
    expect(dataUrlByteLength('data:image/png;base64,AAA=')).toBe(2);
    expect(dataUrlByteLength('data:image/png;base64,AA==')).toBe(1);
    expect(dataUrlByteLength('')).toBe(0);
    expect(dataUrlByteLength(null)).toBe(0);
  });

  it('空值/非图片 dataURL/超体积一律判为不可用（前端先拦，减少无效往返）', () => {
    expect(isUsableSignatureImage('')).toBe(false);
    expect(isUsableSignatureImage(null)).toBe(false);
    expect(isUsableSignatureImage('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isUsableSignatureImage(PNG_DATA_URL)).toBe(true);

    const huge = `data:image/png;base64,${'A'.repeat(Math.ceil((MAX_SIGNATURE_IMAGE_BYTES * 4) / 3) + 8)}`;
    expect(isUsableSignatureImage(huge)).toBe(false);
  });

  it('刚过上限一点点就判不可用（与后端 512KB 同口径，避免「前端放行后端 3020」）', () => {
    const justOver = `data:image/png;base64,${'A'.repeat(Math.ceil(((MAX_SIGNATURE_IMAGE_BYTES + 3) * 4) / 3))}`;
    expect(dataUrlByteLength(justOver)).toBeGreaterThan(MAX_SIGNATURE_IMAGE_BYTES);
    expect(isUsableSignatureImage(justOver)).toBe(false);
  });
});

describe('签名口径 — 状态文案', () => {
  const base: PayslipSignatureSummary = {
    method: null,
    methodLabel: '未签字',
    status: 'pending',
    statusLabel: '待签字',
    signedAt: null,
    imageUrl: null,
  };

  it('待签只显示待签，不冒充方式', () => {
    expect(describeSignature(base)).toBe('待签字');
  });

  it('已签带上方式（HR 一眼区分点击确认与手写）', () => {
    expect(
      describeSignature({ ...base, method: 'click', methodLabel: '点击确认', status: 'signed', statusLabel: '已签字' }),
    ).toBe('已签字 · 点击确认');
    expect(
      describeSignature({
        ...base,
        method: 'handwriting',
        methodLabel: '手写签名',
        status: 'signed',
        statusLabel: '已签字',
      }),
    ).toBe('已签字 · 手写签名');
  });

  it('脏数据（已签但方式为空）退回只显示已签，不显示「未签字」自相矛盾', () => {
    expect(describeSignature({ ...base, status: 'signed', statusLabel: '已签字' })).toBe('已签字');
  });
});

describe('签名口径 — 画布坐标换算', () => {
  const rect = { left: 10, top: 20, width: 100, height: 50 };

  it('按 CSS 尺寸与实际像素尺寸比例换算（DPR=2 时笔迹不偏移半点）', () => {
    expect(toCanvasPoint(rect, 60, 45, 200, 100)).toEqual({ x: 100, y: 50 });
  });

  it('边界与越界值裁剪到画布内（手指滑出画布不能画出界或在角落堆点）', () => {
    expect(toCanvasPoint(rect, 1000, 1000, 200, 100)).toEqual({ x: 200, y: 100 });
    expect(toCanvasPoint(rect, -50, -50, 200, 100)).toEqual({ x: 0, y: 0 });
  });

  it('宽高为 0（首次渲染/隐藏容器）时不产生 NaN', () => {
    expect(toCanvasPoint({ left: 0, top: 0, width: 0, height: 0 }, 12, 34, 200, 100)).toEqual({ x: 0, y: 0 });
  });
});

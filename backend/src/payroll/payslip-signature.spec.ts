// 工资条签字口径（domain 纯函数，零框架依赖）单测 —— TDD 先红
//
// 背景：`payslip_signatures` 表与种子数据早就存在（method=click|handwriting、
// signatureImage、signedAt、clientIp），但**没有任何接口与录入界面**，
// 等于「签字」只是库里一行状态。这里先把口径用纯函数固化，再由 service/controller 接线。
import {
  MAX_SIGNATURE_IMAGE_BYTES,
  SIGNATURE_METHOD_LABELS,
  isValidSignatureMethod,
  isValidSignatureStatus,
  parseSignatureImageDataUrl,
  signatureStorageName,
  summarizeSignature,
} from './payslip-signature';

/** 1×1 透明 PNG（真实文件头 89 50 4E 47），用于校验「按 magic bytes 认格式」 */
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
/** JPEG 文件头 FF D8 FF */
const JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAA==';

describe('payslip-signature — 签字方式值域', () => {
  it('只接受 click / handwriting（钉钉基础版与专业版两档）', () => {
    expect(isValidSignatureMethod('click')).toBe(true);
    expect(isValidSignatureMethod('handwriting')).toBe(true);
    expect(isValidSignatureMethod('CLICK')).toBe(false);
    expect(isValidSignatureMethod('pen')).toBe(false);
    expect(isValidSignatureMethod('')).toBe(false);
    expect(isValidSignatureMethod(null)).toBe(false);
    expect(isValidSignatureMethod(1)).toBe(false);
  });

  it('两种方式都有中文标签（缺失会让页面显示原始英文枚举）', () => {
    expect(SIGNATURE_METHOD_LABELS.click).toBe('点击确认');
    expect(SIGNATURE_METHOD_LABELS.handwriting).toBe('手写签名');
  });

  it('签字状态只接受 pending / signed', () => {
    expect(isValidSignatureStatus('pending')).toBe(true);
    expect(isValidSignatureStatus('signed')).toBe(true);
    expect(isValidSignatureStatus('SIGNED')).toBe(false);
    expect(isValidSignatureStatus(undefined)).toBe(false);
  });
});

describe('payslip-signature — 手写笔迹解析', () => {
  it('合法 PNG dataURL 解析出 buffer 与扩展名', () => {
    const result = parseSignatureImageDataUrl(PNG_DATA_URL);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.image.ext).toBe('png');
    expect(result.image.buffer.length).toBeGreaterThan(0);
    // 必须是真实 PNG 文件头，而不是随便一段 base64
    expect(result.image.buffer.subarray(0, 4).toString('hex')).toBe('89504e47');
  });

  it('合法 JPEG dataURL 也能解析（部分安卓浏览器 canvas 导出 jpeg）', () => {
    const result = parseSignatureImageDataUrl(JPEG_DATA_URL);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.image.ext).toBe('jpg');
  });

  it('空值/非字符串一律视为未提供笔迹', () => {
    for (const input of [undefined, null, '', '   ', 123, {}]) {
      expect(parseSignatureImageDataUrl(input)).toEqual({ ok: false, reason: 'empty' });
    }
  });

  it('非图片 dataURL 拒绝（防止把任意文件塞进签字凭证）', () => {
    for (const input of [
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'https://evil.example.com/x.png',
      'data:image/png,notbase64',
      'data:image/png;base64,',
    ]) {
      expect(parseSignatureImageDataUrl(input)).toEqual({ ok: false, reason: 'format' });
    }
  });

  it('声明 png 但内容不是 PNG 文件头：按格式错误拒绝（不能只信 MIME 前缀）', () => {
    // base64('hello world')，不是任何图片
    const fake = `data:image/png;base64,${Buffer.from('hello world').toString('base64')}`;
    expect(parseSignatureImageDataUrl(fake)).toEqual({ ok: false, reason: 'format' });
  });

  it('超过体积上限按 size 拒绝（默认 512KB，避免把大图写进凭证）', () => {
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(MAX_SIGNATURE_IMAGE_BYTES)]);
    const dataUrl = `data:image/png;base64,${big.toString('base64')}`;

    expect(parseSignatureImageDataUrl(dataUrl)).toEqual({ ok: false, reason: 'size' });
    // 上限可注入：传更小的上限时同一份内容应判超限
    expect(parseSignatureImageDataUrl(PNG_DATA_URL, 4)).toEqual({ ok: false, reason: 'size' });
  });

  it('存储文件名按工资条 id 固定，便于覆盖重签与排查', () => {
    expect(signatureStorageName(37, 'png')).toBe('payslip-37.png');
  });
});

describe('payslip-signature — 签字摘要（页面直接展示）', () => {
  it('无记录时是待签、无笔迹', () => {
    expect(summarizeSignature(null)).toEqual({
      method: null,
      methodLabel: '未签字',
      status: 'pending',
      statusLabel: '待签字',
      signedAt: null,
      imageUrl: null,
    });
  });

  it('点击确认已签：带方式标签与签字时间，无笔迹图', () => {
    const summary = summarizeSignature({
      method: 'click',
      status: 'signed',
      signedAt: new Date('2026-12-01T02:03:04.000Z'),
      signatureImage: null,
    });

    expect(summary).toMatchObject({
      method: 'click',
      methodLabel: '点击确认',
      status: 'signed',
      statusLabel: '已签字',
      signedAt: '2026-12-01T02:03:04.000Z',
      imageUrl: null,
    });
  });

  it('手写已签：给出笔迹地址', () => {
    const summary = summarizeSignature({
      method: 'handwriting',
      status: 'signed',
      signedAt: '2026-12-02T00:00:00.000Z',
      signatureImage: '/uploads/payslip-signature/payslip-9.png',
    });

    expect(summary.methodLabel).toBe('手写签名');
    expect(summary.imageUrl).toBe('/uploads/payslip-signature/payslip-9.png');
  });

  it('脏数据不冒充已签：非法状态回落待签、非法方式置空', () => {
    const summary = summarizeSignature({
      method: 'pen',
      status: 'done',
      signedAt: null,
      signatureImage: '   ',
    });

    expect(summary).toEqual({
      method: null,
      methodLabel: '未签字',
      status: 'pending',
      statusLabel: '待签字',
      signedAt: null,
      imageUrl: null,
    });
  });
});

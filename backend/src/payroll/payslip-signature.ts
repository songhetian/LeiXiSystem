// 工资条签字口径（domain 纯函数，零框架依赖）
//
// 参考钉钉工资条签字的两档做法：
// - 基础版「点击确认」：只留状态 + 时间 + IP，不采集笔迹；
// - 专业版「手写签名」：额外留笔迹图片作凭证。
//
// 为什么笔迹要按 magic bytes 校验格式，而不是信 dataURL 前缀：
// 前缀是前端可任意拼的字符串，只校验前缀等于允许把任意文件（含 svg/html）
// 写进凭证目录并当成图片下发。这里统一解出 buffer、认文件头、限体积。
//
// 状态回落方向刻意是「待签」而不是「已签」：库里出现脏值（历史手工导入、
// 枚举改名）时不能凭空显示成已签字，否则等于伪造签收凭证。

export const SIGNATURE_METHODS = ['click', 'handwriting'] as const;
export type SignatureMethod = (typeof SIGNATURE_METHODS)[number];

/** 方式中文标签：页面与打印稿共用，避免各处各写一份 */
export const SIGNATURE_METHOD_LABELS: Record<SignatureMethod, string> = {
  click: '点击确认',
  handwriting: '手写签名',
};

export const SIGNATURE_STATUSES = ['pending', 'signed'] as const;
export type SignatureStatus = (typeof SIGNATURE_STATUSES)[number];

export const SIGNATURE_STATUS_LABELS: Record<SignatureStatus, string> = {
  pending: '待签字',
  signed: '已签字',
};

/** 未签字时的方式文案（页面「签字方式」一栏直接显示它） */
export const SIGNATURE_METHOD_NONE_LABEL = '未签字';

/** 笔迹图体积上限（解码后字节数）：正常 800×300 PNG 约 20~60KB，512KB 足够且能拦住误传照片 */
export const MAX_SIGNATURE_IMAGE_BYTES = 512 * 1024;

/** PNG 文件头 89 50 4E 47 */
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
/** JPEG 文件头 FF D8 FF */
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

const DATA_URL_PATTERN = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/]+={0,2})$/;

export function isValidSignatureMethod(value: unknown): value is SignatureMethod {
  return typeof value === 'string' && (SIGNATURE_METHODS as readonly string[]).includes(value);
}

export function isValidSignatureStatus(value: unknown): value is SignatureStatus {
  return typeof value === 'string' && (SIGNATURE_STATUSES as readonly string[]).includes(value);
}

export interface SignatureImage {
  buffer: Buffer;
  ext: 'png' | 'jpg';
}

export type SignatureImageParseResult =
  | { ok: true; image: SignatureImage }
  | { ok: false; reason: 'empty' | 'format' | 'size' };

/**
 * 解析手写笔迹 dataURL：只接受 base64 编码的 PNG/JPEG，且必须真的以对应文件头开头。
 * 失败原因分三档，供 service 映射成不同错误码（未提供 / 格式非法 / 体积超限）。
 */
export function parseSignatureImageDataUrl(
  input: unknown,
  maxBytes: number = MAX_SIGNATURE_IMAGE_BYTES,
): SignatureImageParseResult {
  if (typeof input !== 'string') return { ok: false, reason: 'empty' };
  const raw = input.trim();
  if (!raw) return { ok: false, reason: 'empty' };

  const matched = DATA_URL_PATTERN.exec(raw);
  if (!matched) return { ok: false, reason: 'format' };

  const declared = matched[1].toLowerCase();
  const payload = matched[2];
  if (!payload) return { ok: false, reason: 'format' };

  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) return { ok: false, reason: 'format' };
  // 先判体积：大图再解文件头没有意义，也能让超限固定回 size 而不是误报格式错误
  if (buffer.length > Math.max(0, maxBytes)) return { ok: false, reason: 'size' };

  const isPng = buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
  const isJpeg = buffer.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC);
  if (declared === 'png' && isPng) return { ok: true, image: { buffer, ext: 'png' } };
  if (declared !== 'png' && isJpeg) return { ok: true, image: { buffer, ext: 'jpg' } };
  return { ok: false, reason: 'format' };
}

/** 笔迹落盘文件名：按工资条 id 固定，重签时覆盖同一张，不产生孤儿文件 */
export function signatureStorageName(payslipId: number, ext: 'png' | 'jpg'): string {
  return `payslip-${payslipId}.${ext}`;
}

/** 笔迹存储目录（files 模块按 bizType 分目录，OSS 与本地同口径） */
export const SIGNATURE_STORAGE_BIZ_TYPE = 'payslip-signature';

export interface PayslipSignatureSummary {
  /** 非法/缺失为 null（页面显示「未签字」） */
  method: SignatureMethod | null;
  methodLabel: string;
  status: SignatureStatus;
  statusLabel: string;
  signedAt: string | null;
  /** 手写笔迹的入库 URL；点击确认或未签为 null */
  imageUrl: string | null;
}

/** 把签字记录（可为空/脏数据）收敛成页面与打印稿可直接消费的摘要 */
export function summarizeSignature(
  record:
    | {
        method?: unknown;
        status?: unknown;
        signedAt?: Date | string | null;
        signatureImage?: string | null;
      }
    | null
    | undefined,
): PayslipSignatureSummary {
  const method = isValidSignatureMethod(record?.method) ? record!.method : null;
  const status: SignatureStatus = isValidSignatureStatus(record?.status) ? record!.status : 'pending';

  let signedAt: string | null = null;
  const rawSignedAt = record?.signedAt;
  if (rawSignedAt instanceof Date) {
    signedAt = rawSignedAt.toISOString();
  } else if (typeof rawSignedAt === 'string' && rawSignedAt.trim()) {
    signedAt = rawSignedAt.trim();
  }

  const rawImage = typeof record?.signatureImage === 'string' ? record!.signatureImage!.trim() : '';

  return {
    method,
    methodLabel: method ? SIGNATURE_METHOD_LABELS[method] : SIGNATURE_METHOD_NONE_LABEL,
    status,
    statusLabel: SIGNATURE_STATUS_LABELS[status],
    signedAt,
    imageUrl: rawImage || null,
  };
}

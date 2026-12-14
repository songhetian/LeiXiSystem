// 工资条签字的前端口径（纯函数，零 React/第三方依赖）
//
// 为什么不用 signature_pad 这类插件：本项目 canvas 只在签字与图表两处用到，
// 插件换来的收益（贝塞尔平滑）不足以抵消「前端 npm/pnpm 双锁同步 + jsdom 无 canvas
// 导致测试只能全量 mock」的代价；这里自己包一层，绘制与坐标换算都可单测。
//
// 后端仍是唯一裁决方（方式值域、文件头、体积都在服务端复核），前端这套只做
// 「提交前拦明显错误 + 文案/坐标口径统一」，不作为安全边界。

import type { PayslipSignatureSummary } from '@/services/payslip';

export type SignatureMethod = 'click' | 'handwriting';
export type SignatureStatus = 'pending' | 'signed';

/**
 * 签字摘要结构由 services 层定义（与后端 summarizeSignature 同形），
 * 这里转出，页面与打印稿只需从本模块取类型，不必同时记两个引用来源。
 */
export type { PayslipSignatureSummary };

/** 两档签字方式的展示口径（页面按钮与说明文案都取这里，避免各处各写一份） */
export const SIGNATURE_METHOD_OPTIONS: ReadonlyArray<{
  value: SignatureMethod;
  label: string;
  hint: string;
}> = [
  { value: 'click', label: '点击确认', hint: '记录确认状态、时间与 IP，不采集笔迹' },
  { value: 'handwriting', label: '手写签名', hint: '留存笔迹图片作为签收凭证' },
];

/** 笔迹体积上限：与后端 `MAX_SIGNATURE_IMAGE_BYTES` 同口径（512KB） */
export const MAX_SIGNATURE_IMAGE_BYTES = 512 * 1024;

const IMAGE_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|jpg);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * base64 dataURL 解码后的字节数。
 * 4 字符表示 3 字节，尾部 `=` 是补位：直接 长度/4*3 会高估，体积上限判断会误杀。
 */
export function dataUrlByteLength(dataUrl: unknown): number {
  if (typeof dataUrl !== 'string') return 0;
  const payload = dataUrl.slice(dataUrl.indexOf(',') + 1).trim();
  if (!payload) return 0;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/** 提交前的笔迹可用性判断：非空 + png/jpeg base64 + 不超体积（服务端仍会按文件头复核） */
export function isUsableSignatureImage(dataUrl: unknown): boolean {
  if (typeof dataUrl !== 'string') return false;
  const matched = IMAGE_DATA_URL_PATTERN.exec(dataUrl.trim());
  if (!matched || !matched[1]) return false;
  const bytes = dataUrlByteLength(dataUrl.trim());
  return bytes > 0 && bytes <= MAX_SIGNATURE_IMAGE_BYTES;
}

/**
 * 签字状态一句话：`待签字` / `已签字 · 手写签名`。
 * 「已签但方式缺失」只显示已签字——显示成「已签字 · 未签字」等于自相矛盾。
 */
export function describeSignature(summary: PayslipSignatureSummary | null | undefined): string {
  if (!summary || summary.status !== 'signed') return '待签字';
  return summary.method && summary.methodLabel ? `已签字 · ${summary.methodLabel}` : '已签字';
}

export interface CanvasRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 屏幕坐标 → 画布像素坐标。
 *
 * canvas 的 CSS 尺寸与内部像素尺寸不同（按 devicePixelRatio 放大才能抗锯齿），
 * 用 clientX 直接当画布坐标会让笔迹整体偏移、DPR=2 时缩到左上四分之一。
 * 结果裁剪在画布内：手指滑出画布时不能把点堆到边界外。
 */
export function toCanvasPoint(
  rect: CanvasRectLike,
  clientX: number,
  clientY: number,
  pixelWidth: number,
  pixelHeight: number,
): { x: number; y: number } {
  if (!rect || rect.width <= 0 || rect.height <= 0 || pixelWidth <= 0 || pixelHeight <= 0) {
    return { x: 0, y: 0 };
  }
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
  return {
    x: Math.round(clamp(((clientX - rect.left) / rect.width) * pixelWidth, pixelWidth)),
    y: Math.round(clamp(((clientY - rect.top) / rect.height) * pixelHeight, pixelHeight)),
  };
}

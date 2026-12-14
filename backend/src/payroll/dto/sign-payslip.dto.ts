import { z } from 'zod';

/**
 * 工资条签字入参。
 *
 * - `click`：点击确认（钉钉基础版口径），不需要笔迹；
 * - `handwriting`：手写签名（专业版口径），`image` 必须是 base64 图片 dataURL。
 *
 * 方式值域与笔迹校验由 `payslip-signature.ts` 的纯函数负责，
 * 这里只校验「字段形状」，避免同一口径写两份。
 */
export const signPayslipSchema = z.object({
  method: z.string().min(1, '请选择签字方式'),
  image: z.string().optional(),
});

export type SignPayslipDto = z.infer<typeof signPayslipSchema>;

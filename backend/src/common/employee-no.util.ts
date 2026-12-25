import { randomInt } from 'crypto';

/** 工号字符集：去掉易混淆的 I/O/0/1，保留 24 个大写字母 + 8 个数字 */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

/**
 * 生成随机工号：4 位大写字母 + 4 位数字（例如 KXQP4821）。
 * 使用密码学随机源，避免可预测的递增工号。
 */
export function generateEmployeeNo(rand: (max: number) => number = randomInt): string {
  let out = '';
  for (let i = 0; i < 4; i++) out += LETTERS[rand(LETTERS.length)];
  for (let i = 0; i < 4; i++) out += DIGITS[rand(DIGITS.length)];
  return out;
}

/**
 * 生成全局唯一工号：存在性检查由调用方注入，冲突自动重试。
 */
export async function generateUniqueEmployeeNo(
  exists: (employeeNo: string) => Promise<boolean>,
  maxAttempts = 20,
  rand: (max: number) => number = randomInt,
): Promise<string> {
  for (let i = 0; i < maxAttempts; i++) {
    const candidate = generateEmployeeNo(rand);
    if (!(await exists(candidate))) return candidate;
  }
  throw new Error('生成唯一工号失败，请稍后重试');
}

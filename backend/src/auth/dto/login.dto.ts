import { z } from 'zod';

export const loginSchema = z.object({
  username: z.string().min(1, '用户名不能为空').max(50),
  password: z.string().min(1, '密码不能为空').max(100),
  /**
   * 「记住我」：勾选后签发 30 天续期 token（HttpOnly Cookie），
   * 让 access token 过期后能静默续期，而不是直接踢回登录页。
   * 前端**不存密码**，续期能力完全由服务端 token 承担。
   */
  remember: z.boolean().optional(),
});

export type LoginDto = z.infer<typeof loginSchema>;

import { z } from 'zod';

/**
 * 认证模块的入参校验规则。
 *
 * 前后端共用同一份 schema：
 *  - server 端作为唯一可信校验来源（防绕过）
 *  - web 端用于即时反馈（不依赖网络往返）
 *
 * 文案统一中文，且刻意与 UI 设计稿中的 placeholder / 错误提示保持一致。
 */

/** 学号：8-12 位纯数字。 */
export const studentNoSchema = z
  .string({ required_error: '请输入学号' })
  .trim()
  .min(8, '学号至少 8 位')
  .max(12, '学号最多 12 位')
  .regex(/^\d+$/, '学号只能包含数字');

/**
 * 邮箱：只校验格式，不限制域名。
 *
 * 早期版本要求以 .edu.cn 结尾（学校邮箱），实际使用中过于严格：
 * 学生常用 QQ 邮箱、163、Gmail 等作为长期联系方式，强制 edu.cn 会挡住真实用户。
 * 因此放宽为任意合法邮箱；若后续需要区分校内/校外账号，
 * 应新增独立的 `isCampus` 标记，而不是在格式校验里做文章。
 */
export const emailSchema = z
  .string({ required_error: '请输入邮箱' })
  .trim()
  .toLowerCase()
  .email('邮箱格式不正确')
  .max(120, '邮箱过长');

/**
 * 推导出的输入类型。
 * 对外导出，使消费方（前端表单、测试脚本）无需直接依赖 zod 即可获得类型。
 */
export type EmailInput = z.infer<typeof emailSchema>;

/** 手机号：中国大陆 11 位。 */
export const phoneSchema = z
  .string({ required_error: '请输入手机号' })
  .trim()
  .regex(/^1[3-9]\d{9}$/, '请输入 11 位有效手机号');

/** 极弱密码黑名单，命中即拒绝。 */
const WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'qwerty123',
  'abcd1234',
  'admin123',
  '11111111',
  'orulink1',
]);

/**
 * 密码：8-64 位，必须同时包含字母与数字。
 *
 * 上限从 20 放宽到 64：20 位会挡住密码管理器生成的 32 位随机口令，
 * 而随机长口令恰恰是最优解 —— 卡住它等于反向激励用户去构造“好记”的弱密码。
 * 强度的真正来源是长度与不可预测性，不是字符集规则。
 *
 * 与注册页 placeholder「8-64 位，包含字母和数字」保持一致。
 */
export const passwordSchema = z
  .string({ required_error: '请输入密码' })
  .min(8, '密码至少 8 位')
  .max(64, '密码最多 64 位')
  .refine((value: string) => /[A-Za-z]/.test(value), { message: '密码需包含字母' })
  .refine((value: string) => /\d/.test(value), { message: '密码需包含数字' })
  .refine((value: string) => !WEAK_PASSWORDS.has(value.toLowerCase()), {
    message: '密码过于简单，请更换',
  });

/** 6 位数字验证码。 */
export const verificationCodeSchema = z
  .string({ required_error: '请输入验证码' })
  .trim()
  .regex(/^\d{6}$/, '验证码为 6 位数字');

/** 登录标识：学号或邮箱。 */
export const identifierSchema = z
  .string({ required_error: '请输入学号或邮箱' })
  .trim()
  .min(4, '请输入学号或邮箱')
  .max(120, '输入过长');

/** 注册入参。 */
export const registerSchema = z.object({
  name: z
    .string({ required_error: '请输入姓名' })
    .trim()
    .min(2, '姓名至少 2 个字符')
    .max(30, '姓名最多 30 个字符'),
  studentNo: studentNoSchema,
  email: emailSchema,
  phone: phoneSchema,
  password: passwordSchema,
  agreedToTerms: z.boolean().refine((value: boolean) => value === true, {
    message: '请阅读并同意《用户协议》与《隐私政策》',
  }),
});
export type RegisterInput = z.infer<typeof registerSchema>;

/** 登录入参。 */
export const loginSchema = z.object({
  identifier: identifierSchema,
  password: z.string({ required_error: '请输入密码' }).min(1, '请输入密码'),
  rememberMe: z.boolean().default(false),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** 发送重置密码验证码入参。 */
export const sendResetCodeSchema = z.object({
  identifier: identifierSchema,
});
export type SendResetCodeInput = z.infer<typeof sendResetCodeSchema>;

/** 重置密码入参。 */
export const resetPasswordSchema = z.object({
  identifier: identifierSchema,
  code: verificationCodeSchema,
  password: passwordSchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/**
 * 把 ZodError 压平成 `{ 字段名: 错误文案 }`，供响应包络的 fields 字段使用。
 */
export function toFieldErrors(error: z.ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_root';
    // 同一字段只保留第一条错误，避免 UI 上重复提示
    if (!(key in result)) result[key] = issue.message;
  }
  return result;
}

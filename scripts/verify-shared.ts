/**
 * shared 契约包的实证校验脚本。
 *
 * 目的：在不依赖 zod 的前提下，证明
 *   1) 编译期 —— z.infer 推导出的是具体类型（string），而非 any
 *   2) 运行期 —— 各 schema 的接受 / 拒绝行为符合设计稿
 *   3) 字段级错误映射能正确压平 ZodError
 *
 * 本脚本只依赖 @orulink/shared 暴露的类型与 schema，不直接 import zod，
 * 因此与消费方的依赖边界保持一致。
 *
 * 运行: npx tsx scripts/verify-shared.ts
 */
import assert from 'node:assert/strict';

import type { EmailInput } from '../packages/shared/src/schemas.js';
import {
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  emailSchema,
  toFieldErrors,
} from '../packages/shared/src/schemas.js';

/** 从 toFieldErrors 的签名反推错误类型，避免直接 import zod。 */
type SchemaError = Parameters<typeof toFieldErrors>[0];

/**
 * 编译期探针。
 * 若 z.infer 退化为 any，则 `2024001` 也能赋给 Email，@ts-expect-error 会变成
 * 「未使用的抑制指令」而在编译期报错 —— 即本文件本身就是 zod 类型解析的守卫。
 */
const emailProbe: EmailInput = '2024001@orulink.edu.cn';
// @ts-expect-error 数字不是合法邮箱，schema 类型必须收敛为 string
const emailProbeBad: EmailInput = 2024001;

assert.equal(typeof emailProbe, 'string');
void emailProbeBad;
console.log('① 编译期：z.infer 收敛为 string 而非 any —— 通过');

const mustReject = (label: string, run: () => unknown): void => {
  // Node 的 assert.throws(fn, message) 重载：第二个参数为字符串时视为 message
  assert.throws(run, `${label} 应当被拒绝但没有`);
  console.log(`   [拒绝] ${label}`);
};

const mustAccept = (label: string, run: () => unknown): void => {
  const out = run();
  assert.ok(out, `${label} 应当被接受`);
  console.log(`   [接受] ${label} -> ${JSON.stringify(out)}`);
};

console.log('\n② 运行期：schema 行为');

// 邮箱：只校验格式，不限制域名（gmail / qq / 163 / edu.cn 均应通过）
mustAccept('Gmail 邮箱', () => emailSchema.parse('someone@gmail.com'));
mustAccept('QQ 邮箱', () => emailSchema.parse('123456@qq.com'));
mustAccept('edu.cn 邮箱', () => emailSchema.parse('2024001@ORULINK.EDU.CN'));
mustReject('缺 @ 符号', () => emailSchema.parse('not-an-email'));
mustReject('空字符串', () => emailSchema.parse(''));

// 密码策略
mustReject('纯数字弱密码', () =>
  resetPasswordSchema.parse({ identifier: '2024001', code: '123456', password: '12345678' }),
);
mustReject('纯字母密码', () =>
  resetPasswordSchema.parse({ identifier: '2024001', code: '123456', password: 'abcdefgh' }),
);
mustReject('密码不足 8 位', () =>
  resetPasswordSchema.parse({ identifier: '2024001', code: '123456', password: 'Ab1' }),
);
mustAccept('字母+数字密码', () =>
  resetPasswordSchema.parse({ identifier: '2024001', code: '123456', password: 'orulink2026' }),
);

// 验证码格式
mustReject('5 位验证码', () =>
  resetPasswordSchema.parse({ identifier: '2024001', code: '12345', password: 'orulink2026' }),
);
mustReject('含字母的验证码', () =>
  resetPasswordSchema.parse({ identifier: '2024001', code: '12345a', password: 'orulink2026' }),
);

// 手机号
mustReject('无效手机号', () =>
  registerSchema.parse({
    name: '罗同学',
    studentNo: '20240012',
    email: 'a@orulink.edu.cn',
    phone: '123',
    password: 'orulink2026',
    agreedToTerms: true,
  }),
);

// 用户协议
mustReject('未勾选用户协议', () =>
  registerSchema.parse({
    name: '罗同学',
    studentNo: '20240012',
    email: 'a@orulink.edu.cn',
    phone: '13800138000',
    password: 'orulink2026',
    agreedToTerms: false,
  }),
);

// 完整注册样本
mustAccept('完整注册样本', () =>
  registerSchema.parse({
    name: '罗同学',
    studentNo: '20240012',
    email: 'a@orulink.edu.cn',
    phone: '13800138000',
    password: 'orulink2026',
    agreedToTerms: true,
  }),
);

// rememberMe 缺省回落
const loginDefault = loginSchema.parse({ identifier: '2024001', password: 'secret' });
assert.equal(loginDefault.rememberMe, false, 'rememberMe 缺省应为 false');
console.log('   [接受] rememberMe 缺省回落为 false');

console.log('\n③ 字段级错误映射');
const bad = registerSchema.safeParse({
  name: 'x',
  studentNo: 'abc',
  email: 'bad',
  phone: '1',
  password: '1',
  agreedToTerms: false,
});
assert.ok(!bad.success, '非法样本应当校验失败');
const fieldErrors = toFieldErrors(bad.error as SchemaError);
for (const key of ['name', 'studentNo', 'email', 'phone', 'password', 'agreedToTerms']) {
  assert.ok(fieldErrors[key], `缺少字段错误: ${key}`);
}
console.log(JSON.stringify(fieldErrors, null, 2));

console.log('\n全部通过。');

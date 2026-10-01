import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hashPassword, verifyPassword } from './password.js';

/**
 * 口令哈希的单元测试。
 * 纯函数，无需启动服务。
 */
describe('hashPassword / verifyPassword', () => {
  it('同一口令两次哈希结果不同（盐随机）', async () => {
    const a = await hashPassword('orulink2026');
    const b = await hashPassword('orulink2026');
    assert.notEqual(a, b, '盐必须随机，否则相同口令会产生相同哈希');
  });

  it('格式为 scrypt$N$r$p$salt$hash', async () => {
    const stored = await hashPassword('orulink2026');
    const parts = stored.split('$');
    assert.equal(parts.length, 6, '应为 6 段');
    assert.equal(parts[0], 'scrypt');
    assert.equal(parts[1], '32768', 'N 应为 OWASP 建议的 32768');
    assert.equal(parts[2], '8');
    assert.equal(parts[3], '1');
  });

  it('正确口令校验通过', async () => {
    const stored = await hashPassword('orulink2026');
    assert.equal(await verifyPassword('orulink2026', stored), true);
  });

  it('错误口令校验失败', async () => {
    const stored = await hashPassword('orulink2026');
    assert.equal(await verifyPassword('orulink2027', stored), false);
  });

  it('NFKC 归一化：全角小写口令与半角口令视为同一个', async () => {
    const stored = await hashPassword('orulink2026');
    // 全角字符经 NFKC 归一化后应与半角完全一致
    assert.equal(await verifyPassword('ｏｒｕｌｉｎｋ２０２６', stored), true);
  });

  it('NFKC 归一化：大小写仍然敏感', async () => {
    const stored = await hashPassword('orulink2026');
    // 全角大写归一化后得到 ORULINK2026，与原文不同，必须拒绝
    assert.equal(await verifyPassword('ＯＲＵＬＩＮＫ２０２６', stored), false);
  });

  it('格式非法的哈希一律判失败，且不抛异常', async () => {
    for (const bad of ['', 'x', 'notscrypt$1$2$3$4$5', 'scrypt$a$b$c$d$e', 'md5$1$1$1$a$b']) {
      assert.equal(await verifyPassword('orulink2026', bad), false, `应拒绝：${bad}`);
    }
  });

  it('哈希中不包含明文口令', async () => {
    const stored = await hashPassword('orulink2026');
    assert.ok(!stored.includes('orulink2026'), '哈希串泄露了明文');
  });
});
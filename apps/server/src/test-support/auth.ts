import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import type { ApiErrorCode, RegisterInput } from '@orulink/shared';

import { openDatabase, createDatabaseAccess } from '../db/index.js';
import { ApiError } from '../lib/http.js';
import type { IssuedTokens, RefreshTokenPayload } from '../lib/jwt.js';
import { createAuthRepository } from '../modules/auth/auth.repository.js';
import { createAuthService } from '../modules/auth/auth.service.js';

export function apiError(code: ApiErrorCode) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ApiError, `期望 ApiError，实际 ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  };
}

/** 每个测试一库、一个时钟；不使用默认连接，不启动端口，不写任何文件。 */
export function authFixture(t: TestContext) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const database = createDatabaseAccess(db);
  const clock = { now: Date.UTC(2030, 0, 1) };
  const now = () => clock.now;
  const repository = createAuthRepository(database, {
    now, refreshReuseGraceMs: 30_000, codeMaxAttempts: 5,
  });

  let tokenSequence = 0;
  const payloads = new Map<string, RefreshTokenPayload>();
  const verificationCalls: Array<{ plain: string; stored: string }> = [];
  const hash = (plain: string) => `test-hash:${plain.normalize('NFKC')}`;
  const hashPassword = async (plain: string) => hash(plain);
  const verifyPassword = async (plain: string, stored: string) => {
    verificationCalls.push({ plain, stored });
    return hash(plain) === stored;
  };
  const issueTokens = (user: { id: string; studentNo: string; email: string }): IssuedTokens => {
    const sequence = ++tokenSequence;
    const jti = `jti-${sequence}`;
    const refreshToken = `refresh-${sequence}`;
    payloads.set(refreshToken, { sub: user.id, jti, typ: 'refresh' });
    return {
      accessToken: `access-${sequence}`, accessExpiresAt: now() + 900_000,
      refreshToken, refreshJti: jti, refreshExpiresAt: now() + 604_800_000,
    };
  };
  const verifyRefreshToken = (token: string): RefreshTokenPayload => {
    const payload = payloads.get(token);
    if (!payload) throw new ApiError('TOKEN_INVALID');
    return payload;
  };
  const warnings: string[] = [];
  const debug: string[] = [];
  const logger = {
    warn: (message: string) => { warnings.push(message); },
    debug: (message: string) => { debug.push(message); },
  };

  function createService(overrides: Parameters<typeof createAuthService>[0] = {}) {
    return createAuthService({
      repository, now, hashPassword, verifyPassword, issueTokens, verifyRefreshToken,
      generateCode: () => '123456', logger,
      settings: {
        exposeVerificationCode: true, codeLength: 6, codeTtlMs: 300_000,
        codeMaxAttempts: 5, codeResendCooldownMs: 60_000,
      },
      ...overrides,
    });
  }

  function input(index = 1): RegisterInput {
    return {
      name: '测试同学', studentNo: `2024${String(index).padStart(4, '0')}`,
      email: `user${index}@qq.com`, phone: `139${String(index).padStart(8, '0')}`,
      password: 'oldpass2026', agreedToTerms: true,
    };
  }

  function seedUser(index = 1) {
    const value = input(index);
    return repository.insertUser({ ...value, passwordHash: hash(value.password) });
  }

  function seedToken(userId: string, jti: string, token = jti) {
    repository.insertRefreshToken({
      userId, jti, token, expiresAt: new Date(now() + 604_800_000),
      ipAddress: '127.0.0.1', userAgent: 'test-agent',
    });
    const stored = repository.findRefreshTokenByJti(jti);
    assert.ok(stored, '测试令牌创建后应存在');
    return stored;
  }

  return {
    db, database, repository, clock, now, createService, input, seedUser, seedToken,
    hash, hashPassword, verifyPassword, issueTokens, verifyRefreshToken, verificationCalls,
    warnings, debug,
  };
}

export const context = { ipAddress: '127.0.0.1', userAgent: 'test-agent' };

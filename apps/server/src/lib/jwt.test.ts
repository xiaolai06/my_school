import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ApiError } from './http.js';
import {
  hashRefreshToken,
  issueTokens,
  verifyAccessToken,
  verifyRefreshToken,
} from './jwt.js';

/**
 * 双令牌签发与校验的单元测试。
 * 纯逻辑，无需启动服务。
 */

const user = { id: 'user-1', studentNo: '20240012', email: '20240012@orulink.edu.cn' };

describe('issueTokens', () => {
  it('同时下发 access 与 refresh，且 jti 唯一', () => {
    const a = issueTokens(user);
    const b = issueTokens(user);

    assert.ok(a.accessToken.length > 0);
    assert.ok(a.refreshToken.length > 0);
    assert.ok(a.accessExpiresAt > Date.now(), 'access 过期时间应在未来');
    assert.ok(a.refreshExpiresAt > a.accessExpiresAt, 'refresh 应比 access 活得久');
    assert.notEqual(a.refreshJti, b.refreshJti, '每次签发的 jti 必须唯一');
  });

  it('access 与 refresh 是不同的令牌', () => {
    const tokens = issueTokens(user);
    assert.notEqual(tokens.accessToken, tokens.refreshToken);
  });
});

describe('verifyAccessToken', () => {
  it('校验通过并带出载荷', () => {
    const { accessToken } = issueTokens(user);
    const payload = verifyAccessToken(accessToken);

    assert.equal(payload.sub, user.id);
    assert.equal(payload.studentNo, user.studentNo);
    assert.equal(payload.typ, 'access');
  });

  it('被篡改的令牌抛 TOKEN_INVALID', () => {
    const { accessToken } = issueTokens(user);
    const tampered = `${accessToken.slice(0, -3)}xyz`;
    assert.throws(() => verifyAccessToken(tampered), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'TOKEN_INVALID');
      return true;
    });
  });

  it('refresh token 不能当 access token 用（防止类型混淆）', () => {
    const { refreshToken } = issueTokens(user);
    assert.throws(
      () => verifyAccessToken(refreshToken),
      (error: unknown) => error instanceof ApiError && error.code === 'TOKEN_INVALID',
    );
  });

  it('完全非法的字符串抛 TOKEN_INVALID', () => {
    for (const bad of ['', 'abc', 'a.b.c']) {
      assert.throws(
        () => verifyAccessToken(bad),
        (error: unknown) => error instanceof ApiError && error.code === 'TOKEN_INVALID',
        `应拒绝：${bad}`,
      );
    }
  });
});

describe('verifyRefreshToken', () => {
  it('校验通过并带出 jti 与 sub', () => {
    const tokens = issueTokens(user);
    const payload = verifyRefreshToken(tokens.refreshToken);

    assert.equal(payload.sub, user.id);
    assert.equal(payload.jti, tokens.refreshJti);
    assert.equal(payload.typ, 'refresh');
  });

  it('access token 不能当 refresh token 用', () => {
    const { accessToken } = issueTokens(user);
    assert.throws(
      () => verifyRefreshToken(accessToken),
      (error: unknown) => error instanceof ApiError && error.code === 'TOKEN_INVALID',
    );
  });
});

describe('hashRefreshToken', () => {
  it('确定性：同一令牌哈希稳定，便于按哈希查库', () => {
    const token = issueTokens(user).refreshToken;
    assert.equal(hashRefreshToken(token), hashRefreshToken(token));
  });

  it('不同令牌哈希不同', () => {
    assert.notEqual(
      hashRefreshToken(issueTokens(user).refreshToken),
      hashRefreshToken(issueTokens(user).refreshToken),
    );
  });

  it('哈希中不包含令牌原文', () => {
    const token = issueTokens(user).refreshToken;
    assert.ok(!hashRefreshToken(token).includes(token.slice(0, 20)));
  });
});
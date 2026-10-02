import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ApiError } from '../../lib/http.js';
import { hashRefreshToken, issueTokens, verifyRefreshToken, verifyAccessToken } from '../../lib/jwt.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { authFixture, apiError, context } from '../../test-support/auth.js';
import type { UniqueColumn } from './auth.repository.js';
import { createAuthService } from './auth.service.js';

function loginInput(identifier: string, password = 'oldpass2026') {
  return { identifier, password, rememberMe: true };
}

function resetInput(identifier: string, password = 'newpass2026', code = '123456') {
  return { identifier, password, code };
}

describe('AuthService / 注册', () => {
  it('成功注册存哈希、创建会话，返回的 PublicUser 不含私有字段', async (t) => {
    const f = authFixture(t);
    const result = await f.createService().register(f.input(), context);
    const stored = f.repository.findUserById(result.user.id);
    assert.equal(stored?.password_hash, f.hash(f.input().password));
    assert.equal(f.repository.findRefreshTokenByJti(result.tokens.refreshJti)?.user_id, result.user.id);
    for (const key of ['password', 'password_hash', 'password_changed_at', 'updated_at']) {
      assert.equal(Object.hasOwn(result.user, key), false);
    }
    assert.equal(result.user.emailVerified, false);
    assert.equal(f.database.queryOne<{ outcome: string }>('SELECT outcome FROM auth_events')?.outcome, 'success');
  });

  for (const [field, code] of [
    ['studentNo', 'STUDENT_NO_TAKEN'], ['email', 'EMAIL_TAKEN'], ['phone', 'PHONE_TAKEN'],
  ] as const) {
    it(`预检查 ${field} 冲突在哈希前失败，返回字段错误和 409`, async (t) => {
      const f = authFixture(t);
      f.seedUser();
      let calls = 0;
      const service = f.createService({ hashPassword: async () => { calls += 1; return 'unused'; } });
      await assert.rejects(service.register({ ...f.input(2), [field]: f.input()[field] }, context), (error) => {
        apiError(code)(error);
        assert.ok(error instanceof ApiError);
        assert.equal(error.status, 409);
        assert.ok(error.fields?.[field]);
        return true;
      });
      assert.equal(calls, 0);
    });
  }

  for (const [field, column, code] of [
    ['studentNo', 'student_no', 'STUDENT_NO_TAKEN'], ['email', 'email', 'EMAIL_TAKEN'], ['phone', 'phone', 'PHONE_TAKEN'],
  ] as const satisfies ReadonlyArray<readonly [string, UniqueColumn, string]>) {
    it(`预检查之后发生 ${column} 唯一索引冲突，仍翻译为 409`, async (t) => {
      const f = authFixture(t);
      const original = f.input();
      const service = f.createService({
        hashPassword: async (plain) => {
          // 在 service 的预检查与 INSERT 之间插入冲突账号，模拟真正的 TOCTOU。
          f.repository.insertUser({ ...f.input(2), [field]: original[field], passwordHash: f.hash('other') });
          return f.hash(plain);
        },
      });
      await assert.rejects(service.register(original, context), apiError(code));
      assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM users')?.count, 1);
      assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM refresh_tokens')?.count, 0);
    });
  }

  it('两个异步注册相同账号，恰好一个成功且只创建一个用户', async (t) => {
    const f = authFixture(t);
    const service = f.createService();
    const results = await Promise.allSettled([service.register(f.input(), context), service.register(f.input(), context)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const loser = results.find((r) => r.status === 'rejected');
    assert.ok(loser && loser.status === 'rejected');
    assert.ok(loser.reason instanceof ApiError && loser.reason.status === 409);
    assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM users')?.count, 1);
  });

  it('哈希或数据库异常原样传播，不伪装成唯一约束冲突', async (t) => {
    const f = authFixture(t);
    const failure = new Error('hash unavailable');
    await assert.rejects(f.createService({ hashPassword: async () => { throw failure; } }).register(f.input(), context),
      (error) => error === failure);
    assert.equal(f.repository.findUserByIdentifier(f.input().studentNo), undefined);
    f.db.exec("CREATE TRIGGER fail BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END");
    await assert.rejects(f.createService().register(f.input(), context), /storage unavailable/);
  });
});

describe('AuthService / 登录与账号状态', () => {
  it('学号和大小写邮箱都可登录，会话与审计归属正确', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    for (const identifier of [user.student_no, ` ${user.email.toUpperCase()} `]) {
      const result = await service.login(loginInput(identifier), context);
      assert.equal(result.user.id, user.id);
      assert.equal(f.repository.findRefreshTokenByJti(result.tokens.refreshJti)?.user_id, user.id);
    }
    assert.equal(f.verificationCalls.length, 2);
  });

  it('不存在的用户仍调用密码校验，并与密码错误返回相同码', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    await assert.rejects(service.login(loginInput('missing'), context), apiError('INVALID_CREDENTIALS'));
    assert.equal(f.verificationCalls.length, 1);
    assert.ok(f.verificationCalls[0]?.stored.startsWith('scrypt$'));
    await assert.rejects(service.login(loginInput(user.student_no, 'wrong'), context), apiError('INVALID_CREDENTIALS'));
    assert.equal(f.verificationCalls.length, 2);
    assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM refresh_tokens')?.count, 0);
    assert.equal(f.database.queryOne<{ count: number }>("SELECT COUNT(*) AS count FROM auth_events WHERE outcome = 'failure'")?.count, 2);
  });

  for (const [status, code] of [['disabled', 'ACCOUNT_DISABLED'], ['pending', 'ACCOUNT_NOT_READY']] as const) {
    for (const action of ['login', 'refresh', 'sendResetCode', 'resetPassword'] as const) {
      it(`${status} 账号不能 ${action}`, async (t) => {
        const f = authFixture(t);
        const user = f.seedUser();
        const tokens = f.issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
        f.seedToken(user.id, tokens.refreshJti, tokens.refreshToken);
        f.database.execute('UPDATE users SET status = ? WHERE id = ?', status, user.id);
        const service = f.createService();
        if (action === 'login') await assert.rejects(service.login(loginInput(user.student_no), context), apiError(code));
        if (action === 'refresh') assert.throws(() => service.refresh(tokens.refreshToken, context), apiError(code));
        if (action === 'sendResetCode') assert.throws(() => service.sendResetCode({ identifier: user.student_no }, context), apiError(code));
        if (action === 'resetPassword') await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError(code));
        assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
        assert.equal(f.repository.findRefreshTokenByJti(tokens.refreshJti)?.revoked_at, null);
      });
    }
  }
});

describe('AuthService / refresh 与登出', () => {
  it('非法 JWT 在访问 repository 前被拒绝', (t) => {
    const f = authFixture(t);
    const service = f.createService({ repository: {
      ...f.repository, findRefreshTokenByJti: () => { throw new Error('must not query'); },
    } });
    assert.throws(() => service.refresh('invalid', context), apiError('TOKEN_INVALID'));
  });

  for (const scenario of ['missing', 'wrong-owner', 'bad-hash', 'expired'] as const) {
    it(`刷新拒绝 ${scenario} 的凭证，未修改任何会话`, (t) => {
      const f = authFixture(t);
      const user = f.seedUser();
      const other = f.seedUser(2);
      const tokens = f.issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
      if (scenario !== 'missing') f.seedToken(scenario === 'wrong-owner' ? other.id : user.id, tokens.refreshJti, tokens.refreshToken);
      if (scenario === 'bad-hash') f.database.execute('UPDATE refresh_tokens SET token_hash = ?', hashRefreshToken('different'));
      if (scenario === 'expired') f.clock.now += 604_800_000;
      assert.throws(() => f.createService().refresh(tokens.refreshToken, context), apiError(scenario === 'expired' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID'));
      assert.equal(f.repository.findRefreshTokenByJti(tokens.refreshJti)?.revoked_at ?? null, null);
      assert.equal(f.repository.findRefreshTokenByJti('jti-2'), undefined);
    });
  }

  it('宽容窗口内重复使用不写失败审计、不吊销胜出会话', async (t) => {
    const f = authFixture(t);
    f.seedUser();
    const service = f.createService();
    const initial = await service.login(loginInput(f.input().studentNo), context);
    const rotated = service.refresh(initial.tokens.refreshToken, context);
    assert.throws(() => service.refresh(initial.tokens.refreshToken, context), apiError('TOKEN_INVALID'));
    assert.equal(f.repository.findRefreshTokenByJti(rotated.tokens.refreshJti)?.revoked_at, null);
    assert.equal(f.warnings.length, 0);
    assert.equal(f.debug.length, 1);
    assert.equal(f.database.queryOne<{ count: number }>("SELECT COUNT(*) AS count FROM auth_events WHERE outcome = 'failure'")?.count, 0);
  });

  it('窗口外重放吊销所属用户所有会话，但不牵连另一用户', async (t) => {
    const f = authFixture(t);
    f.seedUser();
    const other = f.seedUser(2);
    f.seedToken(other.id, 'other-user');
    const service = f.createService();
    const initial = await service.login(loginInput(f.input().studentNo), context);
    const rotated = service.refresh(initial.tokens.refreshToken, context);
    f.clock.now += 30_000;
    assert.throws(() => service.refresh(initial.tokens.refreshToken, context), apiError('TOKEN_INVALID'));
    assert.ok(f.repository.findRefreshTokenByJti(rotated.tokens.refreshJti)?.revoked_at);
    assert.equal(f.repository.findRefreshTokenByJti('other-user')?.revoked_at, null);
    assert.equal(f.warnings.length, 1);
    assert.match(f.database.queryOne<{ detail: string }>("SELECT detail FROM auth_events WHERE outcome = 'failure'")?.detail ?? '', /重放/);
  });

  it('正常登出只吊销当前设备，重复登出幂等；失效 JWT 可忽略', async (t) => {
    const f = authFixture(t);
    f.seedUser();
    const service = f.createService();
    const first = await service.login(loginInput(f.input().studentNo), context);
    const second = await service.login(loginInput(f.input().studentNo), context);
    service.logout(first.tokens.refreshToken, context);
    service.logout(first.tokens.refreshToken, context);
    service.logout(undefined, context);
    service.logout('invalid', context);
    assert.ok(f.repository.findRefreshTokenByJti(first.tokens.refreshJti)?.revoked_at);
    assert.equal(f.repository.findRefreshTokenByJti(second.tokens.refreshJti)?.revoked_at, null);
    assert.throws(() => service.refresh(first.tokens.refreshToken, context), apiError('TOKEN_INVALID'));
    assert.equal(f.warnings.length, 0);
  });

  it('登出的数据库异常不能被吞成成功', async (t) => {
    const f = authFixture(t);
    f.seedUser();
    const session = await f.createService().login(loginInput(f.input().studentNo), context);
    const failure = new Error('revoke failed');
    const service = f.createService({ repository: {
      ...f.repository, revokeRefreshToken: () => { throw failure; },
    } });
    assert.throws(() => service.logout(session.tokens.refreshToken, context), (error) => error === failure);
    assert.equal(f.repository.findRefreshTokenByJti(session.tokens.refreshJti)?.revoked_at, null);
  });
});

describe('AuthService / 找回密码', () => {
  it('默认密码学随机源生成六位数字码，仓库只保存哈希', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = createAuthService({
      repository: f.repository, now: f.now, logger: { warn() {}, debug() {} },
      settings: { exposeVerificationCode: true },
    });
    const result = service.sendResetCode({ identifier: user.student_no }, context);
    assert.match(result.devCode ?? '', /^\d{6}$/);
    const stored = f.repository.findLatestActiveCode(user.student_no, 'reset_password');
    assert.ok(stored && stored.code_hash !== result.devCode);
  });

  it('未注册标识发码/重置均返回 IDENTITY_NOT_FOUND', async (t) => {
    const f = authFixture(t);
    const service = f.createService();
    assert.throws(() => service.sendResetCode({ identifier: 'missing' }, context), apiError('IDENTITY_NOT_FOUND'));
    await assert.rejects(service.resetPassword(resetInput('missing'), context), apiError('IDENTITY_NOT_FOUND'));
  });

  it('发码只存哈希，有效期与冷却正确；邮箱、学号共享重发冷却', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    const result = service.sendResetCode({ identifier: user.email.toUpperCase() }, context);
    assert.equal(result.devCode, '123456');
    assert.equal(result.cooldownSeconds, 60);
    const code = f.repository.findLatestActiveCode(user.student_no, 'reset_password');
    assert.ok(code && code.code_hash !== '123456');
    assert.equal(code.expires_at, new Date(f.now() + 300_000).toISOString());
    for (const identifier of [user.email, user.student_no]) {
      assert.throws(() => service.sendResetCode({ identifier }, context), apiError('RATE_LIMITED'));
    }
    f.clock.now += 59_999;
    assert.throws(() => service.sendResetCode({ identifier: user.email }, context), apiError('RATE_LIMITED'));
    f.clock.now += 1;
    service.sendResetCode({ identifier: user.email }, context);
    assert.notEqual(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.id, code.id);
  });

  it('关闭开发暴露时，验证码既不返回也不写日志', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService({ settings: { exposeVerificationCode: false } });
    const result = service.sendResetCode({ identifier: user.student_no }, context);
    assert.equal(Object.hasOwn(result, 'devCode'), false);
    assert.equal(f.warnings.length, 0);
    assert.ok(f.repository.findLatestActiveCode(user.student_no, 'reset_password'));
  });

  it('未发码时不能改密', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    await assert.rejects(f.createService().resetPassword(resetInput(user.student_no), context), apiError('CODE_INVALID'));
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
  });

  it('到期的边界时刻即 CODE_EXPIRED，旧密码保持不变', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    service.sendResetCode({ identifier: user.student_no }, context);
    f.clock.now += 300_000;
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError('CODE_EXPIRED'));
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
  });

  it('前四次错误为 CODE_INVALID，第五次消费验证码并拒绝复用', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    service.sendResetCode({ identifier: user.student_no }, context);
    for (let value = 1; value <= 5; value += 1) {
      await assert.rejects(service.resetPassword(resetInput(user.student_no, 'newpass2026', '999999'), context),
        apiError(value === 5 ? 'CODE_ATTEMPTS_EXCEEDED' : 'CODE_INVALID'));
    }
    assert.equal(f.database.queryOne<{ attempts: number }>('SELECT attempts FROM verification_codes')?.attempts, 5);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password'), undefined);
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError('CODE_INVALID'));
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
  });

  it('已有耗尽记录即使输入正确码，也不能改密', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    service.sendResetCode({ identifier: user.student_no }, context);
    f.database.execute('UPDATE verification_codes SET attempts = 5');
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError('CODE_ATTEMPTS_EXCEEDED'));
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
  });

  it('新旧密码相同时拒绝，不消耗正确码', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    service.sendResetCode({ identifier: user.student_no }, context);
    await assert.rejects(service.resetPassword(resetInput(user.student_no, 'oldpass2026'), context), apiError('WEAK_PASSWORD'));
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.consumed_at, null);
  });

  it('正确码改密成功，吊销旧设备会话，保留新会话', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const old = f.seedToken(user.id, 'old-device');
    const service = f.createService();
    service.sendResetCode({ identifier: user.email }, context);
    const result = await service.resetPassword(resetInput(user.email), context);
    assert.equal(f.repository.findUserById(user.id)?.password_hash, f.hash('newpass2026'));
    assert.ok(f.repository.findRefreshTokenByJti(old.jti)?.revoked_at);
    assert.equal(f.repository.findRefreshTokenByJti(result.tokens.refreshJti)?.revoked_at, null);
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError('CODE_INVALID'));
    await assert.rejects(service.login(loginInput(user.student_no), context), apiError('INVALID_CREDENTIALS'));
    assert.equal((await service.login(loginInput(user.student_no, 'newpass2026'), context)).user.id, user.id);
  });

  it('同一正确码的两个异步改密，只有一次成功', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService();
    service.sendResetCode({ identifier: user.student_no }, context);
    const results = await Promise.allSettled([
      service.resetPassword(resetInput(user.student_no), context),
      service.resetPassword(resetInput(user.student_no), context),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const loser = results.find((r) => r.status === 'rejected');
    assert.ok(loser && loser.status === 'rejected');
    apiError('CODE_INVALID')(loser.reason);
    assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM refresh_tokens')?.count, 1);
  });

  it('验证码在 await 哈希期间过期，提交时拒绝改密且保留旧会话', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const old = f.seedToken(user.id, 'old-device');
    const service = f.createService({ hashPassword: async (plain) => {
      f.clock.now += 300_000;
      return f.hash(plain);
    } });
    service.sendResetCode({ identifier: user.student_no }, context);
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError('CODE_INVALID'));
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
    assert.deepEqual(f.repository.findRefreshTokenByJti(old.jti), old);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.consumed_at, null);
  });

  it('哈希期间其他请求先消费验证码，当前提交不能再次改密', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const service = f.createService({ hashPassword: async (plain) => {
      const code = f.repository.findLatestActiveCode(user.student_no, 'reset_password');
      assert.ok(code);
      f.repository.consumeVerificationCode(code.id);
      return f.hash(plain);
    } });
    service.sendResetCode({ identifier: user.student_no }, context);
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), apiError('CODE_INVALID'));
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
  });

  it('JWT 签发失败不会提前消费验证码或修改密码', async (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const failure = new Error('token issuance failed');
    const service = f.createService({ issueTokens: () => { throw failure; } });
    service.sendResetCode({ identifier: user.student_no }, context);
    await assert.rejects(service.resetPassword(resetInput(user.student_no), context), (error) => error === failure);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.consumed_at, null);
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
  });
});

describe('AuthService / 真实密码与 JWT 集成', () => {
  it('注入真实 crypto 实现可完成注册→登录→刷新→改密→旧会话拒绝', async (t) => {
    const f = authFixture(t);
    f.clock.now = Date.now();
    const service = f.createService({ hashPassword, verifyPassword, issueTokens, verifyRefreshToken });
    const registered = await service.register(f.input(), context);
    assert.equal(verifyAccessToken(registered.tokens.accessToken).sub, registered.user.id);
    const login = await service.login(loginInput(f.input().email), context);
    const refreshed = service.refresh(login.tokens.refreshToken, context);
    service.sendResetCode({ identifier: f.input().email }, context);
    const reset = await service.resetPassword(resetInput(f.input().studentNo), context);
    assert.equal(verifyRefreshToken(reset.tokens.refreshToken).sub, registered.user.id);
    assert.throws(() => service.refresh(refreshed.tokens.refreshToken, context), apiError('TOKEN_INVALID'));
    assert.ok(await verifyPassword('newpass2026', f.repository.findUserById(registered.user.id)?.password_hash ?? ''));
  });
});

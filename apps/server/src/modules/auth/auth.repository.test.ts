import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hashRefreshToken } from '../../lib/jwt.js';
import { authFixture } from '../../test-support/auth.js';
import { UniqueConstraintError } from './auth.repository.js';

function resetCode(f: ReturnType<typeof authFixture>, userId: string, target: string) {
  f.repository.insertVerificationCode({
    userId, target, purpose: 'reset_password', codeHash: 'code-hash', expiresAt: new Date(f.now() + 300_000),
  });
  const code = f.repository.findLatestActiveCode(target, 'reset_password');
  assert.ok(code);
  return code;
}

function rotation(f: ReturnType<typeof authFixture>, userId: string, oldJti = 'old', newJti = 'next') {
  return {
    userId, oldJti, newJti, newToken: `token-${newJti}`, expiresAt: new Date(f.now() + 604_800_000),
    userAgent: 'test-agent', ipAddress: '127.0.0.1',
  };
}

describe('AuthRepository / 用户与唯一索引（真实 SQLite）', () => {
  it('规范化邮箱、学号查询，且不同实例没有数据串扰', (t) => {
    const f = authFixture(t);
    const other = authFixture(t);
    const user = f.repository.insertUser({ ...f.input(), email: 'USER1@QQ.COM', passwordHash: f.hash('pass') });
    assert.equal(user.email, 'user1@qq.com');
    assert.equal(f.repository.findUserByIdentifier(' USER1@QQ.COM ')?.id, user.id);
    assert.equal(f.repository.findUserByStudentNo(user.student_no)?.id, user.id);
    assert.equal(other.repository.findUserById(user.id), undefined);
  });

  it('一次查询可返回分别属于不同用户的三种冲突', (t) => {
    const f = authFixture(t);
    const a = f.seedUser(1);
    const b = f.seedUser(2);
    const c = f.seedUser(3);
    assert.deepEqual(f.repository.findRegistrationConflicts({
      studentNo: a.student_no, email: b.email.toUpperCase(), phone: c.phone,
    }), { studentNo: true, email: true, phone: true });
    assert.deepEqual(f.repository.findRegistrationConflicts(f.input(4)), {});
  });

  for (const [field, column] of [
    ['studentNo', 'student_no'], ['email', 'email'], ['phone', 'phone'],
  ] as const) {
    it(`${field} 的真实唯一索引冲突携带准确列名`, (t) => {
      const f = authFixture(t);
      f.seedUser();
      const existing = f.input();
      assert.throws(() => f.repository.insertUser({
        ...f.input(2), [field]: existing[field], passwordHash: f.hash('pass'),
      }), (error) => error instanceof UniqueConstraintError && error.column === column);
      assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM users')?.count, 1);
    });
  }

  it('非唯一约束异常原样抛出，不误翻译成注册冲突', (t) => {
    const f = authFixture(t);
    f.db.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'test database failure'); END`);
    assert.throws(() => f.seedUser(), (error) => {
      assert.ok(error instanceof Error && !(error instanceof UniqueConstraintError));
      assert.match(error.message, /test database failure/);
      return true;
    });
  });
});

describe('AuthRepository / 验证码', () => {
  it('仅使同 target + purpose 的旧码失效，不影响另一用途', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const old = resetCode(f, user.id, user.student_no);
    f.repository.insertVerificationCode({
      userId: user.id, target: user.student_no, purpose: 'bind_email',
      codeHash: 'bind-hash', expiresAt: new Date(f.now() + 300_000),
    });
    f.clock.now += 1;
    const next = resetCode(f, user.id, user.student_no);
    assert.notEqual(next.id, old.id);
    assert.ok(f.database.queryOne<{ consumed_at: string }>('SELECT consumed_at FROM verification_codes WHERE id = ?', old.id)?.consumed_at);
    assert.ok(f.repository.findLatestActiveCode(user.student_no, 'bind_email'));
    assert.equal(f.repository.findLastCodeSentAt(user.student_no, 'reset_password'), new Date(f.now()).toISOString());
  });

  it('新码插入外键失败时，之前有效的验证码不能被提前消费', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const old = resetCode(f, user.id, user.student_no);
    assert.throws(() => resetCode(f, 'missing-user', user.student_no), /FOREIGN KEY/);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.id, old.id);
  });

  it('RETURNING 返回本次递增值，库中累计值准确', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const code = resetCode(f, user.id, user.student_no);
    for (let value = 1; value <= 5; value += 1) assert.equal(f.repository.incrementCodeAttempts(code.id), value);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.attempts, 5);
    assert.equal(f.repository.incrementCodeAttempts('missing'), 0);
  });
});

describe('AuthRepository / refresh 轮换', () => {
  it('原子轮换：只存哈希、写入后继、保留请求上下文', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const old = f.seedToken(user.id, 'old', 'secret-token');
    assert.equal(old.token_hash, hashRefreshToken('secret-token'));
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id)), 'rotated');
    const before = f.repository.findRefreshTokenByJti('old');
    const after = f.repository.findRefreshTokenByJti('next');
    assert.equal(before?.replaced_by, 'next');
    assert.equal(before?.revoked_at, new Date(f.now()).toISOString());
    assert.equal(after?.revoked_at, null);
    assert.equal(after?.token_hash, hashRefreshToken('token-next'));
    assert.equal(after?.user_agent, 'test-agent');
    assert.equal(after?.ip_address, '127.0.0.1');
  });

  it('新 jti 冲突导致 INSERT 失败时，旧令牌撤销及 replaced_by 一起回滚', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const old = f.seedToken(user.id, 'old');
    const existing = f.seedToken(user.id, 'next');
    assert.throws(() => f.repository.rotateRefreshToken(rotation(f, user.id)), /UNIQUE/);
    assert.deepEqual(f.repository.findRefreshTokenByJti('old'), old);
    assert.deepEqual(f.repository.findRefreshTokenByJti('next'), existing);
  });

  it('重复使用只能生成一个后继，宽容窗口内不吊销胜出令牌', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    f.seedToken(user.id, 'old');
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id)), 'rotated');
    for (let index = 0; index < 7; index += 1) {
      assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id, 'old', `loser-${index}`)), 'raced');
      assert.equal(f.repository.findRefreshTokenByJti(`loser-${index}`), undefined);
    }
    assert.equal(f.repository.findRefreshTokenByJti('next')?.revoked_at, null);
    assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM refresh_tokens')?.count, 2);
  });

  it('宽容窗口边界：29,999ms 属 raced，30,000ms 重放只吊销所属用户会话', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const other = f.seedUser(2);
    f.seedToken(user.id, 'old');
    f.seedToken(user.id, 'another-device');
    f.seedToken(other.id, 'other-user');
    f.repository.rotateRefreshToken(rotation(f, user.id));
    f.clock.now += 29_999;
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id, 'old', 'raced')), 'raced');
    assert.equal(f.repository.findRefreshTokenByJti('another-device')?.revoked_at, null);
    f.clock.now += 1;
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id, 'old', 'replay')), 'replayed');
    assert.ok(f.repository.findRefreshTokenByJti('next')?.revoked_at);
    assert.ok(f.repository.findRefreshTokenByJti('another-device')?.revoked_at);
    assert.equal(f.repository.findRefreshTokenByJti('other-user')?.revoked_at, null);
  });

  it('正常登出失效不视为重放，不吊销另一设备', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    f.seedToken(user.id, 'old');
    f.seedToken(user.id, 'other-device');
    f.repository.revokeRefreshToken('old');
    f.clock.now += 30_001;
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id)), 'missing');
    assert.equal(f.repository.findRefreshTokenByJti('other-device')?.revoked_at, null);
  });

  it('伪造 userId 引用其他用户已轮换的 jti，不能吊销受害者会话', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const attacker = f.seedUser(2);
    f.seedToken(user.id, 'old');
    f.repository.rotateRefreshToken(rotation(f, user.id));
    f.clock.now += 30_000;
    assert.equal(f.repository.rotateRefreshToken(rotation(f, attacker.id, 'old', 'attack')), 'missing');
    assert.equal(f.repository.findRefreshTokenByJti('next')?.revoked_at, null);
  });

  it('不存在或已到期的令牌不能产生后继', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id)), 'missing');
    f.seedToken(user.id, 'old');
    f.clock.now += 604_800_000;
    assert.equal(f.repository.rotateRefreshToken(rotation(f, user.id)), 'missing');
    assert.equal(f.repository.findRefreshTokenByJti('next'), undefined);
  });
});

describe('AuthRepository / 改密事务', () => {
  it('消费码、改密、吊销旧会话同处事务；不影响另一用户，码不可复用', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const other = f.seedUser(2);
    const code = resetCode(f, user.id, user.student_no);
    f.seedToken(user.id, 'device-a');
    f.seedToken(user.id, 'device-b');
    f.seedToken(other.id, 'other-user');
    f.clock.now += 1;
    assert.equal(f.repository.applyPasswordReset({ userId: user.id, passwordHash: 'new-hash', codeId: code.id }), true);
    assert.equal(f.repository.findUserById(user.id)?.password_hash, 'new-hash');
    assert.equal(f.repository.findUserById(user.id)?.password_changed_at, new Date(f.now()).toISOString());
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password'), undefined);
    assert.ok(f.repository.findRefreshTokenByJti('device-a')?.revoked_at);
    assert.ok(f.repository.findRefreshTokenByJti('device-b')?.revoked_at);
    assert.equal(f.repository.findRefreshTokenByJti('other-user')?.revoked_at, null);
    assert.equal(f.repository.applyPasswordReset({ userId: user.id, passwordHash: 'another', codeId: code.id }), false);
    assert.equal(f.repository.findUserById(user.id)?.password_hash, 'new-hash');
  });

  for (const scenario of ['wrong-user', 'wrong-purpose', 'expired', 'exhausted', 'consumed', 'missing'] as const) {
    it(`提交时重新校验验证码条件：${scenario}`, (t) => {
      const f = authFixture(t);
      const user = f.seedUser();
      const other = f.seedUser(2);
      const code = resetCode(f, user.id, user.student_no);
      f.seedToken(user.id, 'session');
      if (scenario === 'wrong-purpose') f.database.execute("UPDATE verification_codes SET purpose = 'bind_email' WHERE id = ?", code.id);
      if (scenario === 'expired') f.clock.now += 300_000;
      if (scenario === 'exhausted') f.database.execute('UPDATE verification_codes SET attempts = 5 WHERE id = ?', code.id);
      if (scenario === 'consumed') f.repository.consumeVerificationCode(code.id);
      const codeBefore = f.database.queryOne('SELECT * FROM verification_codes WHERE id = ?', code.id);
      assert.equal(f.repository.applyPasswordReset({
        userId: scenario === 'wrong-user' ? other.id : user.id,
        passwordHash: 'must-not-change', codeId: scenario === 'missing' ? 'missing' : code.id,
      }), false);
      assert.deepEqual(f.repository.findUserById(user.id), user);
      assert.deepEqual(f.database.queryOne('SELECT * FROM verification_codes WHERE id = ?', code.id), codeBefore);
      assert.equal(f.repository.findRefreshTokenByJti('session')?.revoked_at, null);
    });
  }

  for (const failingTable of ['users', 'refresh_tokens'] as const) {
    it(`${failingTable} 写入失败时，密码、验证码及旧会话全部回滚`, (t) => {
      const f = authFixture(t);
      const user = f.seedUser();
      const code = resetCode(f, user.id, user.student_no);
      const old = f.seedToken(user.id, 'session');
      const failureTriggers = {
        users: "CREATE TRIGGER fail_write BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT, 'test reset failure'); END",
        refresh_tokens: "CREATE TRIGGER fail_write BEFORE UPDATE ON refresh_tokens BEGIN SELECT RAISE(ABORT, 'test reset failure'); END",
      } as const;
      f.db.exec(failureTriggers[failingTable]);
      assert.throws(() => f.repository.applyPasswordReset({
        userId: user.id, passwordHash: 'new', codeId: code.id,
      }), /test reset failure/);
      assert.deepEqual(f.repository.findUserById(user.id), user);
      assert.deepEqual(f.repository.findLatestActiveCode(user.student_no, 'reset_password'), code);
      assert.deepEqual(f.repository.findRefreshTokenByJti('session'), old);
    });
  }

  it('账号在提交前被禁用，验证码消费也会回滚', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    const code = resetCode(f, user.id, user.student_no);
    f.database.execute("UPDATE users SET status = 'disabled' WHERE id = ?", user.id);
    assert.throws(() => f.repository.applyPasswordReset({ userId: user.id, passwordHash: 'new', codeId: code.id }), /账号已不可用/);
    assert.equal(f.repository.findUserById(user.id)?.password_hash, user.password_hash);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password')?.consumed_at, null);
  });

  it('删除用户级联清理其验证码与会话，审计事件保留', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    resetCode(f, user.id, user.student_no);
    f.seedToken(user.id, 'session');
    f.repository.recordAuthEvent({ userId: user.id, event: 'login', identifier: user.email.toUpperCase(), outcome: 'success', ipAddress: null, userAgent: null });
    assert.equal(f.database.queryOne<{ identifier: string }>('SELECT identifier FROM auth_events')?.identifier, user.email);
    f.database.execute('DELETE FROM users WHERE id = ?', user.id);
    assert.equal(f.repository.findRefreshTokenByJti('session'), undefined);
    assert.equal(f.repository.findLatestActiveCode(user.student_no, 'reset_password'), undefined);
    assert.equal(f.database.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM auth_events')?.count, 1);
  });
});

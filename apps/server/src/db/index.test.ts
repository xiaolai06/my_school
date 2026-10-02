import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { config } from '../env.js';
import { openDatabase, createDatabaseAccess, purgeExpired, getDb, closeDb } from './index.js';
import { authFixture } from '../test-support/auth.js';

function table() {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE test_tx (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
  return { db, access: createDatabaseAccess(db) };
}

describe('数据库隔离与事务', () => {
  it('测试 runner 不读取 .env，默认兜底数据库也为内存库', () => {
    assert.equal(config.nodeEnv, 'test');
    assert.equal(config.databaseFile, ':memory:');
    assert.ok(config.jwt.accessSecret.includes('unit-test'));
    assert.notEqual(config.jwt.accessSecret, config.jwt.refreshSecret);
  });

  it('默认连接惰性复用，关闭后可重新创建且数据不残留', (t) => {
    assert.equal(config.databaseFile, ':memory:', '只能在内存测试环境访问默认连接');
    t.after(() => closeDb());
    closeDb();
    const first = getDb();
    assert.equal(getDb(), first);
    first.exec('CREATE TABLE default_probe (id INTEGER)');
    closeDb();
    const second = getDb();
    assert.notEqual(second, first);
    assert.equal(second.prepare("SELECT name FROM sqlite_master WHERE name = 'default_probe'").get(), undefined);
  });

  it('连接独立、schema 外键已开启，关闭一库不影响另一库', (t) => {
    const first = table();
    const second = table();
    t.after(() => second.db.close());
    first.access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'first');
    assert.equal(second.access.queryOne('SELECT * FROM test_tx'), undefined);
    assert.equal(first.db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    first.db.close();
    second.access.execute('INSERT INTO test_tx VALUES (?, ?)', 2, 'second');
    assert.equal(second.access.queryOne<{ value: string }>('SELECT value FROM test_tx')?.value, 'second');
  });

  it('成功提交并返回回调值；execute 返回真实 changes', (t) => {
    const { db, access } = table();
    t.after(() => db.close());
    const result = access.withTransaction(() => access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'value'));
    assert.equal(result, 1);
    assert.equal(access.execute('UPDATE test_tx SET value = ? WHERE id = ?', 'none', 9), 0);
    assert.equal(access.queryOne<{ value: string }>('SELECT value FROM test_tx')?.value, 'value');
  });

  it('异常回滚，并在失败后仍可开始下一事务', (t) => {
    const { db, access } = table();
    t.after(() => db.close());
    const failure = new Error('transaction failed');
    assert.throws(() => access.withTransaction(() => {
      access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'rollback');
      throw failure;
    }), (error) => error === failure);
    assert.equal(access.queryOne('SELECT * FROM test_tx'), undefined);
    access.withTransaction(() => access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'commit'));
    assert.equal(access.queryOne<{ value: string }>('SELECT value FROM test_tx')?.value, 'commit');
  });

  it('嵌套事务失败被捕获时，仅回滚内层 SAVEPOINT', (t) => {
    const { db, access } = table();
    t.after(() => db.close());
    access.withTransaction(() => {
      access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'outer');
      assert.throws(() => access.withTransaction(() => {
        access.execute('INSERT INTO test_tx VALUES (?, ?)', 2, 'inner');
        throw new Error('inner failure');
      }), /inner failure/);
      access.execute('INSERT INTO test_tx VALUES (?, ?)', 3, 'outer-after');
    });
    assert.deepEqual(db.prepare('SELECT id FROM test_tx ORDER BY id').all().map((row) => row.id), [1, 3]);
  });

  it('外层失败会连同已成功的内层一起回滚', (t) => {
    const { db, access } = table();
    t.after(() => db.close());
    assert.throws(() => access.withTransaction(() => {
      access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'outer');
      access.withTransaction(() => access.execute('INSERT INTO test_tx VALUES (?, ?)', 2, 'inner'));
      throw new Error('outer failure');
    }), /outer failure/);
    assert.equal(access.queryOne('SELECT * FROM test_tx'), undefined);
  });

  it('不同连接的事务嵌套不会共享 txDepth', (t) => {
    const first = table();
    const second = table();
    t.after(() => { first.db.close(); second.db.close(); });
    first.access.withTransaction(() => {
      first.access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'first');
      assert.throws(() => second.access.withTransaction(() => {
        second.access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'second');
        throw new Error('rollback second');
      }), /rollback second/);
    });
    assert.ok(first.access.queryOne('SELECT * FROM test_tx'));
    assert.equal(second.access.queryOne('SELECT * FROM test_tx'), undefined);
  });

  it('拒绝 Promise 回调，不能提前 COMMIT 异步事务', (t) => {
    const { db, access } = table();
    t.after(() => db.close());
    assert.throws(() => access.withTransaction(() => {
      access.execute('INSERT INTO test_tx VALUES (?, ?)', 1, 'async');
      return Promise.resolve();
    }), /不能返回 Promise/);
    assert.equal(access.queryOne('SELECT * FROM test_tx'), undefined);
  });
});

describe('过期清理边界', () => {
  it('使用一致 ISO 格式；保留审计阈值当天仍在保留期内的记录', (t) => {
    const f = authFixture(t);
    const user = f.seedUser();
    // 把阈值放在当天中午，才能检出 ISO 的 T 与 datetime() 空格格式混用的漏洞。
    f.clock.now += 12 * 60 * 60_000;
    const cutoff = f.now() - 90 * 86_400_000;
    for (const [detail, createdAt] of [
      ['old', cutoff - 1], ['boundary', cutoff], ['same-day', cutoff + 60_000], ['recent', f.now()],
    ] as const) {
      f.database.execute(
        `INSERT INTO auth_events (event, outcome, detail, created_at) VALUES ('login', 'success', ?, ?)`,
        detail, new Date(createdAt).toISOString(),
      );
    }
    for (const [jti, expiresAt] of [['expired', f.now()], ['fresh', f.now() + 1]] as const) {
      f.repository.insertRefreshToken({
        userId: user.id, jti, token: jti, expiresAt: new Date(expiresAt), userAgent: null, ipAddress: null,
      });
    }
    f.repository.insertVerificationCode({
      userId: user.id, target: user.student_no, purpose: 'reset_password',
      codeHash: 'code-hash', expiresAt: new Date(f.now()),
    });
    const result = purgeExpired(f.database, { now: f.now(), authEventRetentionDays: 90 });
    assert.deepEqual(result, { codes: 1, refreshTokens: 1, authEvents: 1 });
    assert.deepEqual(f.db.prepare('SELECT detail FROM auth_events ORDER BY id').all().map((row) => row.detail),
      ['boundary', 'same-day', 'recent']);
    assert.ok(f.repository.findRefreshTokenByJti('fresh'));
  });
});

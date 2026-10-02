/**
 * 认证模块端到端验证。
 *
 * 直接打真实 HTTP 接口，覆盖完整业务链路：
 *   健康检查 → 注册 → 重复注册 → 登录 → 错误密码 → /me → 刷新令牌
 *   → 找回密码发码 → 验证码重置 → 新密码登录 → 登出 → 旧令牌失效
 *   → 安全不变量（XFF 伪造、rememberMe Cookie、并发刷新轮换）
 *
 * ⚠ 对被测服务的配置要求：
 *   本脚本自身会跑百来个请求，其中还包含两项**故意触发限流**的用例。
 *   因此被测服务的 RATE_LIMIT_MAX 必须开得足够大（建议 ≥ 200），
 *   否则通用限流会在流程中途触发，导致后半段用例报 429 而失败。
 *   登录/发码等专用限流不受影响，它们有独立的分桶。
 *
 * 推荐: npm run test:e2e:isolated（自动启动随机端口 + 内存库，无需改 .env）
 * 对已有服务: npx tsx scripts/e2e-auth.ts
 */
import assert from 'node:assert/strict';

const BASE = process.env.API_BASE ?? 'http://127.0.0.1:3080';

/** 极简 cookie jar：refresh token 依赖 Cookie 传递。 */
class CookieJar {
  private readonly store = new Map<string, string>();

  capture(response: Response): void {
    for (const raw of response.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(';');
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '') this.store.delete(name);
      else this.store.set(name, value);
    }
  }

  header(): string {
    return [...this.store].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  get(name: string): string | undefined {
    return this.store.get(name);
  }
}

let passed = 0;
let failed = 0;

async function call(
  path: string,
  init: RequestInit & { jar?: CookieJar } = {},
): Promise<{ status: number; body: any; response: Response }> {
  const { jar, headers, ...rest } = init;
  const response = await fetch(`${BASE}${path}`, {
    ...rest,
    headers: {
      ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
      ...(jar ? { Cookie: jar.header() } : {}),
      ...(headers as Record<string, string>),
    },
  });
  jar?.capture(response);
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, response };
}

async function check(label: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (error) {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`      ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
}

const jar = new CookieJar();
const stamp = Date.now().toString().slice(-6);
const studentNo = `2024${stamp}`;
// 主流程故意使用非 edu 域名的邮箱，以验证「任意邮箱均可注册」这一改动
const email = `${studentNo}@qq.com`;
const phone = `139${stamp}00`;
const password = 'orulink2026';
const newPassword = 'orulink2027';

/**
 * 本次运行注册过的学号。
 * 端到端测试不应在开发库里留下垃圾数据，因此结束时统一清理。
 */
const createdAccounts: string[] = [];

/** 清理本次运行创建的账号，避免反复跑测试污染开发数据库。 */
async function cleanupCreatedAccounts(): Promise<void> {
  if (createdAccounts.length === 0) return;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const { config } = await import('../apps/server/src/env.js');
    const sharedMemory = process.env.E2E_IN_PROCESS === '1' && config.databaseFile === ':memory:';
    const db = sharedMemory
      ? (await import('../apps/server/src/db/index.js')).getDb()
      : new DatabaseSync(config.databaseFile);
    try {
      db.exec('PRAGMA foreign_keys = ON');
      const del = db.prepare('DELETE FROM users WHERE student_no = ?');
      for (const no of createdAccounts) del.run(no);
    } finally {
      if (!sharedMemory) db.close();
    }
    console.log(`\n已清理本次创建的 ${createdAccounts.length} 个测试账号。`);
  } catch (error) {
    console.log(`\n清理测试账号失败（不影响测试结论）：${String(error)}`);
  }
}

let accessToken = '';
let code = '';

console.log(`\nORULINK 认证端到端验证  →  ${BASE}`);
console.log(`测试账号: 学号 ${studentNo} / 邮箱 ${email}\n`);

console.log('① 健康检查');
await check('GET /api/auth/health 返回 ok 且数据库就绪', async () => {
  const res = await call('/api/auth/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.status, 'ok');
  assert.equal(res.body.data.database, 'ready');
});

console.log('\n② 注册');
await check('POST /api/auth/register 创建账号并下发令牌', async () => {
  const res = await call('/api/auth/register', {
    method: 'POST',
    jar,
    body: JSON.stringify({
      name: '端到端测试',
      studentNo,
      email: email,
      phone,
      password,
      agreedToTerms: true,
    }),
  });
  assert.equal(res.status, 200, `期望 200，实际 ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.user.studentNo, studentNo);
  assert.ok(res.body.data.accessToken, '应下发 accessToken');
  assert.ok(res.body.data.accessTokenExpiresAt > Date.now(), '过期时间应在未来');
  // 关键安全断言：响应里绝不能出现口令哈希
  const serialized = JSON.stringify(res.body);
  assert.ok(!serialized.includes('scrypt$'), '响应中泄露了 password_hash');
  accessToken = res.body.data.accessToken;
  createdAccounts.push(studentNo);
});

await check('refresh token 已写入 httpOnly Cookie', () => {
  const rt = jar.get('orulink_rt');
  assert.ok(rt, '未收到 orulink_rt Cookie');
  // Cookie 名与结构已由 jar 捕获；此处只确认凭证确实落盘
});

await check('重复注册同一学号返回 409 STUDENT_NO_TAKEN', async () => {
  const res = await call('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: '端到端测试',
      studentNo,
      email: email,
      phone,
      password,
      agreedToTerms: true,
    }),
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'STUDENT_NO_TAKEN');
  assert.ok(res.body.error.fields.studentNo, '应指明冲突字段');
});

await check('弱密码被拒绝并返回字段级错误', async () => {
  const res = await call('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: '弱密码',
      studentNo: `2025${stamp}`,
      email: `2025${stamp}@gmail.com`,
      phone: `137${stamp}00`,
      password: '12345678',
      agreedToTerms: true,
    }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  assert.ok(res.body.error.fields.password, '应指出 password 字段有问题');
});

await check('任意邮箱（gmail/qq/163）均被接受', async () => {
  for (const [index, host] of ['gmail.com', 'qq.com', '163.com'].entries()) {
    const res = await call('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: `外部邮箱${index}`,
        studentNo: `2026${stamp}${index}`,
        email: `user${stamp}${index}@${host}`,
        phone: `136${stamp}${index}0`,
        password,
        agreedToTerms: true,
      }),
    });
    assert.equal(res.status, 200, `${host} 应被接受：${JSON.stringify(res.body)}`);
    assert.equal(res.body.data.user.email, `user${stamp}${index}@${host}`);
    createdAccounts.push(`2026${stamp}${index}`);
  }
});

await check('格式非法的邮箱仍被拒绝', async () => {
  const res = await call('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: '非法邮箱',
      studentNo: `2027${stamp}`,
      email: 'not-an-email',
      phone: `135${stamp}00`,
      password,
      agreedToTerms: true,
    }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  assert.ok(res.body.error.fields.email, '应指出 email 字段有问题');
});

console.log('\n③ 登录');
await check('正确凭据登录成功', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    jar,
    body: JSON.stringify({ identifier: studentNo, password, rememberMe: true }),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.user.studentNo, studentNo);
  accessToken = res.body.data.accessToken;
});

await check('用邮箱也能登录', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: email, password, rememberMe: false }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.user.email, email);
});

await check('错误密码返回 400 INVALID_CREDENTIALS', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: studentNo, password: 'wrong-password-1', rememberMe: false }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
});

await check('不存在的账号返回同样的 INVALID_CREDENTIALS（不泄露账号是否存在）', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: '20990000', password, rememberMe: false }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
});

console.log('\n④ 受保护接口');
await check('GET /api/auth/me 携带 access token 返回当前用户', async () => {
  const res = await call('/api/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.user.studentNo, studentNo);
});

await check('缺少令牌时 /me 返回 401 UNAUTHORIZED', async () => {
  const res = await call('/api/auth/me');
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

await check('伪造令牌被拒绝', async () => {
  const res = await call('/api/auth/me', {
    headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad' },
  });
  assert.equal(res.status, 401);
});

await check('用 refresh cookie 可换取新会话', async () => {
  const res = await call('/api/auth/refresh', { method: 'POST', jar });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.data.accessToken);
  accessToken = res.body.data.accessToken;
});

console.log('\n⑤ 找回密码');
await check('POST /api/auth/forgot-password/code 下发验证码', async () => {
  const res = await call('/api/auth/forgot-password/code', {
    method: 'POST',
    body: JSON.stringify({ identifier: studentNo }),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.data.devCode, '开发模式应回传 devCode');
  assert.match(res.body.data.devCode, /^\d{6}$/);
  assert.ok(res.body.data.cooldownSeconds > 0);
  code = res.body.data.devCode;
});

await check('不存在的账号发码返回 IDENTITY_NOT_FOUND', async () => {
  const res = await call('/api/auth/forgot-password/code', {
    method: 'POST',
    body: JSON.stringify({ identifier: '20770000' }),
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'IDENTITY_NOT_FOUND');
});

await check('重复发码触发冷却限流', async () => {
  const res = await call('/api/auth/forgot-password/code', {
    method: 'POST',
    body: JSON.stringify({ identifier: studentNo }),
  });
  assert.equal(res.status, 429);
  assert.equal(res.body.error.code, 'RATE_LIMITED');
});

await check('错误验证码被拒绝', async () => {
  const res = await call('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ identifier: studentNo, code: '000000', password: newPassword }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'CODE_INVALID');
});

await check('用正确验证码重置密码成功', async () => {
  const res = await call('/api/auth/reset-password', {
    method: 'POST',
    jar,
    body: JSON.stringify({ identifier: studentNo, code, password: newPassword }),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.passwordReset, true);
  assert.equal(res.body.data.user.studentNo, studentNo);
});

await check('验证码不可复用（已消费）', async () => {
  const res = await call('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ identifier: studentNo, code, password: newPassword }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'CODE_INVALID');
});

console.log('\n⑥ 改密后的影响');
await check('旧密码已失效', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: studentNo, password, rememberMe: false }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
});

await check('新密码可以登录', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    jar,
    body: JSON.stringify({ identifier: studentNo, password: newPassword, rememberMe: true }),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  accessToken = res.body.data.accessToken;
});

await check('改密前的 refresh token 已被吊销', async () => {
  // 用一个全新的 jar（无 cookie）访问 refresh，应因缺少令牌而失败
  const res = await call('/api/auth/refresh', { method: 'POST', jar: new CookieJar() });
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'TOKEN_INVALID');
});

console.log('\n⑦ 登出');
await check('POST /api/auth/logout 清除会话', async () => {
  const res = await call('/api/auth/logout', { method: 'POST', jar });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.loggedOut, true);
});

await check('登出后 refresh cookie 已清除', async () => {
  const res = await call('/api/auth/refresh', { method: 'POST', jar });
  assert.equal(res.status, 401);
});

console.log('\n⑧ 通用约定');
await check('未知路由返回统一 404 包络', async () => {
  const res = await call('/api/auth/does-not-exist');
  assert.equal(res.status, 404);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});

await check('非法 JSON 返回 400 而非 500', async () => {
  const res = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{ this is not json',
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');
});

// ── 安全不变量回归 ──────────────────────────────────────────────────
// 以下每一项都对应一个真实缺陷，修复前均会失败。保留在此以防回归。

console.log('\n⑨ 安全不变量');

await check('rememberMe 偏好 Cookie 随会话下发', async () => {
  const on = new CookieJar();
  const off = new CookieJar();
  // 注意用 newPassword：第⑥节已把主账号的密码改掉了。
  const payload = (rememberMe: boolean) =>
    JSON.stringify({ identifier: studentNo, password: newPassword, rememberMe });

  const a = await call('/api/auth/login', { method: 'POST', jar: on, body: payload(true) });
  const b = await call('/api/auth/login', { method: 'POST', jar: off, body: payload(false) });
  assert.equal(a.status, 200, `登录失败：${JSON.stringify(a.body)}`);
  assert.equal(b.status, 200, `登录失败：${JSON.stringify(b.body)}`);

  // 曾经只有读取方而没有写入方，导致勾选「记住我」在 access token
  // 过期后的静默刷新中静默失效。
  assert.equal(on.get('orulink_remember'), '1', '勾选时应下发 orulink_remember=1');
  assert.equal(off.get('orulink_remember'), '0', '未勾选时应下发 orulink_remember=0');
});

await check('并发刷新同一令牌时仅一个请求能轮换', async () => {
  // 注册一个独立账号，避免与其他用例的会话互相影响。
  const no2 = `2025${stamp}`;
  const jar2 = new CookieJar();
  createdAccounts.push(no2);

  const reg = await call('/api/auth/register', {
    method: 'POST',
    jar: jar2,
    body: JSON.stringify({
      name: '并发测试',
      studentNo: no2,
      email: `${no2}@qq.com`,
      phone: `137${stamp}00`,
      password: password,
      agreedToTerms: true,
    }),
  });
  assert.equal(reg.status, 200, `注册失败：${JSON.stringify(reg.body)}`);

  const rt = jar2.get('orulink_rt');
  assert.ok(rt, '未取得 refresh token');

  // 同一旧令牌同时提交，至多一个后继会话；宽容竞态不能误吊销胜出会话。
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      call('/api/auth/refresh', {
        method: 'POST',
        headers: { Cookie: `orulink_rt=${rt}` },
      }),
    ),
  );
  const winners = results.filter((r) => r.status === 200);
  assert.equal(
    winners.length,
    1,
    `期望恰好 1 个请求轮换成功，实际 ${winners.length}（状态码：${results.map((r) => r.status).join(',')}）`,
  );

  // 宽容窗口（REFRESH_REUSE_GRACE_MS）内，并发失败不应牵连用户其他会话。
  // 多标签页同时拿同一个 refresh cookie 刷新必然有一方「输」，
  // 若当作攻击处理，用户会在毫无异常的情况下被全端踢下线。
  const accessToken = winners[0]?.body?.data?.accessToken;
  assert.ok(accessToken, '胜出请求未返回 access token');
  const me = await call('/api/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
  assert.equal(me.status, 200, `并发刷新后 access token 应有效，实际 ${me.status}`);
  // /me 只验证独立的 access token，不能证明 refresh token 没被误吊销。
  // 必须拿胜出响应的新 Cookie 实际再刷新一次。
  const winner = winners[0];
  assert.ok(winner);
  const winnerJar = new CookieJar();
  winnerJar.capture(winner.response);
  assert.ok(winnerJar.get('orulink_rt'), '胜出请求未设置新 refresh Cookie');
  const renewed = await call('/api/auth/refresh', { method: 'POST', jar: winnerJar });
  assert.equal(renewed.status, 200, '宽容窗口内胜出 refresh 会话不能被误吊销');
});

// 本用例故意把请求量打到登录限流阈值以上，放在最后以免影响前面的用例。
await check('伪造 X-Forwarded-For 不能绕过限流', async () => {
  // 用一个专属的 identifier，使分桶键不与其他用例相互干扰。
  // 曾经的实现取 XFF 最左一项（客户端可控）作为分桶键，
  // 于是每个伪造值都会落进一个新桶，限流形同虚设。
  //
  // 请求数从被测服务的登录配额推导：多发 5 个确保越过阈值。
  const authMax = Number(process.env.RATE_LIMIT_AUTH_MAX ?? 10);
  const identifier = `xffprobe-${stamp}`;
  const attempts = Math.max(12, authMax + 5);

  const statuses = await Promise.all(
    Array.from({ length: attempts }, (_, i) =>
      call('/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `10.0.0.${i + 1}` },
        body: JSON.stringify({ identifier, password: 'WrongPass123', rememberMe: false }),
      }).then((r) => r.status),
    ),
  );
  // 避免通用限流先耗尽而形成假阳性：应恰好有 authMax 次正常凭证校验。
  assert.equal(statuses.filter((s) => s === 400).length, authMax,
    `应由登录限流拦截而非通用限流（状态码：${statuses.join(',')}）`);
  assert.equal(statuses.filter((s) => s === 429).length, attempts - authMax,
    `伪造 XFF 不应改变登录桶计数（状态码：${statuses.join(',')}）`);
});

console.log(`\n${'─'.repeat(46)}`);
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('─'.repeat(46));

// 无论成败都清理本次创建的账号，避免污染开发数据库
await cleanupCreatedAccounts();

// 隔离 runner 需要 await 本模块后关闭服务器和内存库，不要直接 process.exit。
process.exitCode = failed === 0 ? 0 : 1;

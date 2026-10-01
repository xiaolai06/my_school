import { randomUUID } from 'node:crypto';

import type { CodePurpose, UserStatus } from '@orulink/shared';

import { execute, queryOne, withTransaction } from '../../db/index.js';
import { config } from '../../env.js';
import { hashRefreshToken } from '../../lib/jwt.js';

/** 数据库行 → 领域对象。node:sqlite 返回 null-prototype 对象，需显式转换。 */

export interface UserRow {
  id: string;
  name: string;
  student_no: string;
  email: string;
  phone: string;
  password_hash: string;
  avatar_url: string | null;
  status: UserStatus;
  email_verified: number;
  password_changed_at: string;
  created_at: string;
  updated_at: string;
}

export interface VerificationCodeRow {
  id: string;
  user_id: string | null;
  target: string;
  purpose: CodePurpose;
  code_hash: string;
  expires_at: string;
  consumed_at: string | null;
  attempts: number;
  created_at: string;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  jti: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  replaced_by: string | null;
  user_agent: string | null;
  ip_address: string | null;
  created_at: string;
}

const newId = (): string => randomUUID();

const nowIso = (): string => new Date().toISOString();

// ── 用户 ────────────────────────────────────────────────────────────

export function findUserById(id: string): UserRow | undefined {
  return queryOne<UserRow>('SELECT * FROM users WHERE id = ?', id);
}

export function findUserByStudentNo(studentNo: string): UserRow | undefined {
  return queryOne<UserRow>('SELECT * FROM users WHERE student_no = ?', studentNo.toLowerCase());
}

/**
 * 按登录标识查找用户：先按邮箱，再按学号。
 * 两类标识在同一张表里，用一次查询合并判定，避免两次往返。
 */
export function findUserByIdentifier(identifier: string): UserRow | undefined {
  const value = identifier.trim().toLowerCase();
  return queryOne<UserRow>(
    'SELECT * FROM users WHERE email = ? OR student_no = ? LIMIT 1',
    value,
    value,
  );
}

/**
 * 检查注册唯一性冲突。
 * 一次性返回三类冲突，避免 service 层串行发三次查询。
 */
export function findRegistrationConflicts(input: {
  studentNo: string;
  email: string;
  phone: string;
}): { studentNo?: boolean; email?: boolean; phone?: boolean } {
  const result = queryOne<{
    dup_student: number;
    dup_email: number;
    dup_phone: number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE student_no = ?) AS dup_student,
       (SELECT COUNT(*) FROM users WHERE email = ?) AS dup_email,
       (SELECT COUNT(*) FROM users WHERE phone = ?) AS dup_phone`,
    input.studentNo.toLowerCase(),
    input.email.toLowerCase(),
    input.phone,
  );
  return {
    ...(result && result.dup_student > 0 ? { studentNo: true } : {}),
    ...(result && result.dup_email > 0 ? { email: true } : {}),
    ...(result && result.dup_phone > 0 ? { phone: true } : {}),
  };
}

/** users 表上受唯一索引保护的列名。 */
export type UniqueColumn = 'student_no' | 'email' | 'phone';

/**
 * 唯一约束冲突。
 *
 * 预先的 `findRegistrationConflicts` 只是为了给出友好提示，并发注册时仍会
 * 被唯一索引拦下。此时 SQLite 抛出的原始错误会一路冒到全局错误处理器变成
 * 500 —— 语义上应该是 409 / xxx_TAKEN。
 *
 * repository 层不抛 ApiError（那是上层的关注点），只把「哪一列冲突」这个事实
 * 结构化地抛出来，由 service 翻译成对应的错误码。
 */
export class UniqueConstraintError extends Error {
  override readonly name = 'UniqueConstraintError';

  constructor(readonly column: UniqueColumn) {
    super(`唯一约束冲突：${column}`);
  }
}

/** node:sqlite 的报错形如 `UNIQUE constraint failed: users.student_no`。 */
const UNIQUE_PATTERN = /UNIQUE constraint failed: users\.(\w+)/;

function asUniqueConstraintError(error: unknown): UniqueConstraintError | null {
  const message = error instanceof Error ? error.message : String(error);
  const match = UNIQUE_PATTERN.exec(message);
  const column = match?.[1];
  if (!column || (column !== 'student_no' && column !== 'email' && column !== 'phone')) {
    return null;
  }
  return new UniqueConstraintError(column);
}

export function insertUser(input: {
  name: string;
  studentNo: string;
  email: string;
  phone: string;
  passwordHash: string;
}): UserRow {
  const id = newId();
  const timestamp = nowIso();
  try {
    execute(
      `INSERT INTO users
         (id, name, student_no, email, phone, password_hash,
          status, email_verified, password_changed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?)`,
      id,
      input.name,
      input.studentNo.toLowerCase(),
      input.email.toLowerCase(),
      input.phone,
      input.passwordHash,
      timestamp,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const conflict = asUniqueConstraintError(error);
    if (conflict) throw conflict;
    throw error;
  }
  const created = findUserById(id);
  if (!created) throw new Error('用户创建后无法读回');
  return created;
}

// 改密不再单独提供 updatePassword：它的唯一用途是“改密 + 吊销全部会话”，
// 这个组合必须与验证码消费同处一个事务，已统一到下方的 applyPasswordReset。

// ── 验证码 ──────────────────────────────────────────────────────────

export function insertVerificationCode(input: {
  userId: string | null;
  target: string;
  purpose: CodePurpose;
  codeHash: string;
  expiresAt: Date;
}): void {
  withTransaction(() => {
    const timestamp = nowIso();
    // 同一 target + purpose 的旧验证码立即作废，保证「最新一条有效」
    execute(
      `UPDATE verification_codes
         SET consumed_at = ?
       WHERE target = ? AND purpose = ? AND consumed_at IS NULL`,
      timestamp,
      input.target.toLowerCase(),
      input.purpose,
    );
    execute(
      `INSERT INTO verification_codes
         (id, user_id, target, purpose, code_hash, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      newId(),
      input.userId,
      input.target.toLowerCase(),
      input.purpose,
      input.codeHash,
      input.expiresAt.toISOString(),
      timestamp,
    );
  });
}

/** 取该 target + purpose 下最新一条尚未消费的验证码。 */
export function findLatestActiveCode(
  target: string,
  purpose: CodePurpose,
): VerificationCodeRow | undefined {
  return queryOne<VerificationCodeRow>(
    `SELECT * FROM verification_codes
      WHERE target = ? AND purpose = ? AND consumed_at IS NULL
      ORDER BY created_at DESC
      LIMIT 1`,
    target.toLowerCase(),
    purpose,
  );
}

/** 最近一次发码时间，用于冷却判断。 */
export function findLastCodeSentAt(target: string, purpose: CodePurpose): string | undefined {
  return queryOne<{ created_at: string }>(
    `SELECT created_at FROM verification_codes
      WHERE target = ? AND purpose = ?
      ORDER BY created_at DESC LIMIT 1`,
    target.toLowerCase(),
    purpose,
  )?.created_at;
}

export function consumeVerificationCode(id: string): void {
  execute('UPDATE verification_codes SET consumed_at = ? WHERE id = ?', nowIso(), id);
}

/**
 * 递增尝试次数并返回递增后的值。
 *
 * 用 `UPDATE ... RETURNING` 单语句完成：先 UPDATE 再 SELECT 的写法在并发下会互相
 * 读到对方的旧值，使 attempts 被低估，进而绕过 codeMaxAttempts 的爆破限制。
 * RETURNING 由同一条语句返回写入后的新值，不存在这个窗口。
 */
export function incrementCodeAttempts(id: string): number {
  return (
    queryOne<{ attempts: number }>(
      'UPDATE verification_codes SET attempts = attempts + 1 WHERE id = ? RETURNING attempts',
      id,
    )?.attempts ?? 0
  );
}

// ── Refresh token ───────────────────────────────────────────────────

export function insertRefreshToken(input: {
  userId: string;
  jti: string;
  token: string;
  expiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
}): void {
  execute(
    `INSERT INTO refresh_tokens
       (id, user_id, jti, token_hash, expires_at, user_agent, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    newId(),
    input.userId,
    input.jti,
    hashRefreshToken(input.token),
    input.expiresAt.toISOString(),
    input.userAgent,
    input.ipAddress,
    nowIso(),
  );
}

export function findRefreshTokenByJti(jti: string): RefreshTokenRow | undefined {
  return queryOne<RefreshTokenRow>('SELECT * FROM refresh_tokens WHERE jti = ?', jti);
}

/** 轮换结果。 */
export type RotateOutcome = 'rotated' | 'missing' | 'raced' | 'replayed';

/**
 * 原子地轮换 refresh token，并在同一事务内落库新令牌。
 *
 * 关键在于 UPDATE 的 `AND revoked_at IS NULL` 条件与对 changes 的判断：
 *   - changes === 1 → 本次调用赢得了竞态，旧令牌确实有效
 *   - changes === 0 → 旧令牌已被撤销/替换，即**重放**
 *
 * 之前是「先 SELECT 判断 revoked_at → 再 UPDATE」，两个并发请求可以同时通过
 * SELECT 的检查并各自签发一对新令牌，老令牌被用两次却毫无察觉 —— 这正是
 * 轮换机制要防的攻击。现在后到者会命中 `replayed` 分支。
 *
 * 检测到重放时，标准做法是视为凭证已泄露，吊销该用户**全部** refresh token，
 * 强迫所有设备重新登录。注意用 `replaced_by` 区分「重放」与「正常登出/改密吊销」——
 * 后者的 replaced_by 为 NULL，不应触发全量吊销。
 */
export function rotateRefreshToken(input: {
  userId: string;
  oldJti: string;
  newJti: string;
  newToken: string;
  expiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
}): RotateOutcome {
  return withTransaction(() => {
    const timestamp = nowIso();

    const claimed = execute(
      `UPDATE refresh_tokens
          SET revoked_at = ?, replaced_by = ?
        WHERE jti = ? AND user_id = ? AND revoked_at IS NULL`,
      timestamp,
      input.newJti,
      input.oldJti,
      input.userId,
    );

    if (claimed === 0) {
      // 没抢到。区分四种情况：
      //   不存在                → missing
      //   已撤销但无后继令牌      → 登出 / 改密所致，属正常失效，**不能**当重放
      //   刚轮换过（宽容窗口内）  → 多标签页并发刷新，raced：不吊销任何会话
      //   窗口外仍被使用          → 真的凭证泄露，replayed
      const existing = queryOne<{ user_id: string; replaced_by: string | null; revoked_at: string | null }>(
        'SELECT user_id, replaced_by, revoked_at FROM refresh_tokens WHERE jti = ?',
        input.oldJti,
      );
      if (!existing || existing.replaced_by === null) return 'missing';

      const revokedAt = existing.revoked_at ? new Date(existing.revoked_at).getTime() : 0;
      if (Date.now() - revokedAt < config.refreshReuseGraceMs) {
        // 同一浏览器多个标签页同时拿同一个 refresh cookie 刷新，必然有一方“输”。
        // 这不是攻击：只拒绝本请求，不牵连用户其他设备。
        return 'raced';
      }

      // 凭证泄露：吊销该用户全部存量会话，强迫所有设备重新登录
      revokeAllRefreshTokens(existing.user_id);
      return 'replayed';
    }

    // 新旧令牌在同一事务内落库：避免“旧令牌已撤销但新令牌没写入”导致用户被踢下线
    execute(
      `INSERT INTO refresh_tokens
         (id, user_id, jti, token_hash, expires_at, user_agent, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      input.userId,
      input.newJti,
      hashRefreshToken(input.newToken),
      input.expiresAt.toISOString(),
      input.userAgent,
      input.ipAddress,
      timestamp,
    );

    return 'rotated';
  });
}

export function revokeRefreshToken(jti: string): void {
  execute(
    'UPDATE refresh_tokens SET revoked_at = ? WHERE jti = ? AND revoked_at IS NULL',
    nowIso(),
    jti,
  );
}

/** 吊销某用户全部存量 refresh token（改密、检测到重放时使用）。 */
export function revokeAllRefreshTokens(userId: string): number {
  return execute(
    'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    nowIso(),
    userId,
  );
}

/**
 * 应用重置密码：消费验证码 + 改密 + 吊销全部存量会话，全在一个事务内。
 *
 * 返回 false 表示验证码已被并发请求先行消费，本次应失败。
 * 三步任一步失败则全部回滚，不会出现「码已消费但密码没改」的中间态。
 */
export function applyPasswordReset(input: {
  userId: string;
  passwordHash: string;
  codeId: string;
}): boolean {
  return withTransaction(() => {
    const timestamp = nowIso();

    const consumed = execute(
      'UPDATE verification_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
      timestamp,
      input.codeId,
    );
    if (consumed === 0) return false;

    execute(
      'UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?',
      input.passwordHash,
      timestamp,
      timestamp,
      input.userId,
    );
    // 改密后强制所有设备重新登录
    execute(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      timestamp,
      input.userId,
    );

    return true;
  });
}

// ── 审计日志 ────────────────────────────────────────────────────────

export type AuthEventName =
  | 'register'
  | 'login'
  | 'refresh'
  | 'logout'
  | 'send_reset_code'
  | 'reset_password';

export function recordAuthEvent(input: {
  userId: string | null;
  event: AuthEventName;
  identifier: string | null;
  outcome: 'success' | 'failure';
  ipAddress: string | null;
  userAgent: string | null;
  detail?: string;
}): void {
  execute(
    `INSERT INTO auth_events
       (user_id, event, identifier, outcome, ip_address, user_agent, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.userId,
    input.event,
    input.identifier ? input.identifier.toLowerCase() : null,
    input.outcome,
    input.ipAddress,
    input.userAgent,
    input.detail ?? null,
    nowIso(),
  );
}

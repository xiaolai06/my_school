import { randomUUID } from 'node:crypto';

import type { CodePurpose, UserStatus } from '@orulink/shared';

import { execute, queryOne, withTransaction } from '../../db/index.js';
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

export function insertUser(input: {
  name: string;
  studentNo: string;
  email: string;
  phone: string;
  passwordHash: string;
}): UserRow {
  const id = newId();
  const timestamp = nowIso();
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
  const created = findUserById(id);
  if (!created) throw new Error('用户创建后无法读回');
  return created;
}

export function updatePassword(
  userId: string,
  passwordHash: string,
  revokeAllRefreshTokens: boolean,
): void {
  withTransaction(() => {
    const timestamp = nowIso();
    execute('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?', passwordHash, timestamp, timestamp, userId);
    if (revokeAllRefreshTokens) {
      // 改密后吊销该用户全部存量 refresh token，强制重新登录
      execute(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        timestamp,
        userId,
      );
    }
  });
}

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

export function incrementCodeAttempts(id: string): number {
  execute('UPDATE verification_codes SET attempts = attempts + 1 WHERE id = ?', id);
  return queryOne<{ attempts: number }>('SELECT attempts FROM verification_codes WHERE id = ?', id)
    ?.attempts ?? 0;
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

/** 轮换：把旧令牌标记为已撤销，并记录后继令牌 jti。 */
export function rotateRefreshToken(oldJti: string, newJti: string): void {
  withTransaction(() => {
    const timestamp = nowIso();
    execute(
      'UPDATE refresh_tokens SET revoked_at = ?, replaced_by = ? WHERE jti = ?',
      timestamp,
      newJti,
      oldJti,
    );
  });
}

export function revokeRefreshToken(jti: string): void {
  execute(
    'UPDATE refresh_tokens SET revoked_at = ? WHERE jti = ? AND revoked_at IS NULL',
    nowIso(),
    jti,
  );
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

import { randomUUID } from 'node:crypto';

import type { CodePurpose, UserStatus } from '@orulink/shared';

import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { config } from '../../env.js';
import { hashRefreshToken } from '../../lib/jwt.js';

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

export type UniqueColumn = 'student_no' | 'email' | 'phone';
export type RotateOutcome = 'rotated' | 'missing' | 'raced' | 'replayed';
export type AuthEventName =
  | 'register'
  | 'login'
  | 'refresh'
  | 'logout'
  | 'send_reset_code'
  | 'reset_password';

/** repository 只描述冲突事实，由 service 翻译为 API 错误。 */
export class UniqueConstraintError extends Error {
  override readonly name = 'UniqueConstraintError';

  constructor(readonly column: UniqueColumn) {
    super(`唯一约束冲突：${column}`);
  }
}

function asUniqueConstraintError(error: unknown): UniqueConstraintError | null {
  const message = error instanceof Error ? error.message : String(error);
  const column = /UNIQUE constraint failed: users\.(\w+)/.exec(message)?.[1];
  if (column !== 'student_no' && column !== 'email' && column !== 'phone') return null;
  return new UniqueConstraintError(column);
}

/** 一个实例只绑定一个数据访问对象；测试不修改全局连接或全局时钟。 */
export function createAuthRepository(
  database: DatabaseAccess,
  options: { now?: () => number; refreshReuseGraceMs?: number; codeMaxAttempts?: number } = {},
) {
  const { execute, queryOne, withTransaction } = database;
  const now = options.now ?? Date.now;
  const nowIso = () => new Date(now()).toISOString();
  const graceMs = options.refreshReuseGraceMs ?? config.refreshReuseGraceMs;
  const maxAttempts = options.codeMaxAttempts ?? config.security.codeMaxAttempts;

  function findUserById(id: string): UserRow | undefined {
    return queryOne<UserRow>('SELECT * FROM users WHERE id = ?', id);
  }

  function findUserByStudentNo(studentNo: string): UserRow | undefined {
    return queryOne<UserRow>('SELECT * FROM users WHERE student_no = ?', studentNo.toLowerCase());
  }

  function findUserByIdentifier(identifier: string): UserRow | undefined {
    const value = identifier.trim().toLowerCase();
    return queryOne<UserRow>(
      'SELECT * FROM users WHERE email = ? OR student_no = ? LIMIT 1', value, value,
    );
  }

  function findRegistrationConflicts(input: {
    studentNo: string;
    email: string;
    phone: string;
  }): { studentNo?: boolean; email?: boolean; phone?: boolean } {
    const result = queryOne<{ dup_student: number; dup_email: number; dup_phone: number }>(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE student_no = ?) AS dup_student,
         (SELECT COUNT(*) FROM users WHERE email = ?) AS dup_email,
         (SELECT COUNT(*) FROM users WHERE phone = ?) AS dup_phone`,
      input.studentNo.toLowerCase(), input.email.toLowerCase(), input.phone,
    );
    return {
      ...(result && result.dup_student > 0 ? { studentNo: true } : {}),
      ...(result && result.dup_email > 0 ? { email: true } : {}),
      ...(result && result.dup_phone > 0 ? { phone: true } : {}),
    };
  }

  function insertUser(input: {
    name: string;
    studentNo: string;
    email: string;
    phone: string;
    passwordHash: string;
  }): UserRow {
    const id = randomUUID();
    const timestamp = nowIso();
    try {
      execute(
        `INSERT INTO users
           (id, name, student_no, email, phone, password_hash,
            status, email_verified, password_changed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?)`,
        id, input.name, input.studentNo.toLowerCase(), input.email.toLowerCase(), input.phone,
        input.passwordHash, timestamp, timestamp, timestamp,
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

  function insertVerificationCode(input: {
    userId: string | null;
    target: string;
    purpose: CodePurpose;
    codeHash: string;
    expiresAt: Date;
  }): void {
    withTransaction(() => {
      const timestamp = nowIso();
      execute(
        `UPDATE verification_codes SET consumed_at = ?
          WHERE target = ? AND purpose = ? AND consumed_at IS NULL`,
        timestamp, input.target.toLowerCase(), input.purpose,
      );
      execute(
        `INSERT INTO verification_codes
           (id, user_id, target, purpose, code_hash, expires_at, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
        randomUUID(), input.userId, input.target.toLowerCase(), input.purpose,
        input.codeHash, input.expiresAt.toISOString(), timestamp,
      );
    });
  }

  function findLatestActiveCode(target: string, purpose: CodePurpose): VerificationCodeRow | undefined {
    return queryOne<VerificationCodeRow>(
      `SELECT * FROM verification_codes
        WHERE target = ? AND purpose = ? AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      target.toLowerCase(), purpose,
    );
  }

  function findLastCodeSentAt(target: string, purpose: CodePurpose): string | undefined {
    return queryOne<{ created_at: string }>(
      `SELECT created_at FROM verification_codes
        WHERE target = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`,
      target.toLowerCase(), purpose,
    )?.created_at;
  }

  function consumeVerificationCode(id: string): void {
    execute('UPDATE verification_codes SET consumed_at = ? WHERE id = ?', nowIso(), id);
  }

  /** 单语句递增并返回本次写入值，不依赖另一次 SELECT。 */
  function incrementCodeAttempts(id: string): number {
    return queryOne<{ attempts: number }>(
      'UPDATE verification_codes SET attempts = attempts + 1 WHERE id = ? RETURNING attempts', id,
    )?.attempts ?? 0;
  }

  function insertRefreshToken(input: {
    userId: string;
    sessionId?: string;
    jti: string;
    token: string;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
  }): void {
    withTransaction(() => {
    if (input.sessionId) {
      execute('INSERT OR IGNORE INTO auth_sessions(id, user_id, expires_at) VALUES (?, ?, ?)',
        input.sessionId, input.userId, input.expiresAt.toISOString());
      execute('UPDATE auth_sessions SET expires_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
        input.expiresAt.toISOString(), input.sessionId, input.userId);
    }
    execute(
      `INSERT INTO refresh_tokens
         (id, user_id, jti, token_hash, expires_at, user_agent, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), input.userId, input.jti, hashRefreshToken(input.token),
      input.expiresAt.toISOString(), input.userAgent, input.ipAddress, nowIso(),
    );
    });
  }

  function findRefreshTokenByJti(jti: string): RefreshTokenRow | undefined {
    return queryOne<RefreshTokenRow>('SELECT * FROM refresh_tokens WHERE jti = ?', jti);
  }

  function revokeRefreshToken(jti: string): void {
    execute('UPDATE refresh_tokens SET revoked_at = ? WHERE jti = ? AND revoked_at IS NULL', nowIso(), jti);
  }

  function revokeAuthSession(sessionId: string): void {
    execute('UPDATE auth_sessions SET revoked_at = ?, version = version + 1 WHERE id = ? AND revoked_at IS NULL', nowIso(), sessionId);
  }

  function revokeAllRefreshTokens(userId: string): number {
    return withTransaction(() => {
      execute('UPDATE auth_sessions SET revoked_at = ?, version = version + 1 WHERE user_id = ? AND revoked_at IS NULL', nowIso(), userId);
      return execute('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', nowIso(), userId);
    });
  }

  /** 条件更新与新令牌插入在同一事务内，插入失败必须保留旧令牌。 */
  function rotateRefreshToken(input: {
    userId: string;
    oldJti: string;
    sessionId?: string;
    newJti: string;
    newToken: string;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
  }): RotateOutcome {
    return withTransaction(() => {
      const timestamp = nowIso();
      const claimed = execute(
        `UPDATE refresh_tokens SET revoked_at = ?, replaced_by = ?
          WHERE jti = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
        timestamp, input.newJti, input.oldJti, input.userId, timestamp,
      );
      if (claimed === 0) {
        const existing = findRefreshTokenByJti(input.oldJti);
        // 不能用其他用户的 jti 吊销其会话；登出 / 改密吊销也不等于重放。
        if (!existing || existing.user_id !== input.userId || existing.replaced_by === null ||
            existing.expires_at <= timestamp) return 'missing';
        const revokedAt = existing.revoked_at ? new Date(existing.revoked_at).getTime() : 0;
        if (now() - revokedAt < graceMs) return 'raced';
        revokeAllRefreshTokens(existing.user_id);
        return 'replayed';
      }
      insertRefreshToken({
        userId: input.userId, sessionId: input.sessionId, jti: input.newJti, token: input.newToken,
        expiresAt: input.expiresAt, userAgent: input.userAgent, ipAddress: input.ipAddress,
      });
      return 'rotated';
    });
  }

  /** 校验消费条件、改密、吊销会话必须在同一事务内。 */
  function applyPasswordReset(input: { userId: string; passwordHash: string; codeId: string }): boolean {
    return withTransaction(() => {
      const timestamp = nowIso();
      // service 校验后会 await 哈希；提交时必须重新检查归属、用途、过期时间与尝试次数。
      const consumed = execute(
        `UPDATE verification_codes SET consumed_at = ?
          WHERE id = ? AND user_id = ? AND purpose = 'reset_password'
            AND consumed_at IS NULL AND expires_at > ? AND attempts < ?`,
        timestamp, input.codeId, input.userId, timestamp, maxAttempts,
      );
      if (consumed === 0) return false;
      const updated = execute(
        `UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'active'`,
        input.passwordHash, timestamp, timestamp, input.userId,
      );
      if (updated !== 1) throw new Error('改密时账号已不可用');
      revokeAllRefreshTokens(input.userId);
      return true;
    });
  }

  function recordAuthEvent(input: {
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
      input.userId, input.event, input.identifier?.toLowerCase() ?? null, input.outcome,
      input.ipAddress, input.userAgent, input.detail ?? null, nowIso(),
    );
  }

  return {
    findUserById, findUserByStudentNo, findUserByIdentifier, findRegistrationConflicts, insertUser,
    insertVerificationCode, findLatestActiveCode, findLastCodeSentAt, consumeVerificationCode,
    incrementCodeAttempts, insertRefreshToken, findRefreshTokenByJti, rotateRefreshToken,
    revokeRefreshToken, revokeAuthSession, revokeAllRefreshTokens, applyPasswordReset, recordAuthEvent,
  };
}

export type AuthRepository = ReturnType<typeof createAuthRepository>;

/** 保持默认导出兼容；创建实例并不会打开数据库。 */
export const defaultAuthRepository = createAuthRepository(defaultDatabase);
export const {
  findUserById, findUserByStudentNo, findUserByIdentifier, findRegistrationConflicts, insertUser,
  insertVerificationCode, findLatestActiveCode, findLastCodeSentAt, consumeVerificationCode,
  incrementCodeAttempts, insertRefreshToken, findRefreshTokenByJti, rotateRefreshToken,
  revokeRefreshToken, revokeAllRefreshTokens, applyPasswordReset, recordAuthEvent,
} = defaultAuthRepository;

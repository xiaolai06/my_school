import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import type {
  ApiErrorCode, PublicUser, LoginInput, RegisterInput, ResetPasswordInput, SendResetCodeInput,
} from '@orulink/shared';

import { config } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { ApiError } from '../../lib/http.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import {
  hashRefreshToken, issueTokens, verifyRefreshToken, type IssuedTokens,
} from '../../lib/jwt.js';
import {
  defaultAuthRepository, UniqueConstraintError,
  type AuthRepository, type AuthEventName, type UniqueColumn, type UserRow,
} from './auth.repository.js';

export interface RequestContext {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface RegisterResult { user: PublicUser; tokens: IssuedTokens }
export type LoginResult = RegisterResult;
export type RefreshResult = RegisterResult;
export type ResetResult = RegisterResult;
export interface SendCodeResult {
  /** 仅开发联调时返回。 */
  devCode?: string;
  cooldownSeconds: number;
}

export interface AuthServiceSettings {
  exposeVerificationCode: boolean;
  codeLength: number;
  codeTtlMs: number;
  codeMaxAttempts: number;
  codeResendCooldownMs: number;
}

export interface AuthServiceDependencies {
  repository: AuthRepository;
  hashPassword: typeof hashPassword;
  verifyPassword: typeof verifyPassword;
  issueTokens: typeof issueTokens;
  verifyRefreshToken: typeof verifyRefreshToken;
  now: () => number;
  generateCode: (length: number) => string;
  logger: Pick<typeof logger, 'warn' | 'debug'>;
}

/** 公共用户映射只包含允许暴露的字段。 */
export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id, name: row.name, studentNo: row.student_no, email: row.email,
    phone: row.phone, avatarUrl: row.avatar_url, status: row.status,
    emailVerified: row.email_verified === 1, createdAt: row.created_at,
  };
}

function assertActive(row: UserRow): void {
  if (row.status === 'disabled') throw new ApiError('ACCOUNT_DISABLED');
  if (row.status === 'pending') throw new ApiError('ACCOUNT_NOT_READY');
}

const COLUMN_TO_FIELD: Record<UniqueColumn, 'studentNo' | 'email' | 'phone'> = {
  student_no: 'studentNo', email: 'email', phone: 'phone',
};

function conflictError(flags: { studentNo?: boolean; email?: boolean; phone?: boolean }): ApiError {
  const fields: Record<string, string> = {};
  if (flags.studentNo) fields.studentNo = '该学号已注册，请直接登录';
  if (flags.email) fields.email = '该邮箱已被使用';
  if (flags.phone) fields.phone = '该手机号已被使用';
  let code: ApiErrorCode = 'PHONE_TAKEN';
  if (flags.studentNo) code = 'STUDENT_NO_TAKEN';
  else if (flags.email) code = 'EMAIL_TAKEN';
  return new ApiError(code, { fields });
}

/** 用户不存在时也执行一次 scrypt，避免因省略哈希暴露账号是否存在。 */
const DUMMY_HASH =
  'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$uJ8fQ2xk3vN5pR7yT1wZ4aB6cD8eF0gH2iJ4kL6mN8oP0qR2sT4uV6wX8yZ0';

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function generateNumericCode(length: number): string {
  return Array.from({ length }, () => String(randomInt(0, 10))).join('');
}

function hashCode(code: string): string {
  return createHash('sha256').update(`orulink:${code}`).digest('base64url');
}

/** 显式注入仓库、密码/JWT、时钟与随机源；默认实例仍使用生产实现。 */
export function createAuthService(
  overrides: Partial<AuthServiceDependencies> & { settings?: Partial<AuthServiceSettings> } = {},
) {
  const dependencies: AuthServiceDependencies = {
    repository: defaultAuthRepository, hashPassword, verifyPassword, issueTokens, verifyRefreshToken,
    now: Date.now, generateCode: generateNumericCode, logger,
    ...overrides,
  };
  const settings: AuthServiceSettings = {
    exposeVerificationCode: config.exposeVerificationCode,
    codeLength: config.security.codeLength,
    codeTtlMs: config.security.codeTtlMs,
    codeMaxAttempts: config.security.codeMaxAttempts,
    codeResendCooldownMs: config.security.codeResendCooldownMs,
    ...overrides.settings,
  };
  const { repository: repo, now } = dependencies;

  function recordFailure(
    ctx: RequestContext, event: AuthEventName, identifier: string,
    detail: string, userId: string | null = null,
  ): void {
    repo.recordAuthEvent({
      userId, event, identifier, outcome: 'failure',
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, detail,
    });
  }

  function persistRefreshToken(tokens: IssuedTokens, userId: string, ctx: RequestContext): void {
    repo.insertRefreshToken({
      userId, sessionId: tokens.sessionId, jti: tokens.refreshJti, token: tokens.refreshToken,
      expiresAt: new Date(tokens.refreshExpiresAt), userAgent: ctx.userAgent, ipAddress: ctx.ipAddress,
    });
  }

  function recordSuccess(
    ctx: RequestContext, event: AuthEventName, user: UserRow, identifier = user.student_no,
  ): void {
    repo.recordAuthEvent({
      userId: user.id, event, identifier, outcome: 'success',
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    });
  }

  async function register(input: RegisterInput, ctx: RequestContext): Promise<RegisterResult> {
    const conflicts = repo.findRegistrationConflicts(input);
    if (conflicts.studentNo || conflicts.email || conflicts.phone) {
      recordFailure(ctx, 'register', input.studentNo, JSON.stringify(Object.keys(conflicts)));
      throw conflictError(conflicts);
    }
    const passwordHash = await dependencies.hashPassword(input.password);
    let user: UserRow;
    try {
      user = repo.insertUser({
        name: input.name, studentNo: input.studentNo, email: input.email,
        phone: input.phone, passwordHash,
      });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        recordFailure(ctx, 'register', input.studentNo, `unique:${error.column}`);
        throw conflictError({ [COLUMN_TO_FIELD[error.column]]: true });
      }
      throw error;
    }
    const tokens = dependencies.issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
    persistRefreshToken(tokens, user.id, ctx);
    recordSuccess(ctx, 'register', user);
    return { user: toPublicUser(user), tokens };
  }

  async function login(input: LoginInput, ctx: RequestContext): Promise<LoginResult> {
    const user = repo.findUserByIdentifier(input.identifier);
    if (!user) {
      await dependencies.verifyPassword(input.password, DUMMY_HASH);
      recordFailure(ctx, 'login', input.identifier, '用户不存在');
      throw new ApiError('INVALID_CREDENTIALS');
    }
    if (!await dependencies.verifyPassword(input.password, user.password_hash)) {
      recordFailure(ctx, 'login', input.identifier, '密码错误', user.id);
      throw new ApiError('INVALID_CREDENTIALS');
    }
    assertActive(user);
    const tokens = dependencies.issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
    persistRefreshToken(tokens, user.id, ctx);
    recordSuccess(ctx, 'login', user, input.identifier);
    return { user: toPublicUser(user), tokens };
  }

  function refresh(refreshToken: string, ctx: RequestContext): RefreshResult {
    const payload = dependencies.verifyRefreshToken(refreshToken);
    const stored = repo.findRefreshTokenByJti(payload.jti);
    if (!stored || stored.user_id !== payload.sub) {
      throw new ApiError('TOKEN_INVALID', { message: '登录凭证已失效，请重新登录' });
    }
    if (new Date(stored.expires_at).getTime() <= now()) throw new ApiError('TOKEN_EXPIRED');
    if (!constantTimeEquals(stored.token_hash, hashRefreshToken(refreshToken))) {
      throw new ApiError('TOKEN_INVALID');
    }
    const user = repo.findUserById(payload.sub);
    if (!user) throw new ApiError('TOKEN_INVALID');
    assertActive(user);
    const tokens = dependencies.issueTokens({ id: user.id, studentNo: user.student_no, email: user.email }, payload.sessionId);
    const outcome = repo.rotateRefreshToken({
      userId: user.id, sessionId: tokens.sessionId, oldJti: payload.jti, newJti: tokens.refreshJti, newToken: tokens.refreshToken,
      expiresAt: new Date(tokens.refreshExpiresAt), userAgent: ctx.userAgent, ipAddress: ctx.ipAddress,
    });
    if (outcome === 'missing') {
      throw new ApiError('TOKEN_INVALID', { message: '登录凭证已失效，请重新登录' });
    }
    if (outcome === 'raced') {
      dependencies.logger.debug('refresh 并发竞态（宽容窗口内），已拒绝本次请求', {
        userId: user.id, ip: ctx.ipAddress,
      });
      throw new ApiError('TOKEN_INVALID', { message: '登录凭证已刷新，请重试' });
    }
    if (outcome === 'replayed') {
      dependencies.logger.warn('检测到 refresh token 重放，已吊销该用户全部会话', {
        userId: user.id, ip: ctx.ipAddress,
      });
      recordFailure(ctx, 'refresh', user.student_no, 'refresh token 重放，已吊销全部会话', user.id);
      throw new ApiError('TOKEN_INVALID', { message: '检测到登录凭证异常，请重新登录' });
    }
    recordSuccess(ctx, 'refresh', user);
    return { user: toPublicUser(user), tokens };
  }

  function logout(refreshToken: string | undefined, ctx: RequestContext): void {
    if (!refreshToken) return;
    let payload;
    try {
      payload = dependencies.verifyRefreshToken(refreshToken);
    } catch (error) {
      // 只有无效/过期凭证才属于幂等登出；数据库异常不能被伪装成成功。
      if (error instanceof ApiError && (error.code === 'TOKEN_INVALID' || error.code === 'TOKEN_EXPIRED')) return;
      throw error;
    }
    repo.revokeRefreshToken(payload.jti);
    if (payload.sessionId) repo.revokeAuthSession(payload.sessionId);
    repo.recordAuthEvent({
      userId: payload.sub, event: 'logout', identifier: null, outcome: 'success',
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent,
    });
  }

  function sendResetCode(input: SendResetCodeInput, ctx: RequestContext): SendCodeResult {
    const user = repo.findUserByIdentifier(input.identifier);
    if (!user) {
      recordFailure(ctx, 'send_reset_code', input.identifier, '用户不存在');
      throw new ApiError('IDENTITY_NOT_FOUND');
    }
    assertActive(user);
    // 入参可能是邮箱，但码始终按学号存储；冷却检查也必须使用同一归一化 target。
    const target = user.student_no;
    const lastSentAt = repo.findLastCodeSentAt(target, 'reset_password');
    if (lastSentAt) {
      const elapsed = now() - new Date(lastSentAt).getTime();
      if (elapsed < settings.codeResendCooldownMs) {
        const wait = Math.ceil((settings.codeResendCooldownMs - elapsed) / 1000);
        throw new ApiError('RATE_LIMITED', { message: `请 ${wait} 秒后再获取验证码` });
      }
    }
    const code = dependencies.generateCode(settings.codeLength);
    repo.insertVerificationCode({
      userId: user.id, target, purpose: 'reset_password', codeHash: hashCode(code),
      expiresAt: new Date(now() + settings.codeTtlMs),
    });
    recordSuccess(ctx, 'send_reset_code', user, input.identifier);
    if (settings.exposeVerificationCode) {
      dependencies.logger.warn('【开发模式】重置密码验证码', { target, code });
    }
    // TODO(生产化): 接入真实邮件 / 短信网关。
    return {
      ...(settings.exposeVerificationCode ? { devCode: code } : {}),
      cooldownSeconds: Math.ceil(settings.codeResendCooldownMs / 1000),
    };
  }

  async function resetPassword(input: ResetPasswordInput, ctx: RequestContext): Promise<ResetResult> {
    const user = repo.findUserByIdentifier(input.identifier);
    if (!user) {
      recordFailure(ctx, 'reset_password', input.identifier, '用户不存在');
      throw new ApiError('IDENTITY_NOT_FOUND');
    }
    assertActive(user);
    const record = repo.findLatestActiveCode(user.student_no, 'reset_password');
    if (!record) {
      recordFailure(ctx, 'reset_password', input.identifier, '无可用验证码', user.id);
      throw new ApiError('CODE_INVALID', { message: '请先获取验证码' });
    }
    if (new Date(record.expires_at).getTime() <= now()) {
      recordFailure(ctx, 'reset_password', input.identifier, '验证码过期', user.id);
      throw new ApiError('CODE_EXPIRED');
    }
    if (record.attempts >= settings.codeMaxAttempts) {
      repo.consumeVerificationCode(record.id);
      throw new ApiError('CODE_ATTEMPTS_EXCEEDED');
    }
    if (!constantTimeEquals(record.code_hash, hashCode(input.code))) {
      const attempts = repo.incrementCodeAttempts(record.id);
      recordFailure(ctx, 'reset_password', input.identifier, `验证码错误（第 ${attempts} 次）`, user.id);
      if (attempts >= settings.codeMaxAttempts) {
        repo.consumeVerificationCode(record.id);
        throw new ApiError('CODE_ATTEMPTS_EXCEEDED');
      }
      throw new ApiError('CODE_INVALID');
    }
    if (await dependencies.verifyPassword(input.password, user.password_hash)) {
      recordFailure(ctx, 'reset_password', input.identifier, '新密码与旧密码相同', user.id);
      throw new ApiError('WEAK_PASSWORD', { message: '新密码不能与当前密码相同' });
    }
    const passwordHash = await dependencies.hashPassword(input.password);
    const tokens = dependencies.issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
    if (!repo.applyPasswordReset({ userId: user.id, passwordHash, codeId: record.id })) {
      recordFailure(ctx, 'reset_password', input.identifier, '验证码已失效或被消费', user.id);
      throw new ApiError('CODE_INVALID', { message: '验证码已失效，请重新获取' });
    }
    // 先吊销旧会话，再落库新会话，不能反过来吊销刚签发的令牌。
    persistRefreshToken(tokens, user.id, ctx);
    recordSuccess(ctx, 'reset_password', user, input.identifier);
    const updated = repo.findUserById(user.id);
    return { user: toPublicUser(updated ?? user), tokens };
  }

  return { register, login, refresh, logout, sendResetCode, resetPassword };
}

export type AuthService = ReturnType<typeof createAuthService>;
export const { register, login, refresh, logout, sendResetCode, resetPassword } = createAuthService();

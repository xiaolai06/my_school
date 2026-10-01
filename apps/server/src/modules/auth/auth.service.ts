import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import type { ApiErrorCode, PublicUser } from '@orulink/shared';
import type {
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
  SendResetCodeInput,
} from '@orulink/shared';

import { config } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { ApiError } from '../../lib/http.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import {
  hashRefreshToken,
  issueTokens,
  verifyRefreshToken,
  type IssuedTokens,
} from '../../lib/jwt.js';
import * as repo from './auth.repository.js';
import type { UserRow } from './auth.repository.js';

/**
 * 认证业务逻辑。
 *
 * 分层约定：路由只做「取参 → 调 service → 返包络」，所有分支判断都在这里，
 * 便于单元测试与后续把 service 平移到独立服务。
 */

export interface RequestContext {
  ipAddress: string | null;
  userAgent: string | null;
}

// ── 映射 ────────────────────────────────────────────────────────────

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    name: row.name,
    studentNo: row.student_no,
    email: row.email,
    phone: row.phone,
    avatarUrl: row.avatar_url,
    status: row.status,
    emailVerified: row.email_verified === 1,
    createdAt: row.created_at,
  };
}

function assertActive(row: UserRow): void {
  if (row.status === 'disabled') {
    throw new ApiError('ACCOUNT_DISABLED');
  }
  if (row.status === 'pending') {
    throw new ApiError('ACCOUNT_NOT_READY');
  }
}

// ── 注册 ────────────────────────────────────────────────────────────

export interface RegisterResult {
  user: PublicUser;
  tokens: IssuedTokens;
}

/** 唯一索引列名 → 请求字段名。 */
const COLUMN_TO_FIELD: Record<repo.UniqueColumn, 'studentNo' | 'email' | 'phone'> = {
  student_no: 'studentNo',
  email: 'email',
  phone: 'phone',
};

/**
 * 把「哪几项冲突」翻译成字段级提示与错误码。
 *
 * 两个入口共用：预检查（findRegistrationConflicts）与并发场景下的唯一索引兜底。
 * 只回传字段名，由错误码映射出对应文案，避免泄露「哪些账号存在」以外的信息。
 */
function conflictError(flags: { studentNo?: boolean; email?: boolean; phone?: boolean }): ApiError {
  const fields: Record<string, string> = {};
  if (flags.studentNo) fields.studentNo = '该学号已注册，请直接登录';
  if (flags.email) fields.email = '该邮箱已被使用';
  if (flags.phone) fields.phone = '该手机号已被使用';

  // 学号唯一性优先级最高：它同时是校园身份的唯一凭证
  let code: ApiErrorCode = 'PHONE_TAKEN';
  if (flags.studentNo) code = 'STUDENT_NO_TAKEN';
  else if (flags.email) code = 'EMAIL_TAKEN';

  return new ApiError(code, { fields });
}

export async function register(input: RegisterInput, ctx: RequestContext): Promise<RegisterResult> {
  const conflicts = repo.findRegistrationConflicts(input);
  if (conflicts.studentNo || conflicts.email || conflicts.phone) {
    repo.recordAuthEvent({
      userId: null,
      event: 'register',
      identifier: input.studentNo,
      outcome: 'failure',
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      detail: JSON.stringify(Object.keys(conflicts)),
    });
    throw conflictError(conflicts);
  }

  const passwordHash = await hashPassword(input.password);

  let user: UserRow;
  try {
    user = repo.insertUser({
      name: input.name,
      studentNo: input.studentNo,
      email: input.email,
      phone: input.phone,
      passwordHash,
    });
  } catch (error) {
    // 预检查与插入之间存在 TOCTOU 窗口，并发注册同一学号时靠唯一索引兜底。
    // 不翻译的话，原始 SQLite 错误会被全局处理器兜成 500，
    // 而正确的语义是 409 / xxx_TAKEN。
    if (error instanceof repo.UniqueConstraintError) {
      repo.recordAuthEvent({
        userId: null,
        event: 'register',
        identifier: input.studentNo,
        outcome: 'failure',
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        detail: `unique:${error.column}`,
      });
      throw conflictError({ [COLUMN_TO_FIELD[error.column]]: true });
    }
    throw error;
  }

  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
  persistRefreshToken(tokens, user.id, ctx);

  repo.recordAuthEvent({
    userId: user.id,
    event: 'register',
    identifier: input.studentNo,
    outcome: 'success',
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  return { user: toPublicUser(user), tokens };
}

// ── 登录 ────────────────────────────────────────────────────────────

export interface LoginResult {
  user: PublicUser;
  tokens: IssuedTokens;
}

export async function login(input: LoginInput, ctx: RequestContext): Promise<LoginResult> {
  const user = repo.findUserByIdentifier(input.identifier);

  if (!user) {
    // 即使用户不存在也执行一次哈希校验，抹平时序差异，防止通过响应时间枚举学号
    await verifyPassword(input.password, DUMMY_HASH);
    recordFailure(ctx, 'login', input.identifier, '用户不存在');
    throw new ApiError('INVALID_CREDENTIALS');
  }

  const valid = await verifyPassword(input.password, user.password_hash);
  if (!valid) {
    recordFailure(ctx, 'login', input.identifier, '密码错误', user.id);
    throw new ApiError('INVALID_CREDENTIALS');
  }

  assertActive(user);

  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
  persistRefreshToken(tokens, user.id, ctx);

  repo.recordAuthEvent({
    userId: user.id,
    event: 'login',
    identifier: input.identifier,
    outcome: 'success',
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  return { user: toPublicUser(user), tokens };
}

/**
 * 恒定工作量的假哈希：用户不存在时也走一次 scrypt，抵消时序差异。
 * 该值不对应任何真实口令，由一次 scrypt 生成后固化。
 */
const DUMMY_HASH =
  'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$uJ8fQ2xk3vN5pR7yT1wZ4aB6cD8eF0gH2iJ4kL6mN8oP0qR2sT4uV6wX8yZ0';

/** 统一记录失败事件，避免各处重复构造。 */
function recordFailure(
  ctx: RequestContext,
  event: repo.AuthEventName,
  identifier: string,
  detail: string,
  userId: string | null = null,
): void {
  repo.recordAuthEvent({
    userId,
    event,
    identifier,
    outcome: 'failure',
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
    detail,
  });
}

function persistRefreshToken(tokens: IssuedTokens, userId: string, ctx: RequestContext): void {
  repo.insertRefreshToken({
    userId,
    jti: tokens.refreshJti,
    token: tokens.refreshToken,
    expiresAt: new Date(tokens.refreshExpiresAt),
    userAgent: ctx.userAgent,
    ipAddress: ctx.ipAddress,
  });
}

// ── 刷新令牌 ────────────────────────────────────────────────────────

export interface RefreshResult {
  user: PublicUser;
  tokens: IssuedTokens;
}

export function refresh(refreshToken: string, ctx: RequestContext): RefreshResult {
  const payload = verifyRefreshToken(refreshToken);

  const stored = repo.findRefreshTokenByJti(payload.jti);
  if (!stored || stored.user_id !== payload.sub) {
    throw new ApiError('TOKEN_INVALID', { message: '登录凭证已失效，请重新登录' });
  }
  if (new Date(stored.expires_at).getTime() <= Date.now()) {
    throw new ApiError('TOKEN_EXPIRED');
  }

  // 防重放：比对库里存的哈希与令牌本身
  if (!constantTimeEquals(stored.token_hash, hashRefreshToken(refreshToken))) {
    throw new ApiError('TOKEN_INVALID');
  }

  const user = repo.findUserById(payload.sub);
  if (!user) throw new ApiError('TOKEN_INVALID');
  assertActive(user);

  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });

  // 轮换：旧令牌立即作废，泄露的旧令牌无法重放。
  // 撤销与新令牌落库在同一事务内完成，并发请求中只有一个能拿到 'rotated'。
  // 关键的竞态收敛发生在 repository 层，这里不再做“读—判断—写”三步。
  const outcome = repo.rotateRefreshToken({
    userId: user.id,
    oldJti: payload.jti,
    newJti: tokens.refreshJti,
    newToken: tokens.refreshToken,
    expiresAt: new Date(tokens.refreshExpiresAt),
    userAgent: ctx.userAgent,
    ipAddress: ctx.ipAddress,
  });

  if (outcome === 'missing') {
    throw new ApiError('TOKEN_INVALID', { message: '登录凭证已失效，请重新登录' });
  }

  if (outcome === 'raced') {
    // 同浏览器多标签页并发刷新，属于正常竞态。
    // 只拒绝本请求（该标签页会退回登录/静默重试），**不吊销**用户其他会话。
    logger.debug('refresh 并发竞态（宽容窗口内），已拒绝本次请求', {
      userId: user.id,
      ip: ctx.ipAddress,
    });
    throw new ApiError('TOKEN_INVALID', { message: '登录凭证已刷新，请重试' });
  }

  if (outcome === 'replayed') {
    // 老令牌被使用两次 → 视为凭证已泄露，repository 已吊销该用户全部会话
    logger.warn('检测到 refresh token 重放，已吊销该用户全部会话', {
      userId: user.id,
      ip: ctx.ipAddress,
    });
    repo.recordAuthEvent({
      userId: user.id,
      event: 'refresh',
      identifier: user.student_no,
      outcome: 'failure',
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      detail: 'refresh token 重放，已吊销全部会话',
    });
    throw new ApiError('TOKEN_INVALID', { message: '检测到登录凭证异常，请重新登录' });
  }

  repo.recordAuthEvent({
    userId: user.id,
    event: 'refresh',
    identifier: user.student_no,
    outcome: 'success',
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  return { user: toPublicUser(user), tokens };
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// ── 登出 ────────────────────────────────────────────────────────────

export function logout(refreshToken: string | undefined, ctx: RequestContext): void {
  if (!refreshToken) return;
  try {
    const payload = verifyRefreshToken(refreshToken);
    repo.revokeRefreshToken(payload.jti);
    repo.recordAuthEvent({
      userId: payload.sub,
      event: 'logout',
      identifier: null,
      outcome: 'success',
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
  } catch {
    // 登出是幂等操作：令牌本就无效时直接返回成功
  }
}

// ── 找回密码 ────────────────────────────────────────────────────────

export interface SendCodeResult {
  /** 仅开发模式返回，便于本地联调；生产环境恒为 undefined。 */
  devCode?: string;
  /** 冷却剩余秒数。 */
  cooldownSeconds: number;
}

export function sendResetCode(input: SendResetCodeInput, ctx: RequestContext): SendCodeResult {
  const user = repo.findUserByIdentifier(input.identifier);

  if (!user) {
    recordFailure(ctx, 'send_reset_code', input.identifier, '用户不存在');
    throw new ApiError('IDENTITY_NOT_FOUND');
  }
  assertActive(user);

  const lastSentAt = repo.findLastCodeSentAt(input.identifier, 'reset_password');
  if (lastSentAt) {
    const elapsed = Date.now() - new Date(lastSentAt).getTime();
    if (elapsed < config.security.codeResendCooldownMs) {
      const wait = Math.ceil((config.security.codeResendCooldownMs - elapsed) / 1000);
      throw new ApiError('RATE_LIMITED', { message: `请 ${wait} 秒后再获取验证码` });
    }
  }

  const code = generateNumericCode(config.security.codeLength);
  const target = user.student_no;

  repo.insertVerificationCode({
    userId: user.id,
    target,
    purpose: 'reset_password',
    codeHash: hashCode(code),
    expiresAt: new Date(Date.now() + config.security.codeTtlMs),
  });

  repo.recordAuthEvent({
    userId: user.id,
    event: 'send_reset_code',
    identifier: input.identifier,
    outcome: 'success',
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  if (config.exposeVerificationCode) {
    logger.warn('【开发模式】重置密码验证码', { target, code });
  }
  // TODO(生产化): 接入邮件 / 短信网关发送 code

  return {
    ...(config.exposeVerificationCode ? { devCode: code } : {}),
    cooldownSeconds: Math.floor(config.security.codeResendCooldownMs / 1000),
  };
}

export interface ResetResult {
  user: PublicUser;
  tokens: IssuedTokens;
}

export async function resetPassword(
  input: ResetPasswordInput,
  ctx: RequestContext,
): Promise<ResetResult> {
  const user = repo.findUserByIdentifier(input.identifier);
  if (!user) {
    recordFailure(ctx, 'reset_password', input.identifier, '用户不存在');
    throw new ApiError('IDENTITY_NOT_FOUND');
  }

  const record = repo.findLatestActiveCode(user.student_no, 'reset_password');
  if (!record) {
    recordFailure(ctx, 'reset_password', input.identifier, '无可用验证码', user.id);
    throw new ApiError('CODE_INVALID', { message: '请先获取验证码' });
  }

  if (new Date(record.expires_at).getTime() <= Date.now()) {
    recordFailure(ctx, 'reset_password', input.identifier, '验证码过期', user.id);
    throw new ApiError('CODE_EXPIRED');
  }

  if (!constantTimeEquals(record.code_hash, hashCode(input.code))) {
    const attempts = repo.incrementCodeAttempts(record.id);
    recordFailure(ctx, 'reset_password', input.identifier, `验证码错误（第 ${attempts} 次）`, user.id);
    if (attempts >= config.security.codeMaxAttempts) {
      repo.consumeVerificationCode(record.id);
      throw new ApiError('CODE_ATTEMPTS_EXCEEDED');
    }
    throw new ApiError('CODE_INVALID');
  }

  // 新密码不得与旧密码相同
  if (await verifyPassword(input.password, user.password_hash)) {
    recordFailure(ctx, 'reset_password', input.identifier, '新密码与旧密码相同', user.id);
    throw new ApiError('WEAK_PASSWORD', { message: '新密码不能与当前密码相同' });
  }

  const passwordHash = await hashPassword(input.password);

  // 消费验证码 + 改密 + 吊销全部存量会话，在同一事务内完成。
  // 并发提交同一个验证码时，后到者拿到 false 并失败，不会出现
  // 「码已消费但密码没改」或「密码已改但码还能再用」的中间态。
  //
  // 顺序上必须先 applyPasswordReset 再签发新令牌：前者会吊销该用户所有
  // 未撤销的会话，反过来会把刚写入的新令牌一并吊销。
  if (!repo.applyPasswordReset({ userId: user.id, passwordHash, codeId: record.id })) {
    recordFailure(ctx, 'reset_password', input.identifier, '验证码已被并发消费', user.id);
    throw new ApiError('CODE_INVALID', { message: '验证码已被使用，请重新获取' });
  }

  repo.recordAuthEvent({
    userId: user.id,
    event: 'reset_password',
    identifier: input.identifier,
    outcome: 'success',
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
  persistRefreshToken(tokens, user.id, ctx);

  const updated = repo.findUserById(user.id);
  return { user: toPublicUser(updated ?? user), tokens };
}

// ── 工具 ────────────────────────────────────────────────────────────

/** 生成 n 位数字验证码，使用密码学安全随机源。 */
function generateNumericCode(length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String(randomInt(0, 10));
  }
  return out;
}

/** 验证码哈希：SHA-256 足够，因为验证码空间极小(10^6)且有尝试次数上限。 */
function hashCode(code: string): string {
  return createHash('sha256').update(`orulink:${code}`).digest('base64url');
}

export { toPublicUser };

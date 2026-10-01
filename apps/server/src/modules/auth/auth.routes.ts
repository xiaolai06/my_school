import { Router, type Request } from 'express';

import {
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  sendResetCodeSchema,
  type HealthReport,
} from '@orulink/shared';

import { config } from '../../env.js';
import { asyncHandler } from '../../middleware/error.js';
import {
  loginRateLimit,
  registerRateLimit,
  resetPasswordRateLimit,
  sendCodeRateLimit,
} from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import { getDb } from '../../db/index.js';
import { ApiError, ok } from '../../lib/http.js';
import { verifyAccessToken, type IssuedTokens } from '../../lib/jwt.js';
import { toPublicUser } from './auth.service.js';
import * as service from './auth.service.js';
import * as repo from './auth.repository.js';

/** refresh token 的 httpOnly Cookie 名。 */
const REFRESH_COOKIE = 'orulink_rt';

/**
 * 「记住我」偏好 Cookie 名。
 *
 * 必须是非 httpOnly：前端需要在刷新页后知道上次的偏好，而 refresh token 本身
 * 无论如何都不进 JS 上下文。存的只是一个偏好标志，不是凭证。
 */
const REMEMBER_COOKIE = 'orulink_remember';

const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: config.cookie.sameSite,
  secure: config.cookie.secure,
  path: '/api/auth',
} as const;

const REMEMBER_COOKIE_OPTIONS = {
  httpOnly: false,
  sameSite: config.cookie.sameSite,
  secure: config.cookie.secure,
  path: '/api/auth',
} as const;

function contextOf(req: Request): service.RequestContext {
  return {
    ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
    userAgent: req.headers['user-agent']?.slice(0, 255) ?? null,
  };
}

/**
 * 把令牌写入响应：access token 走响应体，refresh token 走 httpOnly Cookie。
 * 二者分离的意义在于：即使 XSS 发生，攻击者也拿不到长期有效的凭证。
 */
function respondWithSession(
  res: import('express').Response,
  tokens: IssuedTokens,
  rememberMe: boolean,
  payload: unknown,
): void {
  // 勾选「记住我」才下发长生命周期 Cookie；否则用会话 Cookie（进程退出即失效）
  const maxAge = rememberMe ? tokens.refreshExpiresAt - Date.now() : undefined;
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...REFRESH_COOKIE_OPTIONS,
    ...(maxAge !== undefined ? { maxAge } : {}),
  });
  // 偏好标志与 refresh token 同生共死，否则刷新时无处读取 rememberMe，
  // 用户勾选的「记住我」会在 access token 过期后的静默刷新中静默失效。
  res.cookie(REMEMBER_COOKIE, rememberMe ? '1' : '0', {
    ...REMEMBER_COOKIE_OPTIONS,
    ...(maxAge !== undefined ? { maxAge } : {}),
  });
  res.json(
    ok({
      ...(payload as Record<string, unknown>),
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: tokens.accessExpiresAt,
    }),
  );
}

export function createAuthRouter(): Router {
  const router = Router();

  // ── 健康检查 ─────────────────────────────────────────────────────
  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      // 触发一次轻量查询，确认数据库连接可用
      getDb().prepare('SELECT 1').get();
      const report: HealthReport = {
        status: 'ok',
        uptimeSeconds: Math.round(process.uptime()),
        database: 'ready',
        timestamp: new Date().toISOString(),
        version: '0.1.0',
      };
      res.json(ok(report));
    }),
  );

  // ── 注册 ─────────────────────────────────────────────────────────
  // 顺序说明：validateBody 必须先于限流器，
  // 这样分桶键拿到的是已 trim / 已转小写的归一化学号。
  router.post(
    '/register',
    validateBody(registerSchema),
    registerRateLimit,
    asyncHandler(async (req, res) => {
      const result = await service.register(req.body, contextOf(req));
      respondWithSession(res, result.tokens, true, { user: result.user });
    }),
  );

  // ── 登录 ─────────────────────────────────────────────────────────
  router.post(
    '/login',
    validateBody(loginSchema),
    loginRateLimit,
    asyncHandler(async (req, res) => {
      const { identifier, password, rememberMe } = req.body as {
        identifier: string;
        password: string;
        rememberMe: boolean;
      };
      const result = await service.login({ identifier, password, rememberMe }, contextOf(req));
      respondWithSession(res, result.tokens, rememberMe, { user: result.user });
    }),
  );

  // ── 刷新令牌（前端 401 时静默调用）──────────────────────────────
  router.post(
    '/refresh',
    asyncHandler(async (req, res) => {
      const token = readRefreshCookie(req);
      if (!token) throw new ApiError('TOKEN_INVALID', { message: '缺少登录凭证' });
      const result = service.refresh(token, contextOf(req));
      const rememberMe = readRememberMe(req);
      respondWithSession(res, result.tokens, rememberMe, { user: result.user });
    }),
  );

  // ── 登出 ─────────────────────────────────────────────────────────
  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      service.logout(readRefreshCookie(req), contextOf(req));
      res.clearCookie(REFRESH_COOKIE, REFRESH_COOKIE_OPTIONS);
      res.clearCookie(REMEMBER_COOKIE, REMEMBER_COOKIE_OPTIONS);
      res.json(ok({ loggedOut: true }));
    }),
  );

  // ── 发送重置密码验证码 ───────────────────────────────────────────
  router.post(
    '/forgot-password/code',
    validateBody(sendResetCodeSchema),
    sendCodeRateLimit,
    asyncHandler(async (req, res) => {
      const result = service.sendResetCode(req.body, contextOf(req));
      res.json(ok(result));
    }),
  );

  // ── 重置密码 ─────────────────────────────────────────────────────
  router.post(
    '/reset-password',
    validateBody(resetPasswordSchema),
    resetPasswordRateLimit,
    asyncHandler(async (req, res) => {
      const result = await service.resetPassword(req.body, contextOf(req));
      // 重置成功即视为已登录，直接下发新会话，省去用户再登录一次
      respondWithSession(res, result.tokens, false, { user: result.user, passwordReset: true });
    }),
  );

  // ── 当前用户（需 access token）──────────────────────────────────
  router.get(
    '/me',
    asyncHandler(async (req, res) => {
      const auth = req.headers.authorization;
      if (!auth?.startsWith('Bearer ')) {
        throw new ApiError('UNAUTHORIZED');
      }
      const payload = verifyAccessToken(auth.slice(7));
      const user = repo.findUserById(payload.sub);
      if (!user) throw new ApiError('TOKEN_INVALID');
      res.json(ok({ user: toPublicUser(user) }));
    }),
  );

  return router;
}

/** 兼容 Cookie 大小写与不同框架可能添加的前缀。 */
function readRefreshCookie(req: Request): string | undefined {
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
  return cookies[REFRESH_COOKIE] ?? cookies[`${REFRESH_COOKIE.toUpperCase()}`];
}

/**
 * 刷新时沿用原会话属性。
 *
 * 读一个非 httpOnly 的偏好 Cookie（由 respondWithSession 写入），
 * 仅用于决定 refresh token 的存活期。
 */
function readRememberMe(req: Request): boolean {
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
  return cookies[REMEMBER_COOKIE] === '1';
}

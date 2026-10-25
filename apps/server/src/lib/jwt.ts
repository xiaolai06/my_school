import { createHash, randomBytes, randomUUID } from 'node:crypto';

import jwt from 'jsonwebtoken';

import { config } from '../env.js';
import { ApiError } from './http.js';

/**
 * 双令牌（access + refresh）签发与校验。
 *
 * 设计要点：
 *  - access token 短命（默认 15m），用于每次业务请求的 Authorization 头
 *  - refresh token 长命（默认 7d），**只走 httpOnly Cookie**，不进入 JS 上下文
 *  - refresh token 在数据库中只存哈希，可被服务端主动吊销（登出、改密全量失效）
 */

export interface AccessTokenPayload {
  sub: string;
  studentNo: string;
  email: string;
  typ: 'access';
  sessionId?: string;
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  typ: 'refresh';
  sessionId?: string;
}

export interface IssuedTokens {
  sessionId?: string;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshJti: string;
  refreshExpiresAt: number;
}

/**
 * 把 '15m' / '7d' / '3600' 解析为毫秒。
 *
 * 显式支持带空格的写法（'15 m'），并对无法解析的输入抛出，
 * 避免默默回退到 0 导致令牌立即过期。
 */
function ttlToMs(ttl: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(ttl.trim());
  if (match) {
    const value = Number.parseInt(match[1] as string, 10);
    const unit = match[2] as 's' | 'm' | 'h' | 'd';
    const factor = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
    return value * factor;
  }
  // 纯数字按秒处理
  const seconds = Number.parseInt(ttl, 10);
  if (Number.isFinite(seconds)) return seconds * 1000;
  throw new Error(`无法解析的 TTL 配置：${ttl}（应为 15m / 7d / 3600 这类格式）`);
}

/**
 * 转为秒。
 *
 * jsonwebtoken 的 expiresIn 接受 number（秒）或 ms 包的 StringValue 模板字面量类型。
 * 这里统一走 number 分支，避免让 env 配置的 string 类型去匹配 StringValue。
 */
function ttlToSeconds(ttl: string): number {
  return Math.floor(ttlToMs(ttl) / 1000);
}

function signAccess(payload: Omit<AccessTokenPayload, 'typ'>): {
  token: string;
  expiresAt: number;
} {
  const token = jwt.sign({ ...payload, typ: 'access' } satisfies AccessTokenPayload, config.jwt.accessSecret, {
    algorithm: 'HS256',
    expiresIn: ttlToSeconds(config.jwt.accessTtl),
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
  });
  return { token, expiresAt: Date.now() + ttlToMs(config.jwt.accessTtl) };
}

export function issueTokens(user: {
  id: string;
  studentNo: string;
  email: string;
}, sessionId: string = randomUUID()): IssuedTokens {
  const access = signAccess({ sub: user.id, studentNo: user.studentNo, email: user.email, sessionId });

  const jti = randomBytes(16).toString('base64url');
  const refreshToken = jwt.sign({ sub: user.id, jti, typ: 'refresh', sessionId } satisfies RefreshTokenPayload, config.jwt.refreshSecret, {
    algorithm: 'HS256',
    expiresIn: ttlToSeconds(config.jwt.refreshTtl),
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
  });

  return {
    sessionId,
    accessToken: access.token,
    accessExpiresAt: access.expiresAt,
    refreshToken,
    refreshJti: jti,
    refreshExpiresAt: Date.now() + ttlToMs(config.jwt.refreshTtl),
  };
}

/** 校验 access token，失败时抛出可区分过期 / 非法两种情形的 ApiError。 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, config.jwt.accessSecret, {
      algorithms: ['HS256'],
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
    }) as AccessTokenPayload;

    if (decoded.typ !== 'access') {
      throw new ApiError('TOKEN_INVALID');
    }
    return decoded;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof jwt.TokenExpiredError) {
      throw new ApiError('TOKEN_EXPIRED');
    }
    throw new ApiError('TOKEN_INVALID');
  }
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  try {
    const decoded = jwt.verify(token, config.jwt.refreshSecret, {
      algorithms: ['HS256'],
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
    }) as RefreshTokenPayload;

    if (decoded.typ !== 'refresh') {
      throw new ApiError('TOKEN_INVALID');
    }
    return decoded;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof jwt.TokenExpiredError) {
      throw new ApiError('TOKEN_EXPIRED');
    }
    throw new ApiError('TOKEN_INVALID');
  }
}

/**
 * refresh token 的落库哈希。
 * 用 SHA-256 而非 scrypt：此处输入已是高熵随机值（不是用户口令），
 * 且需要在每次请求上做等值查询，SHA-256 的性能更合适。
 */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}


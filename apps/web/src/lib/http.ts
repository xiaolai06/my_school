import type { ApiErrorCode, ApiFailure, ApiResponse, PublicUser, TokenPair } from '@orulink/shared';

/**
 * API 客户端。
 *
 * 令牌策略（安全要点）：
 *  - access token **只存内存**，不落 localStorage —— 避免 XSS 直接读取长期凭证
 *  - refresh token 由浏览器通过 httpOnly Cookie 自动携带（credentials: 'include'），
 *    JavaScript 无法读取，只能由服务端清除
 *  - 收到 401 且错误码为 TOKEN_EXPIRED 时，自动静默刷新一次并重放原请求；
 *    并发请求共享同一个刷新 Promise，避免刷新风暴
 */

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

/** access token 存于模块作用域的内存变量，刷新页面即丢失（由 refresh cookie 换回）。 */
let accessToken: string | null = null;
let accessTokenExpiresAt = 0;

let onSessionLost: (() => void) | null = null;

export function setSessionLostHandler(handler: () => void): void {
  onSessionLost = handler;
}

export function setAccessToken(token: string | null, expiresAt: number): void {
  accessToken = token;
  accessTokenExpiresAt = expiresAt;
}

/** 应用层错误：携带机器可读错误码与字段级错误，供表单定位。 */
export class ApiRequestError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly fields: Record<string, string>;

  constructor(code: ApiErrorCode, message: string, status: number, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
    this.fields = fields;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** 内部使用：标记该请求已重试过，避免无限刷新循环。 */
  skipAuthRetry?: boolean;
  signal?: AbortSignal;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, skipAuthRetry = false, signal } = options;

  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'include',
      signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiRequestError('INTERNAL_ERROR', '网络连接失败，请检查网络后重试', 0);
  }

  let payload: ApiResponse<T>;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    throw new ApiRequestError('INTERNAL_ERROR', '服务器返回了无法解析的内容', response.status);
  }

  if (payload.ok) return payload.data;

  const failure = payload as ApiFailure;
  const { code, message, fields } = failure.error;

  // access token 过期 → 静默刷新后重放一次
  if (code === 'TOKEN_EXPIRED' && !skipAuthRetry) {
    await refreshSession();
    return apiRequest<T>(path, { ...options, skipAuthRetry: true });
  }

  if (code === 'TOKEN_INVALID' || code === 'UNAUTHORIZED') {
    onSessionLost?.();
  }

  throw new ApiRequestError(code, message, response.status, fields ?? {});
}

/** 共享的刷新 Promise：并发请求只触发一次刷新。 */
let refreshInFlight: Promise<void> | null = null;

async function refreshSession(): Promise<void> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const data = await apiRequest<{ user: PublicUser } & TokenPair>('/api/auth/refresh', {
        method: 'POST',
        skipAuthRetry: true,
      });
      setAccessToken(data.accessToken, data.accessTokenExpiresAt);
    } catch (error) {
      setAccessToken(null, 0);
      onSessionLost?.();
      throw error;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}


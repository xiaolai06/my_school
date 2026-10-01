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
 *  - access token 临近过期时提前刷新，避免每个周期的首个请求都先吃 401
 *  - 通过 BroadcastChannel 在同源多标签页间同步令牌，避免多个标签页
 *    拿着同一个 refresh cookie 同时去刷新（服务端会把这种并发判为竞态）
 */

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

/**
 * 提前多久刷新（毫秒）。
 *
 * 不等到 401 发生才刷新，而是提前一个窗口换好令牌：否则每个令牌周期的第一个
 * 请求都要多跑一轮「请求 → 401 → 刷新 → 重放」，用户会看到明显延迟。
 */
const REFRESH_SKEW_MS = 60_000;

/** access token 存于模块作用域的内存变量，刷新页面即丢失（由 refresh cookie 换回）。 */
let accessToken: string | null = null;
let accessTokenExpiresAt = 0;

let onSessionLost: (() => void) | null = null;

export function setSessionLostHandler(handler: () => void): void {
  onSessionLost = handler;
}

/** 同源多标签页的令牌广播频道名。 */
const TOKEN_CHANNEL = 'orulink:access-token';
let tokenChannel: BroadcastChannel | null = null;

function ensureTokenChannel(): BroadcastChannel | null {
  // 不支持 BroadcastChannel 的环境（如老浏览器）静默降级为单标签页行为
  if (tokenChannel || typeof BroadcastChannel === 'undefined') return tokenChannel;
  tokenChannel = new BroadcastChannel(TOKEN_CHANNEL);
  tokenChannel.onmessage = (event: MessageEvent) => {
    const data = event.data as { token: string | null; expiresAt: number } | null;
    if (!data || data.token === accessToken) return;
    // 直接写内部变量而不走 setAccessToken，否则会再次广播形成回环。
    // 其他标签页已经换好令牌了，本标签页直接采纳即可，无需自己也去刷新一轮。
    accessToken = data.token;
    accessTokenExpiresAt = data.expiresAt;
  };
  return tokenChannel;
}

/** 只改内存态，不广播。 */
function applyAccessToken(token: string | null, expiresAt: number): void {
  accessToken = token;
  accessTokenExpiresAt = expiresAt;
}

export function setAccessToken(token: string | null, expiresAt: number): void {
  applyAccessToken(token, expiresAt);
  // 广播给其他标签页：登录/登出/刷新后，同源的其他标签页立即跟上。
  // 这也让「一个标签页登出 → 其他标签页同步登出」成为默认行为。
  ensureTokenChannel()?.postMessage({ token, expiresAt });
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
  /**
   * 内部使用：跳过「令牌即将过期则预刷新」。
   *
   * 必须由 refreshSession 自己传 true，否则会自我递归：
   * 预刷新 → apiRequest(刷新接口) → 发现令牌将过期 → 再预刷新 → 无限循环。
   */
  skipProactiveRefresh?: boolean;
  signal?: AbortSignal;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    skipAuthRetry = false,
    skipProactiveRefresh = false,
    signal,
  } = options;

  // 令牌即将过期时先静默换好，避免本轮请求先吃一个 401 再重放。
  if (!skipProactiveRefresh && accessToken && accessTokenExpiresAt - Date.now() <= REFRESH_SKEW_MS) {
    // 刷新失败时错误会向上抛，并由 refreshSession 内部触发 onSessionLost。
    // 不再发这个注定失败的请求。
    await refreshSession();
  }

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
    return apiRequest<T>(path, { ...options, skipAuthRetry: true, skipProactiveRefresh: true });
  }

  if (code === 'TOKEN_INVALID' || code === 'UNAUTHORIZED') {
    onSessionLost?.();
  }

  throw new ApiRequestError(code, message, response.status, fields ?? {});
}

/** refresh 接口返回的会话体。 */
export interface RefreshedSession extends TokenPair {
  user: PublicUser;
}

/**
 * 共享的刷新 Promise：并发请求只触发一次刷新。
 *
 * 这里曾是两处各自维护 in-flight（http.ts 的 refreshInFlight 与 features/auth/api.ts
 * 的 restoring），而两者打的是同一个端点。后果：页面挂载时 AuthProvider 正在恢复会话，
 * 若此时另一个请求刚好 401，就会并发发出两次刷新；服务端对 refresh token 做轮换，
 * 两次并发刷新只有一次能成功，另一次直接 TOKEN_INVALID，用户当场被踢回登录页。
 *
 * 因此去重逻辑必须且只能存在一份：authApi.refresh() 直接复用本函数。
 */
let refreshInFlight: Promise<RefreshedSession> | null = null;

export function refreshSession(): Promise<RefreshedSession> {
  refreshInFlight ??= (async () => {
    try {
      const data = await apiRequest<RefreshedSession>('/api/auth/refresh', {
        method: 'POST',
        skipAuthRetry: true,
        skipProactiveRefresh: true,
      });
      setAccessToken(data.accessToken, data.accessTokenExpiresAt);
      return data;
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


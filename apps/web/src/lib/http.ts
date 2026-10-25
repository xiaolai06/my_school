import { API_ERROR_CODES, type ApiErrorCode, type PublicUser, type TokenPair } from '@orulink/shared';
import { announceBusinessChange } from './businessSync';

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
 *  - Web Locks 按同源串行刷新 Cookie，避免多个标签页同时轮换同一凭证
 *  - BroadcastChannel 同步令牌与登出状态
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

let onSessionLost: ((broadcast?: boolean) => void) | null = null;

export function setSessionLostHandler(handler: (broadcast?: boolean) => void): void {
  onSessionLost = handler;
}

/** 同源多标签页的令牌广播频道名。 */
const TOKEN_CHANNEL = 'orulink:access-token';
let tokenChannel: BroadcastChannel | null = null;

/** Only detects identity replacement for cache invalidation; never substitutes for server JWT verification. */
function tokenSubject(token: string | null): string | null {
  try {
    const payload = token?.split('.')[1]; if (!payload) return null;
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown };
    return typeof claims.sub === 'string' ? claims.sub : null;
  } catch { return null; }
}

function ensureTokenChannel(): BroadcastChannel | null {
  // 不支持 BroadcastChannel 的环境（如老浏览器）静默降级为单标签页行为
  if (tokenChannel || typeof BroadcastChannel === 'undefined') return tokenChannel;
  tokenChannel = new BroadcastChannel(TOKEN_CHANNEL);
  tokenChannel.onmessage = (event: MessageEvent) => {
    const data = event.data as { token: string | null; expiresAt: number } | null;
    if (!data || (data.token !== null && typeof data.token !== 'string') || !Number.isFinite(data.expiresAt) || data.token === accessToken) return;
    const previousOwner = tokenSubject(accessToken); const nextOwner = tokenSubject(data.token);
    // Same-user refresh is adopted silently. Logout/account replacement also tears down private UI.
    accessToken = data.token;
    accessTokenExpiresAt = data.expiresAt;
    if (!data.token || (previousOwner && nextOwner && previousOwner !== nextOwner)) onSessionLost?.(false);
  };
  return tokenChannel;
}

/** 只改内存态，不广播。 */
function applyAccessToken(token: string | null, expiresAt: number): void {
  accessToken = token;
  accessTokenExpiresAt = expiresAt;
}

export function setAccessToken(token: string | null, expiresAt: number, broadcast = true): void {
  applyAccessToken(token, expiresAt);
  // 广播给其他标签页：登录/登出/刷新后，同源的其他标签页立即跟上。
  // 这也让「一个标签页登出 → 其他标签页同步登出」成为默认行为。
  if (broadcast) ensureTokenChannel()?.postMessage({ token, expiresAt });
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
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  binary?: boolean;
  /** Authenticated event streams keep the existing refresh and error handling. */
  stream?: boolean;
  /** Bounded file upload; never base64/JSON encode private media. */
  uploadBody?: Blob;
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
  /** Ordinary requests are bounded; event streams use their caller's lifetime signal. */
  timeoutMs?: number;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    skipAuthRetry = false,
    skipProactiveRefresh = false,
  } = options;
  const expectedOwner = tokenSubject(accessToken);
  const signal = options.stream ? options.signal : AbortSignal.any([
    ...(options.signal ? [options.signal] : []),
    AbortSignal.timeout(options.timeoutMs ?? 15_000),
  ]);
  const assertOwner = () => {
    if (expectedOwner && tokenSubject(accessToken) !== expectedOwner) {
      throw new ApiRequestError('SESSION_REVOKED', '登录状态已变更，请重新打开当前页面', 401);
    }
  };
  const throwCancellation = () => {
    if (!signal?.aborted) return;
    if (signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError') {
      throw new ApiRequestError('INTERNAL_ERROR', '请求超时，请检查操作结果后重试', 0);
    }
    signal.throwIfAborted();
  };

  // 令牌即将过期时先静默换好，避免本轮请求先吃一个 401 再重放。
  if (!skipProactiveRefresh && accessToken && accessTokenExpiresAt - Date.now() <= REFRESH_SKEW_MS) {
    // 刷新失败时错误会向上抛，并由 refreshSession 内部触发 onSessionLost。
    // 不再发这个注定失败的请求。
    await refreshSession();
  }

  throwCancellation();
  assertOwner();
  const headers: Record<string, string> = { ...options.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.uploadBody) headers['Content-Type'] = 'application/octet-stream';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: options.uploadBody ?? (body === undefined ? undefined : JSON.stringify(body)),
      credentials: 'include',
      signal,
    });
  } catch (cause) {
    throwCancellation();
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiRequestError('INTERNAL_ERROR', '网络连接失败，请检查网络后重试', 0);
  }

  assertOwner();
  if (options.stream && response.ok) return response as T;
  if (options.binary && response.ok) {
    const blob = await response.blob();
    assertOwner();
    if (blob.size > 8 * 1024 * 1024) throw new ApiRequestError('INTERNAL_ERROR', '媒体超过大小限制', response.status);
    return blob as T;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throwCancellation();
    throw new ApiRequestError('INTERNAL_ERROR', '服务器返回了无法解析的内容', response.status);
  }
  assertOwner();
  if (!payload || typeof payload !== 'object' || !('ok' in payload)) {
    throw new ApiRequestError('INTERNAL_ERROR', '服务器返回的数据格式不正确', response.status);
  }
  if (payload.ok === true && response.ok && 'data' in payload) {
    if (method !== 'GET' && path.startsWith('/api/v1/') && !/^\/api\/v1\/(assistant|devices|robot|device-commands|device-media|device-operations|robot-presentations)(\/|\?|$)/.test(path)) {
      const owner = tokenSubject(accessToken);
      if (owner) announceBusinessChange(owner);
    }
    return payload.data as T;
  }
  if (payload.ok !== false || !('error' in payload) || !payload.error || typeof payload.error !== 'object') {
    throw new ApiRequestError('INTERNAL_ERROR', '服务器返回的数据格式不正确', response.status);
  }
  const failure = payload.error as { code?: unknown; message?: unknown; fields?: unknown };
  const code: ApiErrorCode = typeof failure.code === 'string' && (API_ERROR_CODES as readonly string[]).includes(failure.code)
    ? failure.code as ApiErrorCode : 'INTERNAL_ERROR';
  const message = typeof failure.message === 'string' && failure.message.trim() ? failure.message : '服务器请求失败，请稍后重试';
  const fields = failure.fields && typeof failure.fields === 'object' && !Array.isArray(failure.fields)
    ? Object.fromEntries(Object.entries(failure.fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};

  // access token 过期 → 静默刷新后重放一次
  if (code === 'TOKEN_EXPIRED' && !skipAuthRetry) {
    await refreshSession();
    throwCancellation();
    assertOwner();
    return apiRequest<T>(path, { ...options, signal, skipAuthRetry: true, skipProactiveRefresh: true });
  }

  if (code === 'TOKEN_INVALID' || code === 'UNAUTHORIZED' || String(code) === 'SESSION_REVOKED') {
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
    const expectedOwner = tokenSubject(accessToken); let accountReplaced = false;
    const restore = async (): Promise<RefreshedSession> => {
      const data = await apiRequest<RefreshedSession>('/api/auth/refresh', {
        method: 'POST',
        skipAuthRetry: true,
        skipProactiveRefresh: true,
      });
      const currentOwner = tokenSubject(accessToken);
      if ((expectedOwner && (data.user.id !== expectedOwner || currentOwner !== expectedOwner)) || (currentOwner && data.user.id !== currentOwner)) {
        accountReplaced = true;
        throw new ApiRequestError('SESSION_REVOKED', '登录账号已变更，请重新进入；未提交的内容不会写入其他账号', 401);
      }
      setAccessToken(data.accessToken, data.accessTokenExpiresAt);
      return data;
    };
    try {
      // 同一页面用 in-flight 去重；不同标签页用同源锁排队。
      // 下一页获得锁时，上一页的 Set-Cookie 已生效，随后发送的是新凭证。
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      return locks ? await locks.request('orulink:session-refresh', restore) : await restore();
    } catch (error) {
      // A request started by the previous account must not sign out a newly accepted session.
      const invalidSession = !(error instanceof ApiRequestError) || error.status === 401 || error.status === 403;
      if (invalidSession && (!expectedOwner || tokenSubject(accessToken) === expectedOwner)) {
        setAccessToken(null, 0, !accountReplaced);
        onSessionLost?.(!accountReplaced);
      }
      throw error;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

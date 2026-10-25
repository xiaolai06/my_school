import type { LoginInput, PublicUser, RegisterInput, ResetPasswordInput, SendResetCodeInput } from '@orulink/shared';

import { apiRequest, refreshSession, type RefreshedSession } from '@/lib/http';

// ── 端点 ────────────────────────────────────────────────────────────

/** 登录 / 注册 / 刷新后返回的会话。形状与 http.ts 的刷新结果一致。 */
export type SessionResult = RefreshedSession;

export const authApi = {
  register(input: RegisterInput, signal?: AbortSignal): Promise<SessionResult> {
    // 注册固定使用长生命周期会话：用户刚完成注册，理应保持登录
    return apiRequest<SessionResult>('/api/auth/register', { method: 'POST', body: input, signal, skipProactiveRefresh: true, skipAuthRetry: true });
  },

  login(input: LoginInput, signal?: AbortSignal): Promise<SessionResult> {
    return apiRequest<SessionResult>('/api/auth/login', { method: 'POST', body: input, signal, skipProactiveRefresh: true, skipAuthRetry: true });
  },

  /**
   * 用 httpOnly cookie 里的 refresh token 换一份新的会话。
   *
   * 直接复用 http.ts 的 refreshSession —— 并发去重逻辑全仓只此一份。
   * StrictMode 会把会话恢复的 effect 跑两遍，两次调用会命中同一个 in-flight Promise。
   */
  refresh(): Promise<SessionResult> {
    return refreshSession();
  },

  logout(): Promise<{ loggedOut: boolean }> {
    return apiRequest<{ loggedOut: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  sendResetCode(input: SendResetCodeInput, signal?: AbortSignal): Promise<{ devCode?: string; cooldownSeconds: number }> {
    return apiRequest('/api/auth/forgot-password/code', { method: 'POST', body: input, signal, skipProactiveRefresh: true, skipAuthRetry: true });
  },

  resetPassword(input: ResetPasswordInput, signal?: AbortSignal): Promise<SessionResult & { passwordReset: boolean }> {
    return apiRequest('/api/auth/reset-password', { method: 'POST', body: input, signal, skipProactiveRefresh: true, skipAuthRetry: true });
  },

  me(): Promise<{ user: PublicUser }> {
    return apiRequest<{ user: PublicUser }>('/api/auth/me');
  },
};

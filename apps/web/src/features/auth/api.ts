import type { LoginInput, PublicUser, RegisterInput, ResetPasswordInput, SendResetCodeInput, TokenPair } from '@orulink/shared';

import { apiRequest } from '@/lib/http';

// ── 端点 ────────────────────────────────────────────────────────────

export interface SessionResult extends TokenPair {
  user: PublicUser;
}

// StrictMode may mount the session effect twice; share the refresh/rotation request.
let restoring: Promise<SessionResult> | null = null;

export const authApi = {
  register(input: RegisterInput): Promise<SessionResult> {
    // 注册固定使用长生命周期会话：用户刚完成注册，理应保持登录
    return apiRequest<SessionResult>('/api/auth/register', { method: 'POST', body: input });
  },

  login(input: LoginInput): Promise<SessionResult> {
    return apiRequest<SessionResult>('/api/auth/login', { method: 'POST', body: input });
  },

  /** 用 httpOnly cookie 里的 refresh token 换一份新的会话。 */
  refresh(): Promise<SessionResult> {
    restoring ??= apiRequest<SessionResult>('/api/auth/refresh', { method: 'POST', skipAuthRetry: true })
      .finally(() => { restoring = null; });
    return restoring;
  },

  logout(): Promise<{ loggedOut: boolean }> {
    return apiRequest<{ loggedOut: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  sendResetCode(input: SendResetCodeInput): Promise<{ devCode?: string; cooldownSeconds: number }> {
    return apiRequest('/api/auth/forgot-password/code', { method: 'POST', body: input });
  },

  resetPassword(input: ResetPasswordInput): Promise<SessionResult & { passwordReset: boolean }> {
    return apiRequest('/api/auth/reset-password', { method: 'POST', body: input });
  },

  me(): Promise<{ user: PublicUser }> {
    return apiRequest<{ user: PublicUser }>('/api/auth/me');
  },
};

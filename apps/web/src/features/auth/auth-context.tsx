import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { PublicUser } from '@orulink/shared';

import { authApi, type SessionResult } from './api.js';
import { setAccessToken, setSessionLostHandler } from '@/lib/http';
import { clearJournalDrafts } from '@/features/journal/drafts';

/**
 * 会话状态管理。
 *
 * 初始化流程：access token 只存在内存，刷新页面必然为空，
 * 因此挂载时先尝试用 httpOnly cookie 换一份新会话（静默登录）。
 */

export type AuthStatus = 'initializing' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: AuthStatus;
  user: PublicUser | null;
  /** 登录 / 注册 / 重置密码成功后调用，落到内存态。 */
  acceptSession: (session: SessionResult) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('initializing');
  const [user, setUser] = useState<PublicUser | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 挂载时用 refresh cookie 静默恢复会话
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const session = await authApi.refresh();
        if (cancelled) return;
        setAccessToken(session.accessToken, session.accessTokenExpiresAt);
        setUser(session.user);
        setStatus('authenticated');
      } catch {
        if (cancelled) return;
        clearJournalDrafts();
        setUser(null);
        setStatus('anonymous');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 会话在别处失效（如 401 刷新失败）时同步本地状态
  useEffect(() => {
    setSessionLostHandler((broadcast = true) => {
      if (!mounted.current) return;
      clearJournalDrafts();
      setAccessToken(null, 0, broadcast);
      setUser(null);
      setStatus('anonymous');
    });
  }, []);

  const acceptSession = useCallback((session: SessionResult) => {
    clearJournalDrafts();
    setAccessToken(session.accessToken, session.accessTokenExpiresAt);
    setUser(session.user);
    setStatus('authenticated');
  }, []);

  const signOut = useCallback(async () => {
    await authApi.logout();
    clearJournalDrafts();
    setAccessToken(null, 0);
    setUser(null);
    setStatus('anonymous');
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, acceptSession, signOut }),
    [status, user, acceptSession, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth 必须在 <AuthProvider> 内部使用');
  }
  return context;
}


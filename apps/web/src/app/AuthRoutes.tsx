import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/auth-context';
import styles from './AppShell.module.css';

export function postLoginPath(state: unknown): string {
  const value = state && typeof state === 'object' && 'returnTo' in state ? state.returnTo : null;
  return typeof value === 'string' && /^\/app(?:[/?#]|$)/.test(value) ? value : '/app';
}

function SessionLoading() {
  return <div className={styles.sessionLoading} role="status"><span className={styles.loadingMark} />正在恢复登录状态…</div>;
}

export function RequireAuth() {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'initializing') return <SessionLoading />;
  if (status !== 'authenticated' || !user) {
    return <Navigate to="/login" replace state={{ returnTo: `${location.pathname}${location.search}${location.hash}` }} />;
  }
  return <Outlet />;
}

export function GuestOnly() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'initializing') return <SessionLoading />;
  return status === 'authenticated' ? <Navigate to={postLoginPath(location.state)} replace /> : <Outlet />;
}

export function RootRedirect() {
  const { status } = useAuth();
  if (status === 'initializing') return <SessionLoading />;
  return <Navigate to={status === 'authenticated' ? '/app' : '/login'} replace />;
}

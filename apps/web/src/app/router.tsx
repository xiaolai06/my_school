import { createBrowserRouter, Navigate } from 'react-router-dom';

import { LoginPage } from '@/features/auth/pages/LoginPage';
import { RegisterPage } from '@/features/auth/pages/RegisterPage';
import { ResetPasswordPage } from '@/features/auth/pages/ResetPasswordPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AppShell } from './AppShell';
import { GuestOnly, RequireAuth, RootRedirect } from './AuthRoutes';
import { navigation } from './navigation';

export const router = createBrowserRouter([
  { path: '/', element: <RootRedirect /> },
  { element: <GuestOnly />, children: [
    { path: '/login', element: <LoginPage /> },
    { path: '/register', element: <RegisterPage /> },
    { path: '/reset-password', element: <ResetPasswordPage /> },
  ] },
  { element: <RequireAuth />, children: [
    { path: '/app', element: <AppShell />, children: [
      { index: true, lazy: async () => ({ Component: (await import('@/features/dashboard/DashboardPage')).DashboardPage }) },
      { path: 'dashboard', element: <Navigate to="/app" replace /> },
      ...navigation.filter((item) => item.path !== '/app').map((item) => ({
        path: item.path.slice('/app/'.length),
        lazy: async () => ({ Component: (await import('./pages/FeaturePage')).FeaturePage }),
      })),
      { path: '*', lazy: async () => ({ Component: (await import('./pages/FeaturePage')).FeaturePage }) },
    ] },
  ] },
  { path: '*', element: <NotFoundPage /> },
]);

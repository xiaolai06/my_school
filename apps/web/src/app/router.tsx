import { createBrowserRouter, Navigate } from 'react-router-dom';

import { LoginPage } from '@/features/auth/pages/LoginPage';
import { RegisterPage } from '@/features/auth/pages/RegisterPage';
import { ResetPasswordPage } from '@/features/auth/pages/ResetPasswordPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AppShell } from './AppShell';
import { GuestOnly, RequireAuth, RootRedirect } from './AuthRoutes';
import { navigation } from './navigation';
import { loadPageModule } from './pageModules';
import { RouteErrorPage, RouteLoadingPage } from './pages/RouteErrorPage';

export const router = createBrowserRouter([
  { path: '/', element: <RootRedirect />, errorElement: <RouteErrorPage /> },
  { element: <GuestOnly />, errorElement: <RouteErrorPage />, children: [
    { path: '/login', element: <LoginPage /> },
    { path: '/register', element: <RegisterPage /> },
    { path: '/reset-password', element: <ResetPasswordPage /> },
  ] },
  { element: <RequireAuth />, errorElement: <RouteErrorPage />, children: [
    { path: '/app', element: <AppShell />, errorElement: <RouteErrorPage />, children: [
      { index: true, errorElement: <RouteErrorPage />, hydrateFallbackElement: <RouteLoadingPage />, lazy: () => loadPageModule('/app') },
      { path: 'dashboard', element: <Navigate to="/app" replace /> },
      ...navigation.filter((item) => item.path !== '/app').map((item) => ({
        path: item.path.slice('/app/'.length),
        errorElement: <RouteErrorPage />,
        hydrateFallbackElement: <RouteLoadingPage />,
        lazy: () => loadPageModule(item.path),
      })),
      { path: '*', errorElement: <RouteErrorPage />, hydrateFallbackElement: <RouteLoadingPage />, lazy: async () => ({ Component: (await import('./pages/FeaturePage')).FeaturePage }) },
    ] },
  ] },
  { path: '*', element: <NotFoundPage />, errorElement: <RouteErrorPage /> },
]);

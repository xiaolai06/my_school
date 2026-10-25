import type { ComponentType } from 'react';

// Keep route loading and intent preloading on the same module promises. This only
// fetches code; private data and device actions remain in mounted page lifecycles.
const loaders: Record<string, () => Promise<{ Component: ComponentType }>> = {
  '/app': async () => ({ Component: (await import('@/features/dashboard/DashboardPage')).DashboardPage }),
  '/app/courses': async () => ({ Component: (await import('@/features/academics/AcademicsPage')).AcademicsPage }),
  '/app/calendar': async () => ({ Component: (await import('@/features/calendar/CalendarPage')).CalendarPage }),
  '/app/tasks': async () => ({ Component: (await import('@/features/tasks/TasksPage')).TasksPage }),
  '/app/diary': async () => ({ Component: (await import('@/features/journal/JournalPage')).JournalPage }),
  '/app/ledger': async () => ({ Component: (await import('@/features/ledger/LedgerPage')).LedgerPage }),
  '/app/organizations': async () => ({ Component: (await import('@/features/organizations/OrganizationsPage')).OrganizationsPage }),
  '/app/resources': async () => ({ Component: (await import('@/features/resources/ResourcesPage')).ResourcesPage }),
  '/app/campus': async () => ({ Component: (await import('@/features/campus/CampusPage')).CampusPage }),
  '/app/assistant': async () => ({ Component: (await import('@/features/assistant/AssistantPage')).AssistantPage }),
  '/app/devices': async () => ({ Component: (await import('@/features/devices/DevicePage')).DevicePage }),
};
const pending = new Map<string, Promise<{ Component: ComponentType }>>();
export function loadPageModule(path: string) {
  const key = path.replace(/\/$/, '') || '/app';
  let promise = pending.get(key);
  if (!promise) {
    promise = (loaders[key] ?? (async () => ({ Component: (await import('./pages/FeaturePage')).FeaturePage })))();
    pending.set(key, promise);
    void promise.catch(() => { if (pending.get(key) === promise) pending.delete(key); });
  }
  return promise;
}

export function preloadPageLink(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (!link || link.target || link.hasAttribute('download')) return;
  const url = new URL(link.href, window.location.href);
  if (url.origin === window.location.origin && loaders[url.pathname]) void loadPageModule(url.pathname).catch(() => {});
}

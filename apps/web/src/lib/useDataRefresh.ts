import { useEffect, useRef } from 'react';

/** Coalesce focus/visibility events, and refresh only while the page is visible. */
export function useDataRefresh(owner: string, refresh: () => void, intervalMs = 60_000): void {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; });
  useEffect(() => {
    if (!owner) return;
    let pending: number | undefined;
    const schedule = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => { if (document.visibilityState === 'visible') latest.current(); }, 120);
    };
    const timer = window.setInterval(schedule, intervalMs);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(pending);
      window.clearInterval(timer);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [owner, intervalMs]);
}

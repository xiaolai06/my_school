import { useEffect, useRef } from 'react';

/** Share only a change signal; journal text and attachment ids never enter the channel. */
export function useJournalSync(ownerId: string, onChange: () => void) {
  const channel = useRef<BroadcastChannel | null>(null); const latest = useRef(onChange); latest.current = onChange;
  useEffect(() => {
    const refresh = () => latest.current();
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('orulink:journal:changed');
      channel.current.onmessage = event => { if (event.data?.type === 'changed' && event.data?.ownerId === ownerId) refresh(); };
    }
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', visible);
    return () => { channel.current?.close(); channel.current = null; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [ownerId]);
  return () => channel.current?.postMessage({ type: 'changed', ownerId });
}

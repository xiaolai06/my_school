/** One sender identity per browser tab; private data never enters this channel. */
export const BUSINESS_CLIENT_ID = crypto.randomUUID();

export function announceBusinessChange(userId: string): void {
  if (!userId || typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel('orulink:business-change');
  channel.postMessage({ userId, clientId: BUSINESS_CLIENT_ID });
  channel.close();
}

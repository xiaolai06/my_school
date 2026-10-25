import {
  JOURNAL_MAX_IMAGE_BYTES, type JournalEntry, type JournalInput, type JournalPage, type JournalOverview,
  type JournalPreferences, type JournalVersion, type JournalUpload, type JournalMedia,
} from '@orulink/shared';
import { apiRequest } from '@/lib/http';

const root = '/api/v1';
export const journalKey = () => `journal_${crypto.randomUUID()}`;
const write = <T>(path: string, body: unknown, method: 'POST' | 'PATCH' | 'DELETE', key: string, signal?: AbortSignal) =>
  apiRequest<T>(`${root}${path}`, { method, body, headers: { 'Idempotency-Key': key }, signal });
export const journalApi = {
  list: (query: URLSearchParams, signal?: AbortSignal) => apiRequest<JournalPage>(`${root}/journal-entries?${query}`, { signal }),
  overview: (month: string, signal?: AbortSignal) => apiRequest<JournalOverview>(`${root}/journal-overview?month=${month}`, { signal }),
  get: (id: string, signal?: AbortSignal) => apiRequest<JournalEntry>(`${root}/journal-entries/${encodeURIComponent(id)}`, { signal }),
  create: (input: JournalInput, key: string, signal?: AbortSignal) => write<JournalEntry>('/journal-entries', input, 'POST', key, signal),
  update: (id: string, input: JournalInput, version: number, key: string, signal?: AbortSignal) => write<JournalEntry>(`/journal-entries/${encodeURIComponent(id)}`, { ...input, expectedVersion: version }, 'PATCH', key, signal),
  delete: (entry: JournalEntry, key: string, signal?: AbortSignal) => write<{ id: string; deleted: true; version: number }>(`/journal-entries/${entry.id}`, { expectedVersion: entry.version }, 'DELETE', key, signal),
  restore: (entry: JournalEntry, key: string, signal?: AbortSignal) => write<JournalEntry>(`/journal-entries/${entry.id}/restore`, { expectedVersion: entry.version }, 'POST', key, signal),
  versions: (id: string, cursor?: string, signal?: AbortSignal) => apiRequest<JournalPage<JournalVersion>>(`${root}/journal-entries/${id}/versions?${new URLSearchParams({ limit: '20', ...(cursor ? { cursor } : {}) })}`, { signal }),
  preferences: (version: number, favoriteTags: string[], key: string, signal?: AbortSignal) => write<JournalPreferences>('/journal-preferences', { expectedVersion: version, favoriteTags }, 'PATCH', key, signal),
  image: (id: string, signal?: AbortSignal) => apiRequest<Blob>(`${root}/journal-media/${id}/content`, { binary: true, signal }),
  media: (id: string, signal?: AbortSignal) => apiRequest<JournalMedia>(`${root}/journal-media/${id}`, { signal }),
};

/** Hash exact bytes, reserve a private ticket, upload binary, then CAS complete. */
export async function uploadJournalImage(file: File, signal?: AbortSignal): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('请选择 JPEG、PNG 或 WebP 图片');
  if (!file.size || file.size > JOURNAL_MAX_IMAGE_BYTES) throw new Error('每张图片须大于 0 且不超过 8 MB');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
  signal?.throwIfAborted();
  const reserved = await write<JournalUpload>('/uploads', { purpose: 'journal_attachment', filename: file.name, mimeType: file.type, sizeBytes: file.size, sha256: hash, scope: { kind: 'personal', organizationId: null }, targetId: null }, 'POST', journalKey(), signal);
  const uploaded = await apiRequest<JournalUpload>(reserved.contentUrl, { method: 'PUT', uploadBody: file, headers: { 'X-Content-Sha256': hash }, signal });
  const ready = await write<JournalUpload>(`/uploads/${reserved.id}/complete`, { expectedVersion: uploaded.version }, 'POST', journalKey(), signal);
  return ready.id;
}

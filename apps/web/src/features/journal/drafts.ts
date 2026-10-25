import { journalCreateSchema, z, type JournalInput } from '@orulink/shared';
const PREFIX = 'orulink:journal:draft:';
let epoch = 0;
export const journalDraftEpoch = () => epoch;
const draftSchema = z.object({
  // A draft may contain temporarily invalid/empty form fields; submission validates them strictly.
  input: journalCreateSchema.extend({ content: z.string().max(20000), journalDate: z.string().max(10),
    localTime: z.string().max(5).nullable(), location: z.string().max(120).nullable(), weather: z.string().max(50).nullable() }),
  baseVersion: z.number().int().positive().nullable(), updatedAt: z.number(),
  request: z.object({ fingerprint: z.string(), key: z.string(), targetId: z.string().nullable(), version: z.number().int().positive().nullable() }).nullable(),
}).strict();
export type StoredJournalDraft = z.infer<typeof draftSchema>;
export const journalDraftKey = (owner: string, target: string) => `${PREFIX}${owner}:${target}`;
export function readJournalDraft(key: string): StoredJournalDraft | null {
  try {
    const stored = sessionStorage.getItem(key); if (!stored) return null;
    const parsed = draftSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
export function saveJournalDraft(key: string, draft: StoredJournalDraft, expectedEpoch = epoch): boolean {
  if (expectedEpoch !== epoch) return false; // An unmount after logout must not resurrect private drafts.
  try { sessionStorage.setItem(key, JSON.stringify(draft)); return true; }
  catch { return false; }
}
export function removeJournalDraft(key: string): void { try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ } }
/** Called on logout, lost session, or account replacement; never contains tokens or image bytes. */
export function clearJournalDrafts(): void {
  epoch++;
  try { for (let n = sessionStorage.length - 1; n >= 0; n--) { const key = sessionStorage.key(n); if (key?.startsWith(PREFIX)) sessionStorage.removeItem(key); } }
  catch { /* Storage may be disabled. */ }
}
export function entryInput(entry: JournalInput): JournalInput {
  return { journalDate: entry.journalDate, title: entry.title, content: entry.content, format: 'markdown', kind: entry.kind,
    localTime: entry.localTime, location: entry.location, weather: entry.weather, mood: entry.mood, tags: [...entry.tags],
    mediaIds: [...entry.mediaIds], coverMediaId: entry.coverMediaId };
}

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  journalCreateSchema, journalPatchSchema, journalFilterSchema, journalMonthSchema, journalPreferencesPatchSchema,
  journalToday, JOURNAL_TIMEZONE, type JournalEntry, type JournalFilter, type JournalInput,
  type JournalOverview, type JournalPage, type JournalPreferences, type JournalVersion, type ZodType,
} from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { config } from '../../env.js';
import { ApiError } from '../../lib/http.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { JournalMediaService } from './media.js';

export function journalParse<T>(schema: ZodType<T, any, any>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError('VALIDATION_FAILED', { status: 422,
    message: result.error.issues[0]?.message, fields: Object.fromEntries(result.error.issues.map(issue => [issue.path.join('.'), issue.message])) });
  return result.data;
}
function decode<T>(value: unknown): T {
  try { return JSON.parse(String(value)) as T; }
  catch { throw new ApiError('INTERNAL_ERROR', { message: '日记存储记录无法解析' }); }
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const snapshot = (entry: JournalEntry): JournalInput => {
  const { id: _id, ownerUserId: _owner, version: _version, createdAt: _created, updatedAt: _updated, deletedAt: _deleted, ...input } = entry;
  return input;
};

export class JournalService {
  readonly media: JournalMediaService;
  constructor(readonly db: DatabaseAccess = defaultDatabase, readonly now: () => number = Date.now) { this.media = new JournalMediaService(db, now); }
  actor(header: string | undefined): string {
    if (!header?.startsWith('Bearer ')) throw new ApiError('UNAUTHORIZED');
    const token = verifyAccessToken(header.slice(7));
    if (!token.sessionId) throw new ApiError('TOKEN_INVALID');
    const session = this.db.queryOne<{ status: string; revoked_at: string | null; expires_at: string }>(
      'SELECT u.status,s.revoked_at,s.expires_at FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.user_id=?', token.sessionId, token.sub);
    if (!session || session.revoked_at || session.expires_at <= new Date(this.now()).toISOString()) throw new ApiError('SESSION_REVOKED');
    if (session.status !== 'active') throw new ApiError('FORBIDDEN');
    return token.sub;
  }
  private timestamp(): string { return new Date(this.now()).toISOString(); }
  eventCursor(owner: string): string {
    // Same owner-prefix convention as /api/v1/events; no journal text is in events.
    const prefix = createHash('sha256').update(JSON.stringify(owner)).digest('hex').slice(0, 12);
    const seq = this.db.queryOne<{ seq: number }>('SELECT COALESCE(MAX(seq),0) AS seq FROM robot_events WHERE user_id=?', owner)?.seq ?? 0;
    return `u${prefix}:${seq}`;
  }
  private event(entry: JournalEntry, change: 'created' | 'updated' | 'deleted'): void {
    this.db.execute('INSERT INTO robot_events(user_id,dto) VALUES (?,?)', entry.ownerUserId, JSON.stringify({ contractVersion: 1,
      eventId: `evt_${randomUUID()}`, type: 'journal.updated', occurredAt: this.timestamp(),
      resource: { type: 'journal', id: entry.id, version: entry.version }, change }));
  }
  /** Logical result, content/history/images/events and replay record commit atomically. */
  write<T>(owner: string, key: string, operation: string, input: unknown, action: () => T): T {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new ApiError('VALIDATION_FAILED', { status: 422, message: '写操作须携带有效 Idempotency-Key' });
    const fingerprint = digest(input);
    return this.db.withTransaction(() => {
      const old = this.db.queryOne<{ fingerprint: string; response: string }>('SELECT fingerprint,response FROM journal_idempotency WHERE owner_id=? AND operation=? AND key=?', owner, operation, key);
      if (old) {
        if (old.fingerprint !== fingerprint) throw new ApiError('IDEMPOTENCY_CONFLICT');
        return decode<T>(old.response);
      }
      const response = action();
      this.db.execute('INSERT INTO journal_idempotency VALUES (?,?,?,?,?,?)', owner, operation, key, fingerprint, JSON.stringify(response), this.timestamp());
      return response;
    });
  }
  get(owner: string, id: string): JournalEntry {
    const row = this.db.queryOne<{ dto: string }>('SELECT dto FROM journal_entries WHERE id=? AND owner_id=?', id, owner);
    if (!row) throw new ApiError('NOT_FOUND');
    return decode<JournalEntry>(row.dto);
  }
  private checkImages(owner: string, input: JournalInput): void {
    if (input.coverMediaId && !input.mediaIds.includes(input.coverMediaId)) throw new ApiError('VALIDATION_FAILED', { status: 422, message: '封面必须是当前日记的图片' });
    // Inline images use the same owner-authorized attachment ids, never arbitrary URLs.
    const pattern = /\/api\/v1\/journal-media\/([A-Za-z0-9._:-]+)\/content/g;
    for (const match of input.content.matchAll(pattern)) if (!input.mediaIds.includes(match[1] ?? '')) throw new ApiError('VALIDATION_FAILED', { status: 422, message: '正文图片须加入日记附件列表' });
    for (const id of input.mediaIds) this.media.checkReference(owner, id);
  }
  private history(entry: JournalEntry): void {
    const version: JournalVersion = { id: `jver_${randomUUID()}`, journalId: entry.id, version: entry.version,
      createdAt: entry.updatedAt, updatedAt: entry.updatedAt, content: entry.content, title: entry.title, source: 'manual', snapshot: snapshot(entry) };
    this.db.execute('INSERT INTO journal_versions VALUES (?,?,?,?)', version.id, entry.id, entry.version, JSON.stringify(version));
    this.media.reference(entry.ownerUserId, entry.id, entry.version, entry.mediaIds);
  }
  create(owner: string, raw: unknown): JournalEntry {
    const input = journalParse(journalCreateSchema, raw);
    return this.db.withTransaction(() => {
      this.checkImages(owner, input);
      const entry: JournalEntry = { ...input, id: `jrnl_${randomUUID()}`, ownerUserId: owner, version: 1, createdAt: this.timestamp(), updatedAt: this.timestamp(), deletedAt: null };
      this.db.execute('INSERT INTO journal_entries VALUES (?,?,?,?,?,?,?,?,?,?)', entry.id, owner, entry.kind, entry.journalDate, entry.localTime, entry.version, entry.createdAt, entry.updatedAt, null, JSON.stringify(entry));
      this.history(entry); this.event(entry, 'created');
      return entry;
    });
  }
  update(owner: string, id: string, raw: unknown): JournalEntry {
    const patch = journalParse(journalPatchSchema, raw);
    return this.db.withTransaction(() => {
      const previous = this.get(owner, id);
      if (previous.deletedAt) throw new ApiError('NOT_FOUND', { message: '请先从回收站恢复这篇日记' });
      if (previous.version !== patch.expectedVersion) throw new ApiError('VERSION_CONFLICT', { message: '这篇日记已在其他窗口更新；你的草稿没有被覆盖' });
      const { expectedVersion: _expected, ...fields } = patch;
      const input = journalParse(journalCreateSchema, { ...snapshot(previous), ...fields });
      this.checkImages(owner, input);
      if (canonical(input) === canonical(snapshot(previous))) return previous;
      const entry: JournalEntry = { ...previous, ...input, version: previous.version + 1, updatedAt: this.timestamp() };
      const changed = this.db.execute(`UPDATE journal_entries SET kind=?,journal_date=?,local_time=?,version=?,updated_at=?,dto=? WHERE id=? AND owner_id=? AND version=? AND deleted_at IS NULL`,
        entry.kind, entry.journalDate, entry.localTime, entry.version, entry.updatedAt, JSON.stringify(entry), id, owner, previous.version);
      if (!changed) throw new ApiError('VERSION_CONFLICT');
      this.history(entry); this.event(entry, 'updated');
      return entry;
    });
  }
  delete(owner: string, id: string, expectedVersion: number): { id: string; deleted: true; version: number } {
    return this.db.withTransaction(() => {
      const previous = this.get(owner, id);
      if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
      if (previous.deletedAt) return { id, deleted: true, version: previous.version };
      const entry = { ...previous, version: previous.version + 1, updatedAt: this.timestamp(), deletedAt: this.timestamp() };
      this.db.execute('UPDATE journal_entries SET version=?,updated_at=?,deleted_at=?,dto=? WHERE id=? AND owner_id=? AND version=?', entry.version, entry.updatedAt, entry.deletedAt, JSON.stringify(entry), id, owner, expectedVersion);
      this.history(entry); this.event(entry, 'deleted');
      return { id, deleted: true, version: entry.version };
    });
  }
  restore(owner: string, id: string, expectedVersion: number): JournalEntry {
    return this.db.withTransaction(() => {
      const previous = this.get(owner, id);
      if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
      if (!previous.deletedAt) return previous;
      if (previous.deletedAt <= new Date(this.now() - 30 * 86_400_000).toISOString()) throw new ApiError('NOT_FOUND', { message: '已超过 30 天回收站保留期' });
      const entry = { ...previous, version: previous.version + 1, updatedAt: this.timestamp(), deletedAt: null };
      this.db.execute('UPDATE journal_entries SET version=?,updated_at=?,deleted_at=NULL,dto=? WHERE id=? AND owner_id=? AND version=?', entry.version, entry.updatedAt, JSON.stringify(entry), id, owner, expectedVersion);
      this.history(entry); this.event(entry, 'updated');
      return entry;
    });
  }
  private cursor(owner: string, scope: unknown, position: string): string {
    const payload = Buffer.from(JSON.stringify({ owner, scope: digest(scope), position, expires: this.now() + 86_400_000 })).toString('base64url');
    return `${payload}.${createHmac('sha256', config.jwt.accessSecret).update(`journal:${payload}`).digest('base64url')}`;
  }
  private position(owner: string, scope: unknown, cursor: string | undefined): string | null {
    if (!cursor) return null;
    try {
      const [payload = '', signature = '', extra] = cursor.split('.');
      const expected = createHmac('sha256', config.jwt.accessSecret).update(`journal:${payload}`).digest();
      const actual = Buffer.from(signature, 'base64url');
      if (extra || expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error('invalid');
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { owner: string; scope: string; position: string; expires: number };
      if (parsed.owner !== owner || parsed.scope !== digest(scope) || !Number.isFinite(parsed.expires) || parsed.expires <= this.now() || typeof parsed.position !== 'string') throw new Error('invalid');
      return parsed.position;
    } catch { throw new ApiError('CURSOR_EXPIRED'); }
  }
  list(owner: string, raw: unknown): JournalPage {
    const filter: JournalFilter = journalParse(journalFilterSchema, raw);
    const { cursor, ...filters } = filter;
    const scope = { ...filters, sort: 'date-time-id-v1' };
    const before = this.position(owner, scope, cursor);
    const conditions = ['j.owner_id=?', filter.deleted === 'true' ? 'j.deleted_at IS NOT NULL' : 'j.deleted_at IS NULL'];
    const params: SQLInputValue[] = [owner];
    if (filter.month) { conditions.push('substr(j.journal_date,1,7)=?'); params.push(filter.month); }
    if (filter.date) { conditions.push('j.journal_date=?'); params.push(filter.date); }
    if (filter.dateFrom) { conditions.push('j.journal_date>=?'); params.push(filter.dateFrom); }
    if (filter.dateTo) { conditions.push('j.journal_date<=?'); params.push(filter.dateTo); }
    if (filter.kind !== 'all') { conditions.push('j.kind=?'); params.push(filter.kind); }
    if (filter.tag) { conditions.push("EXISTS (SELECT 1 FROM json_each(j.dto,'$.tags') t WHERE t.value=?)"); params.push(filter.tag); }
    if (filter.mood) { conditions.push("json_extract(j.dto,'$.mood')=?"); params.push(filter.mood); }
    if (filter.q) {
      conditions.push("(json_extract(j.dto,'$.title') LIKE ? ESCAPE '\\' OR json_extract(j.dto,'$.content') LIKE ? ESCAPE '\\' OR json_extract(j.dto,'$.location') LIKE ? ESCAPE '\\')");
      const search = `%${filter.q.replace(/[\\%_]/g, value => `\\${value}`)}%`; params.push(search, search, search);
    }
    // Missing wall-clock time sorts at the start of its day; UI still displays unknown as null.
    // Clauses/order are fixed literals, never client-supplied SQL; every filter value is bound in params.
    const order = "j.journal_date || 'T' || COALESCE(j.local_time,'00:00') || '|' || j.id";
    if (before) { conditions.push(`(${order}) < ?`); params.push(before); }
    const rows = this.db.getDb().prepare(`SELECT j.dto, (${order}) AS position FROM journal_entries j WHERE ${conditions.join(' AND ')} ORDER BY (${order}) DESC LIMIT ?`).all(...params, filter.limit + 1) as Array<{ dto: string; position: string }>;
    const hasMore = rows.length > filter.limit; const visible = rows.slice(0, filter.limit);
    return { items: visible.map(row => decode<JournalEntry>(row.dto)), hasMore,
      nextCursor: hasMore ? this.cursor(owner, scope, visible.at(-1)?.position ?? '') : null };
  }
  versions(owner: string, id: string, limit = 20, cursor?: string): JournalPage<JournalVersion> {
    this.get(owner, id);
    const scope = { versions: id, limit }; const before = this.position(owner, scope, cursor);
    const rows = this.db.getDb().prepare('SELECT dto,version FROM journal_versions WHERE journal_id=? AND version<? ORDER BY version DESC LIMIT ?').all(id, before ? Number(before) : Number.MAX_SAFE_INTEGER, limit + 1) as Array<{ dto: string; version: number }>;
    const hasMore = rows.length > limit; const visible = rows.slice(0, limit);
    return { items: visible.map(row => decode<JournalVersion>(row.dto)), hasMore,
      nextCursor: hasMore ? this.cursor(owner, scope, String(visible.at(-1)?.version)) : null };
  }
  preferences(owner: string): JournalPreferences {
    const row = this.db.queryOne<{ version: number; favorite_tags: string }>('SELECT version,favorite_tags FROM journal_preferences WHERE owner_id=?', owner);
    return row ? { version: row.version, favoriteTags: decode<string[]>(row.favorite_tags) } : { version: 1, favoriteTags: [] };
  }
  setPreferences(owner: string, raw: unknown): JournalPreferences {
    const input = journalParse(journalPreferencesPatchSchema, raw);
    return this.db.withTransaction(() => {
      if (this.preferences(owner).version !== input.expectedVersion) throw new ApiError('VERSION_CONFLICT');
      this.db.execute(`INSERT INTO journal_preferences VALUES (?,?,?) ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,favorite_tags=excluded.favorite_tags`, owner, input.expectedVersion + 1, JSON.stringify(input.favoriteTags));
      return this.preferences(owner);
    });
  }
  overview(owner: string, rawMonth: unknown): JournalOverview {
    const today = journalToday(this.now()); const month = journalParse(journalMonthSchema, rawMonth ?? today.slice(0, 7));
    this.media.purge(owner);
    return this.db.withTransaction(() => {
      const days = this.db.getDb().prepare(`SELECT journal_date AS date, SUM(kind='diary') AS diaryCount, SUM(kind='note') AS noteCount FROM journal_entries
        WHERE owner_id=? AND deleted_at IS NULL AND substr(journal_date,1,7)=? GROUP BY journal_date ORDER BY journal_date`).all(owner, month) as JournalOverview['days'];
      const tags = this.db.getDb().prepare(`SELECT t.value AS tag, COUNT(*) AS count FROM journal_entries j, json_each(j.dto,'$.tags') t
        WHERE j.owner_id=? AND j.deleted_at IS NULL GROUP BY t.value ORDER BY count DESC,t.value LIMIT 100`).all(owner) as JournalOverview['tags'];
      const moods = this.db.getDb().prepare(`SELECT json_extract(dto,'$.mood') AS mood, COUNT(*) AS count FROM journal_entries
        WHERE owner_id=? AND deleted_at IS NULL AND json_extract(dto,'$.mood') IS NOT NULL
        GROUP BY mood ORDER BY count DESC,mood LIMIT 100`).all(owner) as JournalOverview['moods'];
      const memories = this.db.getDb().prepare(`SELECT dto FROM journal_entries WHERE owner_id=? AND deleted_at IS NULL AND journal_date<? AND substr(journal_date,6)=? ORDER BY journal_date DESC,id DESC LIMIT 6`).all(owner, today, today.slice(5)).map(row => decode<JournalEntry>(row.dto));
      return { month, timezone: JOURNAL_TIMEZONE, days, tags, moods, memories, preferences: this.preferences(owner), storage: this.media.storage(owner),
        diaryCount: days.reduce((sum, day) => sum + day.diaryCount, 0), noteCount: days.reduce((sum, day) => sum + day.noteCount, 0), recordedDays: days.length };
    });
  }
}

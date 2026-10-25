import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  RESOURCE_MAX_FOLDER_DEPTH, ACHIEVEMENT_CATEGORIES, inferAchievementKind, resourcePathDirectory,
  personalAchievementSchema, personalResourceSchema, achievementCreateSchema, achievementPatchSchema, achievementFilterSchema,
  resourceCreateSchema, resourcePatchSchema, resourceFilterSchema, resourceFolderCreateSchema, resourceFolderPatchSchema,
  type AchievementFilter, type AchievementInput, type PersonalAchievement, type PersonalResource, type ResourceEntity,
  type AchievementKind, type ResourceFilter, type ResourceFolder, type ResourceFolderInput, type ResourceInput, type ResourcePageData, type ResourceWorkspace, type ZodType,
} from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { config } from '../../env.js';
import { ApiError } from '../../lib/http.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { ResourceImageService } from './media.js';

export function resourceParse<T>(schema: ZodType<T, any, any>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError('VALIDATION_FAILED', { status: 422, message: result.error.issues[0]?.message, fields: Object.fromEntries(result.error.issues.map(issue => [issue.path.join('.'), issue.message])) });
  return result.data;
}
const invalid = (message: string): never => { throw new ApiError('VALIDATION_FAILED', { status: 422, message }); };
function decode<T>(input: string): T { try { return JSON.parse(input) as T; } catch { throw new ApiError('INTERNAL_ERROR', { message: '归档记录无法解析' }); } }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
type RecordKind = 'file' | 'link' | 'achievement';
type ArchiveRecord = PersonalResource | PersonalAchievement;
interface FolderRow { id: string; owner_id: string; version: number; created_at: string; updated_at: string; name: string; parent_id: string | null; file_count: number }
function normalizeRecord(kind: 'resource' | 'achievement', value: unknown): ArchiveRecord {
  const result = kind === 'resource' ? personalResourceSchema.safeParse(value) : personalAchievementSchema.safeParse(value);
  if (!result.success) throw new ApiError('INTERNAL_ERROR', { message: '归档记录不符合字段约定，请联系管理员；不会改写原记录' });
  return result.data;
}
/** Match pre-r2 replay fingerprints only when every new field has its legacy-equivalent default. */
function legacyComparable(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = { ...input as Record<string, unknown> };
  if (value.linkIcon === null || value.linkIcon === 'auto') delete value.linkIcon;
  const category = typeof value.category === 'string' ? value.category : '';
  if ('achievedOn' in value && (ACHIEVEMENT_CATEGORIES as readonly string[]).includes(category) && value.achievementKind === inferAchievementKind(category)
    && ['level', 'role', 'referenceCode'].every(key => value[key] === '') && value.startedOn === null && value.validUntil === null) {
    for (const key of ['achievementKind', 'level', 'role', 'referenceCode', 'startedOn', 'validUntil']) delete value[key];
  }
  return value;
}
function replayResult<T>(text: string): T {
  const result = decode<T>(text);
  if (result && typeof result === 'object' && 'title' in result && 'imageIds' in result && 'ownerUserId' in result) return normalizeRecord('kind' in result ? 'resource' : 'achievement', result) as T;
  return result;
}

export class ResourceService {
  readonly images: ResourceImageService;
  constructor(readonly db: DatabaseAccess = defaultDatabase, readonly now: () => number = Date.now) { this.images = new ResourceImageService(db, now); }
  actor(header: string | undefined): string {
    if (!header?.startsWith('Bearer ')) throw new ApiError('UNAUTHORIZED');
    const token = verifyAccessToken(header.slice(7));
    if (!token.sessionId) throw new ApiError('TOKEN_INVALID');
    const session = this.db.queryOne<{ status: string; revoked_at: string | null; expires_at: string }>('SELECT u.status,s.revoked_at,s.expires_at FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.user_id=?', token.sessionId, token.sub);
    if (!session || session.revoked_at || session.expires_at <= this.timestamp()) throw new ApiError('SESSION_REVOKED');
    if (session.status !== 'active') throw new ApiError('FORBIDDEN');
    return token.sub;
  }
  private timestamp() { return new Date(this.now()).toISOString(); }
  private rows<T>(sql: string, ...params: SQLInputValue[]): T[] { return this.db.getDb().prepare(sql).all(...params) as T[]; }
  eventCursor(owner: string): string {
    const seq = this.db.queryOne<{ seq: number }>('SELECT COALESCE(MAX(seq),0) AS seq FROM robot_events WHERE user_id=?', owner)?.seq ?? 0;
    return `u${createHash('sha256').update(JSON.stringify(owner)).digest('hex').slice(0, 12)}:${seq}`;
  }
  private event(entity: ResourceEntity, type: string, change: 'created' | 'updated' | 'deleted') {
    this.db.execute('INSERT INTO robot_events(user_id,dto) VALUES (?,?)', entity.ownerUserId, JSON.stringify({ contractVersion: 1, eventId: `evt_${randomUUID()}`, type: 'resource.updated', occurredAt: this.timestamp(), resource: { type, id: entity.id, version: entity.version }, change }));
  }
  /** The router normalizes before this transaction. Retries share one logical result. */
  write<T>(owner: string, operation: string, key: string, input: unknown, action: () => T): T {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) invalid('写操作须携带有效 Idempotency-Key');
    return this.db.withTransaction(() => {
      const hash = digest(input);
      const old = this.db.queryOne<{ fingerprint: string; response: string }>('SELECT fingerprint,response FROM resource_idempotency WHERE owner_id=? AND operation=? AND key=?', owner, operation, key);
      if (old) {
        if (old.fingerprint !== hash && old.fingerprint !== digest(legacyComparable(input))) throw new ApiError('IDEMPOTENCY_CONFLICT');
        return replayResult<T>(old.response);
      }
      const response = action();
      this.db.execute('INSERT INTO resource_idempotency VALUES (?,?,?,?,?,?)', owner, operation, key, hash, JSON.stringify(response), this.timestamp());
      return response;
    });
  }
  private record(owner: string, id: string, kind: 'resource' | 'achievement'): ArchiveRecord {
    const row = this.db.queryOne<{ dto: string }>(`SELECT dto FROM resource_records WHERE owner_id=? AND id=? AND ${kind === 'resource' ? "kind IN ('file','link')" : "kind='achievement'"}`, owner, id);
    if (!row) throw new ApiError('NOT_FOUND');
    return normalizeRecord(kind, decode<unknown>(row.dto));
  }
  getResource(owner: string, id: string): PersonalResource { return this.record(owner, id, 'resource') as PersonalResource; }
  getAchievement(owner: string, id: string): PersonalAchievement { return this.record(owner, id, 'achievement') as PersonalAchievement; }
  folders(owner: string): ResourceFolder[] {
    return this.rows<FolderRow>(`SELECT f.*,COUNT(r.id) AS file_count FROM resource_folders f LEFT JOIN resource_records r ON r.folder_id=f.id AND r.owner_id=f.owner_id AND r.kind='file'
      WHERE f.owner_id=? GROUP BY f.id ORDER BY f.name COLLATE NOCASE,f.id`, owner).map(row => ({ id: row.id, ownerUserId: row.owner_id, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at, name: row.name, parentId: row.parent_id, fileCount: row.file_count }));
  }
  private folder(owner: string, id: string): ResourceFolder {
    const folder = this.folders(owner).find(item => item.id === id);
    if (!folder) throw new ApiError('NOT_FOUND');
    return folder;
  }
  private checkFolder(owner: string, input: ResourceFolderInput, id?: string): void {
    const folders = this.folders(owner);
    if (!id && folders.length >= 300) invalid('最多创建 300 个文件夹');
    if (input.parentId && !folders.some(folder => folder.id === input.parentId)) throw new ApiError('NOT_FOUND');
    if (folders.some(folder => folder.id !== id && folder.parentId === input.parentId && folder.name.toLowerCase() === input.name.toLowerCase())) invalid('同一层级已有同名文件夹');
    const currentId = id ?? '__new_folder__';
    const map = new Map(folders.map(folder => [folder.id, folder.parentId])); map.set(currentId, input.parentId);
    for (const start of map.keys()) {
      const visited = new Set<string>(); let cursor: string | null = start;
      while (cursor) {
        if (visited.has(cursor)) invalid('不能把文件夹移入自身或其子文件夹');
        visited.add(cursor); if (visited.size > RESOURCE_MAX_FOLDER_DEPTH) invalid('文件夹最多 8 层；移动后子文件夹也不能超出层级');
        cursor = map.get(cursor) ?? null;
      }
    }
  }
  createFolder(owner: string, raw: unknown): ResourceFolder {
    const input = resourceParse(resourceFolderCreateSchema, raw);
    return this.db.withTransaction(() => {
      this.checkFolder(owner, input); const id = `rfolder_${randomUUID()}`, at = this.timestamp();
      this.db.execute('INSERT INTO resource_folders(id,owner_id,parent_id,name,created_at,updated_at) VALUES (?,?,?,?,?,?)', id, owner, input.parentId, input.name, at, at);
      const result = this.folder(owner, id); this.event(result, 'resource_folder', 'created'); return result;
    });
  }
  updateFolder(owner: string, id: string, raw: unknown): ResourceFolder {
    const { expectedVersion, ...input } = resourceParse(resourceFolderPatchSchema, raw);
    return this.db.withTransaction(() => {
      const previous = this.folder(owner, id); if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
      this.checkFolder(owner, input, id);
      if (!this.db.execute('UPDATE resource_folders SET name=?,parent_id=?,version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=?', input.name, input.parentId, this.timestamp(), id, owner, expectedVersion)) throw new ApiError('VERSION_CONFLICT');
      const result = this.folder(owner, id); this.event(result, 'resource_folder', 'updated'); return result;
    });
  }
  deleteFolder(owner: string, id: string, expectedVersion: number) {
    return this.db.withTransaction(() => {
      const previous = this.folder(owner, id); if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
      if (previous.fileCount || this.folders(owner).some(folder => folder.parentId === id)) throw new ApiError('VERSION_CONFLICT', { message: '文件夹不是空的，请先移走资料或子文件夹；不会递归删除内容' });
      this.db.execute('DELETE FROM resource_folders WHERE id=? AND owner_id=? AND version=?', id, owner, expectedVersion);
      this.event({ ...previous, version: expectedVersion + 1 }, 'resource_folder', 'deleted'); return { id, deleted: true as const, version: expectedVersion + 1 };
    });
  }
  private check(owner: string, input: ResourceInput | AchievementInput) {
    if ('kind' in input) {
      if (input.kind === 'file' && input.folderId) this.folder(owner, input.folderId);
    } else for (const id of input.resourceIds) this.getResource(owner, id);
    for (const id of input.imageIds) this.images.check(owner, id);
  }
  private save(owner: string, input: ResourceInput | AchievementInput, previous?: ArchiveRecord): ArchiveRecord {
    this.check(owner, input);
    const kind: RecordKind = 'kind' in input ? input.kind : 'achievement';
    if (previous && 'kind' in previous && 'kind' in input && input.kind !== previous.kind) invalid('不能把资料转换成收藏链接，请单独创建');
    const at = this.timestamp(), id = previous?.id ?? `r${kind}_${randomUUID()}`;
    const entity = { ...input, id, ownerUserId: owner, version: previous ? previous.version + 1 : 1, createdAt: previous?.createdAt ?? at, updatedAt: at };
    const folderId = 'kind' in input ? input.folderId : null;
    const sort = 'kind' in input ? at : input.achievedOn;
    if (previous) {
      if (!this.db.execute('UPDATE resource_records SET title=?,category=?,folder_id=?,sort_date=?,version=?,updated_at=?,dto=? WHERE id=? AND owner_id=? AND version=?', input.title, input.category, folderId, sort, entity.version, at, JSON.stringify(entity), id, owner, previous.version)) throw new ApiError('VERSION_CONFLICT');
    } else this.db.execute('INSERT INTO resource_records VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, owner, kind, folderId, input.title, input.category, sort, entity.version, at, at, JSON.stringify(entity));
    this.images.replaceReferences(owner, id, input.imageIds);
    if (kind === 'achievement') {
      this.db.execute('DELETE FROM resource_achievement_refs WHERE achievement_id=?', id);
      for (const resourceId of (input as AchievementInput).resourceIds) this.db.execute('INSERT INTO resource_achievement_refs VALUES (?,?)', id, resourceId);
    }
    this.event(entity, kind === 'achievement' ? 'achievement' : 'resource', previous ? 'updated' : 'created'); return entity as ArchiveRecord;
  }
  createResource(owner: string, raw: unknown): PersonalResource { const input = resourceParse(resourceCreateSchema, raw); return this.db.withTransaction(() => this.save(owner, input) as PersonalResource); }
  updateResource(owner: string, id: string, raw: unknown): PersonalResource {
    const { expectedVersion, ...input } = resourceParse(resourcePatchSchema, raw);
    return this.db.withTransaction(() => { const previous = this.getResource(owner, id); if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT'); return this.save(owner, input, previous) as PersonalResource; });
  }
  createAchievement(owner: string, raw: unknown): PersonalAchievement { const input = resourceParse(achievementCreateSchema, raw); return this.db.withTransaction(() => this.save(owner, input) as PersonalAchievement); }
  updateAchievement(owner: string, id: string, raw: unknown): PersonalAchievement {
    const { expectedVersion, ...input } = resourceParse(achievementPatchSchema, raw);
    return this.db.withTransaction(() => { const previous = this.getAchievement(owner, id); if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT'); return this.save(owner, input, previous) as PersonalAchievement; });
  }
  deleteRecord(owner: string, id: string, expectedVersion: number, kind: 'resource' | 'achievement') {
    return this.db.withTransaction(() => {
      const previous = this.record(owner, id, kind); if (previous.version !== expectedVersion) throw new ApiError('VERSION_CONFLICT');
      if (this.db.queryOne('SELECT resource_id FROM resource_achievement_refs WHERE resource_id=?', id)) throw new ApiError('VERSION_CONFLICT', { message: '这份资料已关联成果，请先在成果编辑中取消关联。原文件不会被删除。' });
      this.images.replaceReferences(owner, id, []);
      this.db.execute('DELETE FROM resource_records WHERE id=? AND owner_id=? AND version=?', id, owner, expectedVersion);
      this.event({ ...previous, version: expectedVersion + 1 }, kind, 'deleted'); return { id, deleted: true as const, version: expectedVersion + 1 };
    });
  }
  private cursor(owner: string, scope: unknown, date: string, id: string): string {
    const payload = Buffer.from(JSON.stringify({ owner, scope: digest(scope), date, id, expires: this.now() + 86400000 })).toString('base64url');
    return `${payload}.${createHmac('sha256', config.jwt.accessSecret).update(`resources:${payload}`).digest('base64url')}`;
  }
  private position(owner: string, scope: unknown, cursor?: string): { date: string; id: string } | null {
    if (!cursor) return null;
    try {
      const [payload = '', signature = ''] = cursor.split('.');
      const expected = createHmac('sha256', config.jwt.accessSecret).update(`resources:${payload}`).digest(); const actual = Buffer.from(signature, 'base64url');
      if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) throw new Error('signature');
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { owner: string; scope: string; date: string; id: string; expires: number };
      if (data.owner !== owner || data.scope !== digest(scope) || !Number.isFinite(data.expires) || data.expires <= this.now() || typeof data.date !== 'string' || typeof data.id !== 'string') throw new Error('scope');
      return data;
    } catch { throw new ApiError('CURSOR_EXPIRED', { message: '列表游标已失效，请重新载入' }); }
  }
  private page<T>(owner: string, filter: ResourceFilter | AchievementFilter, kind: 'resource' | 'achievement'): ResourcePageData<T> {
    const { cursor, ...scope } = filter, position = this.position(owner, [kind, scope], cursor);
    const clauses = ['owner_id=?'], args: SQLInputValue[] = [owner];
    if (kind === 'achievement') clauses.push("kind='achievement'");
    else { const resourceFilter = filter as ResourceFilter; if (resourceFilter.kind === 'all') clauses.push("kind IN ('file','link')"); else { clauses.push('kind=?'); args.push(resourceFilter.kind); }
      if (resourceFilter.folderId === 'root') clauses.push('folder_id IS NULL');
      else if (resourceFilter.folderId) { this.folder(owner, resourceFilter.folderId); clauses.push('folder_id=?'); args.push(resourceFilter.folderId); }
      if (resourceFilter.fileType) { clauses.push("json_extract(dto,'$.fileType')=?"); args.push(resourceFilter.fileType); }
    }
    if (filter.category) { clauses.push('category=?'); args.push(filter.category); }
    if (filter.tag) { clauses.push("EXISTS(SELECT 1 FROM json_each(json_extract(dto,'$.tags')) WHERE value=?)"); args.push(filter.tag); }
    if (filter.q) { clauses.push("instr(lower(title||' '||category||' '||COALESCE(json_extract(dto,'$.description'),'')||' '||COALESCE(json_extract(dto,'$.localPath'),'')||' '||COALESCE(json_extract(dto,'$.siteName'),'')||' '||COALESCE(json_extract(dto,'$.sourceUrl'),'')||' '||COALESCE(json_extract(dto,'$.award'),'')||' '||COALESCE(json_extract(dto,'$.issuer'),'')||' '||COALESCE(json_extract(dto,'$.role'),'')||' '||COALESCE(json_extract(dto,'$.referenceCode'),'')||' '||COALESCE(json_extract(dto,'$.tags'),'')),lower(?))>0"); args.push(filter.q); }
    if (position) { clauses.push('(sort_date<? OR (sort_date=? AND id<?))'); args.push(position.date, position.date, position.id); }
    const rows = this.rows<{ dto: string; id: string; sort_date: string }>(`SELECT dto,id,sort_date FROM resource_records WHERE ${clauses.join(' AND ')} ORDER BY sort_date DESC,id DESC LIMIT ?`, ...args, filter.limit + 1);
    const hasMore = rows.length > filter.limit, selected = rows.slice(0, filter.limit), last = selected.at(-1);
    return { items: selected.map(row => normalizeRecord(kind, decode<unknown>(row.dto)) as T), hasMore, nextCursor: hasMore && last ? this.cursor(owner, [kind, scope], last.sort_date, last.id) : null };
  }
  listResources(owner: string, raw: unknown): ResourcePageData<PersonalResource> { return this.page(owner, resourceParse(resourceFilterSchema, raw), 'resource'); }
  listAchievements(owner: string, raw: unknown): ResourcePageData<PersonalAchievement> { return this.page(owner, resourceParse(achievementFilterSchema, raw), 'achievement'); }
  workspace(owner: string): ResourceWorkspace {
    const grouped = this.rows<{ kind: RecordKind; total: number }>('SELECT kind,COUNT(*) AS total FROM resource_records WHERE owner_id=? GROUP BY kind', owner);
    const count = (kind: RecordKind) => grouped.find(row => row.kind === kind)?.total ?? 0;
    const distinct = (field: 'category' | 'fileType', kind: RecordKind) => this.rows<{ value: string }>(`SELECT DISTINCT json_extract(dto,'$.${field}') AS value FROM resource_records WHERE owner_id=? AND kind=? ORDER BY value`, owner, kind).map(row => row.value);
    const tagsFor = (kind: RecordKind) => this.rows<{ value: string }>("SELECT DISTINCT j.value FROM resource_records r,json_each(json_extract(r.dto,'$.tags')) j WHERE r.owner_id=? AND r.kind=? ORDER BY j.value", owner, kind).map(row => row.value);
    const categories = new Map<string, AchievementKind>();
    for (const row of this.rows<{ name: string; kind: AchievementKind | null }>("SELECT category AS name,json_extract(dto,'$.achievementKind') AS kind FROM resource_records WHERE owner_id=? AND kind='achievement' ORDER BY updated_at DESC,id DESC", owner)) {
      if (!categories.has(row.name)) categories.set(row.name, row.kind ?? inferAchievementKind(row.name));
    }
    const directories = this.rows<{ path: string }>("SELECT json_extract(dto,'$.localPath') AS path FROM resource_records WHERE owner_id=? AND kind='file' ORDER BY updated_at DESC,id DESC LIMIT 200", owner).map(row => resourcePathDirectory(row.path));
    return { folders: this.folders(owner), fileCount: count('file'), linkCount: count('link'), achievementCount: count('achievement'),
      volunteerMinutes: this.db.queryOne<{ total: number }>("SELECT COALESCE(SUM(json_extract(dto,'$.volunteerMinutes')),0) AS total FROM resource_records WHERE owner_id=? AND kind='achievement' AND (json_extract(dto,'$.achievementKind')='volunteer' OR (json_extract(dto,'$.achievementKind') IS NULL AND category='志愿服务'))", owner)?.total ?? 0,
      categories: { file: distinct('category', 'file'), link: distinct('category', 'link'), achievement: distinct('category', 'achievement') },
      achievementCategories: [...categories].map(([name, achievementKind]) => ({ name, achievementKind })),
      localDirectories: [...new Set(directories.filter(Boolean))].slice(0, 20),
      tagsByKind: { file: tagsFor('file'), link: tagsFor('link'), achievement: tagsFor('achievement') },
      tags: this.rows<{ value: string }>("SELECT DISTINCT j.value FROM resource_records r,json_each(json_extract(r.dto,'$.tags')) j WHERE r.owner_id=? ORDER BY j.value", owner).map(row => row.value), fileTypes: distinct('fileType', 'file') };
  }
}

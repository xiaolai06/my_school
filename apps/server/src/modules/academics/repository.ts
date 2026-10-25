import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { z, type ZodType } from '@orulink/shared';
import type { DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
export const academicId = (prefix: string) => `${prefix}_${randomUUID()}`;
export const academicNow = () => new Date().toISOString();
export type AcademicJson = string | number | boolean | null | AcademicJson[] | { [key: string]: AcademicJson };
const jsonSchema: ZodType<AcademicJson> = z.lazy(() => z.union([z.string(),z.number().finite(),z.boolean(),z.null(),z.array(jsonSchema),z.record(jsonSchema)]));
export function parseAcademicJson(input: string): AcademicJson {
  try { return jsonSchema.parse(JSON.parse(input)); }
  catch { throw new ApiError('INTERNAL_ERROR', { status: 500, message: '存储记录无效，已停止处理' }); }
}
export function academicDigest(value: unknown): string {
  const canonical = (input: unknown): string => {
    if (Array.isArray(input)) return `[${input.map(canonical).join(',')}]`;
    if (input && typeof input === 'object') return `{${Object.entries(input).filter(([,value]) => value !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([key,item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
    return JSON.stringify(input) ?? 'null';
  };
  return createHash('sha256').update(canonical(value)).digest('hex');
}
const rowSchema = z.object({ id:z.string(),kind:z.string(),owner_user_id:z.string(),parent_id:z.string().nullable(),project_id:z.string().nullable(),course_id:z.string().nullable(),organization_id:z.string().nullable(),target_user_id:z.string().nullable(),version:z.number().int().positive(),deleted_at:z.string().nullable(),created_at:z.string(),dto:z.string() });
export type AcademicRow = z.infer<typeof rowSchema>;
const fixedPredicates = new Set(['owner_user_id=?','target_user_id=?','parent_id=?','project_id=?','course_id=?','organization_id=?','owner_user_id=? OR target_user_id=?','(owner_user_id=? AND target_user_id=?) OR (owner_user_id=? AND target_user_id=?)','owner_user_id=? OR id IN (SELECT project_id FROM academic_project_members WHERE user_id=?)']);
function safePredicate(value: string): string {
  if (fixedPredicates.has(value) || /^owner_user_id=\?(?: OR (?:project_id|organization_id) IN \(\?(?:,\?)*\))*$/.test(value)) return value;
  throw new ApiError('INTERNAL_ERROR', { status:500, message:'查询结构不在允许列表中' });
}
export class AcademicRepository {
  constructor(readonly db: DatabaseAccess) {
    db.withTransaction(() => {
      let sql: string;
      try { sql = readFileSync(new URL('../../db/academics.sql', import.meta.url), 'utf8'); }
      catch { throw new Error('Missing academics.sql; build must copy the additive migration'); }
      db.getDb().exec(sql);
      db.execute('INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES (?,?)', 'academics-1', academicNow());
    });
  }
  row(kind: string, id: string, deleted = false): AcademicRow | undefined {
    const row = this.db.queryOne<Record<string,unknown>>(deleted ? 'SELECT * FROM academic_records WHERE kind=? AND id=?' : 'SELECT * FROM academic_records WHERE kind=? AND id=? AND deleted_at IS NULL',kind,id);
    return row ? rowSchema.parse(row) : undefined;
  }
  rows(kind: string, where: string, ...values: (string | number | null)[]): AcademicRow[] {
    const predicate = safePredicate(where);
    // SAFETY: predicate permits fixed SQL structure/placeholders only. All user values are bound parameters.
    const rows = this.db.getDb().prepare('SELECT * FROM academic_records WHERE kind=? AND deleted_at IS NULL AND (' + predicate + ') ORDER BY created_at DESC,id DESC LIMIT 10001').all(kind,...values);
    if (rows.length > 10000) throw new ApiError('VALIDATION_FAILED', { status: 422, message: '该授权范围记录超过当前读取上限，请缩小范围；不会截断为不完整统计' });
    return rows.map(row => rowSchema.parse(row));
  }
  dto<T>(row: AcademicRow): T {
    // SAFETY: persisted JSON is parsed here; the service validates entity kind with its shared DTO schema before returning it.
    return parseAcademicJson(row.dto) as T;
  }
  insert(kind: string, dto: { id: string; version: number; createdAt: string }, owner: string, refs: Partial<Pick<AcademicRow,'parent_id'|'project_id'|'course_id'|'organization_id'|'target_user_id'>> = {}) {
    this.db.execute('INSERT INTO academic_records(id,kind,owner_user_id,parent_id,project_id,course_id,organization_id,target_user_id,version,created_at,dto) VALUES (?,?,?,?,?,?,?,?,?,?,?)',dto.id,kind,owner,refs.parent_id ?? null,refs.project_id ?? null,refs.course_id ?? null,refs.organization_id ?? null,refs.target_user_id ?? null,dto.version,dto.createdAt,JSON.stringify(dto));
  }
  update(row: AcademicRow, dto: { id: string; version: number }, refs: Partial<AcademicRow> = {}): boolean {
    return this.db.execute('UPDATE academic_records SET version=?,dto=?,parent_id=?,project_id=?,course_id=?,organization_id=?,target_user_id=? WHERE id=? AND version=? AND deleted_at IS NULL',dto.version,JSON.stringify(dto),refs.parent_id === undefined ? row.parent_id : refs.parent_id,refs.project_id === undefined ? row.project_id : refs.project_id,refs.course_id === undefined ? row.course_id : refs.course_id,refs.organization_id === undefined ? row.organization_id : refs.organization_id,refs.target_user_id ?? row.target_user_id,row.id,row.version) === 1;
  }
  remove(row: AcademicRow) { this.db.execute('UPDATE academic_records SET deleted_at=?,version=version+1 WHERE id=? AND version=?',academicNow(),row.id,row.version); }
  event(userIds: string[], kind: string, id: string, version: number, change = 'updated') {
    const at = academicNow();
    for (const userId of new Set(userIds)) this.db.execute('INSERT INTO academic_outbox(user_id,event,created_at) VALUES (?,?,?)',userId,JSON.stringify({contractVersion:1,eventId:academicId('event'),type:`${kind}.${change}`,occurredAt:at,resource:{type:kind,id,version},change}),at);
  }
}

/** Explicit, additive LOCAL showcase import. No accounts, contacts, memberships, sessions or .env are created/read. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { academicDate, academicMonday, academicLocalParts, academicUtc, addAcademicDays, courseCreate, projectCreate, taskCreate, termCreate, z } from '@orulink/shared';
import { academicDigest } from '../apps/server/src/modules/academics/repository.ts';

const operation = 'local.academic-showcase.v1', key = 'academic_showcase_v1';
function parseJson(input, label) { try { return JSON.parse(input); } catch { throw new Error(`${label}JSON无效，已停止处理`); } }
const manifestSchema=z.object({version:z.literal(1),referenceDate:academicDate,termId:z.string().min(1),counts:z.object({terms:z.number().int().nonnegative(),courses:z.number().int().nonnegative(),rules:z.number().int().nonnegative(),projects:z.number().int().nonnegative(),tasks:z.number().int().nonnegative()}).strict(),records:z.array(z.object({kind:z.enum(['term','course','rule','project','task']),id:z.string().min(1),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).max(200)}).strict();
const readManifest=input=>manifestSchema.parse(parseJson(input,'示例导入清单'));
export const loadAcademicShowcase = () => parseJson(readFileSync(new URL('./fixtures/academic-showcase.json', import.meta.url), 'utf8'),'示例');
const dayOffset = z.number().int().min(0).max(60);
function definitions(fixtures, referenceDate) {
  if (fixtures.version !== 1 || !Array.isArray(fixtures.courses) || !Array.isArray(fixtures.projects) || !Array.isArray(fixtures.tasks) || fixtures.courses.length > 10 || fixtures.projects.length > 10 || fixtures.tasks.length > 50) throw new Error('示例清单结构或版本无效');
  const startsOn = academicMonday(addAcademicDays(referenceDate, -21));
  const term = termCreate.parse({ name: `【示例】${referenceDate.slice(0,4)} 校园学习学期`, startsOn, endsOn: addAcademicDays(startsOn,111), teachingWeekStart: startsOn, timezone: 'Asia/Shanghai' });
  const seen = new Set();
  const unique = value => { if (typeof value !== 'string' || !value || seen.has(value)) throw new Error('示例关联键无效或重复'); seen.add(value); return value; };
  const courses = fixtures.courses.map(value => ({ key: unique(value.key), body: courseCreate.parse({ termId: 'showcase_term', name: `【示例】${value.name}`, teacherNote: value.teacherNote, location: value.location, color: value.color, rules: value.rules.map(rule => ({ ...rule, startWeek: 1, endWeek: 16, location: '' })) }) }));
  if (courses.some(value => !value.body.teacherNote || !value.body.location)) throw new Error('示例课程也必须有老师与地点');
  const courseKeys = new Set(courses.map(value => value.key));
  const projects = fixtures.projects.map(value => { if (!courseKeys.has(value.course)) throw new Error('示例项目关联了不存在的课程'); return { key: unique(value.key), course: value.course, body: projectCreate.parse({ name: `【示例】${value.name}`, description: `示例数据，仅用于界面预览，不是学校实际安排。\n\n${value.description}`, tags: ['示例数据', ...value.tags], dueAt: academicUtc(addAcademicDays(referenceDate,dayOffset.parse(value.dueDays)), '20:00', 'Asia/Shanghai'), scope: { kind: 'personal', organizationId: null }, memberIds: [], courseId: value.course }) }; });
  const projectKeys = new Set(projects.map(value => value.key)), taskKeys = new Set();
  const tasks = fixtures.tasks.map(value => {
    const taskKey = unique(value.key);
    if (value.course && !courseKeys.has(value.course) || value.project && !projectKeys.has(value.project) || value.parent && !taskKeys.has(value.parent)) throw new Error('示例任务的关联不存在或父任务未在前面定义');
    const status = z.enum(['open','in_progress','done']).parse(value.status); taskKeys.add(taskKey);
    const body = taskCreate.parse({ title: `【示例】${value.title}`, description: `示例学习安排。\n\n${value.description}`, kind: value.kind, dueAt: academicUtc(addAcademicDays(referenceDate,dayOffset.parse(value.dueDays)), value.dueTime ?? '20:00', 'Asia/Shanghai'), plannedDate: addAcademicDays(referenceDate,dayOffset.parse(value.plannedDays)), priority: value.priority, scope: { kind:'personal', organizationId:null }, requiresReview: false });
    return { key: taskKey, course: value.course, project: value.project, parent: value.parent, status, body };
  });
  return { term, courses, projects, tasks };
}
const manifestRow = (service, owner) => service.db.queryOne('SELECT digest,response FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?',owner,operation,'',key);
function storedDigest(service,owner,kind,id) { service.get(kind,id,owner); const row=service.repo.row(kind,id),value=parseJson(row.dto,'示例记录'); if(value.version!==row.version)throw new Error('示例记录版本损坏，停止处理'); return academicDigest(value); }

export function seedAcademicShowcase(service, owner, options = {}) {
  if (!service.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'", owner)) throw new Error('请指定一个已存在的有效本地账号，不会新建示例账号');
  const fixtures = options.fixtures ?? loadAcademicShowcase(), digest = academicDigest(fixtures);
  const old = manifestRow(service,owner);
  if (old) {
    if (old.digest !== digest) throw new Error('这个账号已导入另一版本示例，停止重复写入；不会覆盖已修改的课程');
    const manifest=readManifest(old.response); return { created: 0, skipped: manifest.records.length, manifest };
  }
  const referenceDate = academicDate.parse(options.referenceDate ?? academicLocalParts(new Date()).date);
  const plan = definitions(fixtures,referenceDate); // Validate all field schemas/references before the first business write.
  return service.db.withTransaction(() => {
    // Recheck after the writer lock, so two CLI runs cannot import the same set twice.
    const concurrent = manifestRow(service,owner);
    if (concurrent) { if (concurrent.digest!==digest) throw new Error('示例版本冲突'); const manifest=readManifest(concurrent.response); return {created:0,skipped:manifest.records.length,manifest}; }
    const create = (kind,body) => service.create(kind,owner,service.normalize(kind,body));
    const term = create('term',plan.term), courses = new Map(), projects = new Map(), tasks = new Map();
    for (const item of plan.courses) courses.set(item.key,create('course',{ ...item.body, termId:term.id }));
    for (const item of plan.projects) projects.set(item.key,create('project',{ ...item.body, courseId:courses.get(item.course).id, memberIds:[owner] }));
    for (const item of plan.tasks) {
      const project = projects.get(item.project), parent = tasks.get(item.parent);
      const courseId = parent?.courseId ?? project?.courseId ?? courses.get(item.course)?.id ?? null;
      const projectId = parent?.projectId ?? project?.id ?? null;
      let source = { kind:'manual',id:null };
      if (parent) source = {kind:'task',id:parent.id};
      else if (project) source = {kind:'project',id:project.id};
      else if (courseId) source = {kind:'course',id:courseId};
      let task = create('task',{...item.body,courseId,projectId,source,assigneeId:owner});
      if (item.status==='in_progress') task=service.transition(task.id,owner,'start',task.version);
      if (item.status==='done') task=service.transition(task.id,owner,'complete',task.version);
      tasks.set(item.key,task);
    }
    const ids = [{kind:'term',id:term.id},...Array.from(courses.values(),value=>({kind:'course',id:value.id})),...Array.from(projects.values(),value=>({kind:'project',id:value.id})),...Array.from(tasks.values(),value=>({kind:'task',id:value.id}))];
    for (const course of courses.values()) for (const rule of service.list('rule',owner,{courseId:course.id})) ids.push({kind:'rule',id:rule.id});
    const records = ids.map(value=>({ ...value, digest:storedDigest(service,owner,value.kind,value.id) }));
    const manifest={version:1,referenceDate,termId:term.id,counts:{terms:1,courses:courses.size,rules:records.filter(value=>value.kind==='rule').length,projects:projects.size,tasks:tasks.size},records};
    service.db.execute('INSERT INTO academic_idempotency VALUES (?,?,?,?,?,?,?)',owner,operation,'',key,digest,JSON.stringify(manifest),new Date().toISOString());
    return {created:records.length,skipped:0,manifest};
  });
}

/** Only removes this manifest's unchanged records; changed records or new dependencies abort the ENTIRE cleanup. */
export function removeAcademicShowcase(service,owner) {
  return service.db.withTransaction(() => {
    const row=manifestRow(service,owner); if(!row)return {removed:0}; const manifest=readManifest(row.response);
    for (const record of manifest.records) { const current=service.repo.row(record.kind,record.id); if(current && (current.owner_user_id!==owner || storedDigest(service,owner,record.kind,record.id)!==record.digest)) throw new Error('示例中已有用户修改，停止整体清理；请手动处理，不会删除修改后的记录'); }
    let removed=0;
    for (const kind of ['task','project','course','term']) for (const record of [...manifest.records].reverse().filter(value=>value.kind===kind)) { const current=service.repo.row(kind,record.id); if(!current)continue; service.remove(kind,record.id,owner,current.version); removed++; }
    service.db.execute('DELETE FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?',owner,operation,'',key);
    return {removed};
  });
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV==='production') throw new Error('示例注入只允许本地开发库');
  const value = flag => { const index=process.argv.indexOf(flag); return index<0?null:process.argv[index+1]; };
  const owner=value('--owner'), file=value('--database');
  if (!owner || !file || !existsSync(resolve(file))) throw new Error('Usage: node --import tsx scripts/seed-academic-showcase.mjs --owner EXISTING_USER_ID --database EXISTING_LOCAL_SQLITE [--remove]');
  if(resolve(file)!==fileURLToPath(new URL('../apps/server/data/orulink.sqlite',import.meta.url)))throw new Error('CLI仅允许本工程已存在的本地开发库，不允许生产路径或第二数据库');
  Object.assign(process.env,{NODE_ENV:'test',DATABASE_FILE:':memory:',JWT_ACCESS_SECRET:'showcase-local-only-unused-access-key',JWT_REFRESH_SECRET:'showcase-local-only-unused-refresh-key'});
  const [{createDatabaseAccess},{AcademicService}]=await Promise.all([import('../apps/server/src/db/index.ts'),import('../apps/server/src/modules/academics/service.ts')]);
  const db=new DatabaseSync(resolve(file));
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    const service=new AcademicService(createDatabaseAccess(db));
    const result=process.argv.includes('--remove')?removeAcademicShowcase(service,owner):seedAcademicShowcase(service,owner);
    console.log(JSON.stringify({created:result.created,skipped:result.skipped,removed:result.removed,referenceDate:result.manifest?.referenceDate,counts:result.manifest?.counts}));
  } finally { db.close(); }
}

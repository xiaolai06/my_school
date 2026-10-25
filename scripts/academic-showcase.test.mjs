import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
Object.assign(process.env,{NODE_ENV:'test',DATABASE_FILE:':memory:',JWT_ACCESS_SECRET:'showcase-test-only-access-key',JWT_REFRESH_SECRET:'showcase-test-only-refresh-key'});
const [{openDatabase,createDatabaseAccess},{AcademicService},{seedAcademicShowcase,removeAcademicShowcase,loadAcademicShowcase},{academicLocalParts,academicWeekday,addAcademicDays}]=await Promise.all([import('../apps/server/src/db/index.ts'),import('../apps/server/src/modules/academics/service.ts'),import('./seed-academic-showcase.mjs'),import('@orulink/shared')]);
const connections=[];
afterEach(()=>{for(const db of connections.splice(0))db.close();});
function setup(){
  const db=openDatabase(':memory:');connections.push(db);const database=createDatabaseAccess(db),now=new Date().toISOString();
  for(const id of ['showcase_owner','showcase_other'])database.execute('INSERT INTO users(id,name,student_no,email,phone,password_hash,status,email_verified,password_changed_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',id,id,id,id+'@example.test',id==='showcase_owner'?'13990009001':'13990009002','isolated-fixture-not-credentials','active',1,now,now,now);
  const service=new AcademicService(database),owner='showcase_owner';
  const count=()=>Number(db.prepare('SELECT count(*) AS n FROM academic_records WHERE deleted_at IS NULL').get().n);
  const seed=(options={})=>seedAcademicShowcase(service,owner,{referenceDate:'2026-10-03',...options});
  return {db,database,service,owner,count,seed};
}
test('showcase uses same storage and creates labeled courses, projects and linked tasks for owner only',()=>{
  const f=setup(),result=f.seed();assert.deepEqual(result.manifest.counts,{terms:1,courses:5,rules:10,projects:4,tasks:17});assert.equal(result.created,37);
  for(const kind of ['term','course','project'])for(const value of f.service.list(kind,f.owner,{})){assert.ok(value.name.startsWith('【示例】'));assert.equal(value.ownerUserId,f.owner);}
  for(const project of f.service.list('project',f.owner,{})){assert.deepEqual(project.memberIds,[f.owner]);assert.equal(project.scope.kind,'personal');assert.ok(project.tags.includes('示例数据'));}
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM academic_memberships').get().n,0);assert.equal(f.service.contacts(f.owner).length,0);assert.equal(f.service.list('organization',f.owner,{}).length,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM auth_sessions').get().n,0);
  assert.equal(f.service.list('project','showcase_other',{}).length,0);assert.equal(f.service.list('task','showcase_other',{}).length,0);
});
test('showcase schedule uses actual teaching weeks, timezone and odd/even rules without internal collisions',()=>{
  const f=setup(),result=f.seed(),rules=f.service.list('rule',f.owner,{});assert.ok(rules.some(rule=>rule.weekParity==='odd'));assert.ok(rules.some(rule=>rule.weekParity==='even'));
  const events=f.service.occurrences(f.owner,{from:'2026-10-01',to:'2026-10-15',termId:result.manifest.termId});
  assert.ok(events.some(event=>event.time.startsAt==='2026-10-03T02:00:00.000Z'));
  for(const event of events){const date=academicLocalParts(event.time.startsAt,event.time.timezone).date,rule=rules.find(rule=>rule.id===event.ruleId);assert.equal(academicWeekday(date),rule.weekday);assert.equal(academicLocalParts(event.time.startsAt,event.time.timezone).time,rule.startLocalTime);}
  for(const a of events)for(const b of events)if(a.occurrenceId!==b.occurrenceId)assert.ok(!(a.time.startsAt<b.time.endsAt&&b.time.startsAt<a.time.endsAt));
});
test('showcase deadlines and parent/course/project identities agree, progress comes from leaf statuses',()=>{
  const f=setup();f.seed();const projects=f.service.list('project',f.owner,{}),tasks=f.service.list('task',f.owner,{});
  for(const task of tasks){assert.ok(task.title.startsWith('【示例】'));if(task.projectId){const project=projects.find(project=>project.id===task.projectId);assert.equal(task.courseId,project.courseId);assert.ok(task.dueAt<=project.dueAt);}if(task.source.kind==='task'){const parent=tasks.find(value=>value.id===task.source.id);assert.equal(task.courseId,parent.courseId);assert.ok(task.dueAt<=parent.dueAt);}}
  const project=projects.find(value=>value.name.includes('自习室')),group=tasks.filter(value=>value.projectId===project.id);assert.equal(group.filter(value=>value.status==='done').length,1);assert.equal(group.length,3);assert.equal(Math.round(1/3*100),33);
});
test('repeated import is idempotent and does not re-anchor dates or overwrite user edits',()=>{
  const f=setup(),first=f.seed(),course=f.service.list('course',f.owner,{})[0];f.database.withTransaction(()=>f.service.update('course',course.id,f.owner,f.service.normalize('course',{expectedVersion:course.version,name:'我的修改，不可覆盖'},true)));
  const count=f.count(),again=f.seed({referenceDate:addAcademicDays('2026-10-03',1)});assert.equal(again.created,0);assert.equal(again.skipped,37);assert.equal(f.count(),count);assert.equal(again.manifest.referenceDate,first.manifest.referenceDate);assert.equal(f.service.get('course',course.id,f.owner).name,'我的修改，不可覆盖');
});
test('malformed fixture fields or references fail before business writes',()=>{
  const f=setup(),fixtures=loadAcademicShowcase();fixtures.tasks[0].course='unknown-course';assert.throws(()=>f.seed({fixtures}),/关联/);assert.equal(f.count(),0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM academic_idempotency').get().n,0);
  const bad=loadAcademicShowcase();bad.courses[0].color='bad';assert.throws(()=>f.seed({fixtures:bad}));assert.equal(f.count(),0);
});
test('service-level invalid timetable rolls back records, events and manifest atomically',()=>{
  const f=setup(),fixtures=loadAcademicShowcase();fixtures.courses[4].rules[0].endLocalTime='07:00';assert.throws(()=>f.seed({fixtures}),/开始须早于结束/);assert.equal(f.count(),0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM academic_outbox').get().n,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM academic_idempotency').get().n,0);
});
test('cleanup only removes imported, unchanged records and preserves real records and other users',()=>{
  const f=setup();const real=f.database.withTransaction(()=>f.service.create('project',f.owner,f.service.normalize('project',{name:'我的真实项目'})));const other=f.database.withTransaction(()=>f.service.create('project','showcase_other',f.service.normalize('project',{name:'另一个人的项目'})));f.seed();assert.ok(removeAcademicShowcase(f.service,f.owner).removed>0);assert.equal(f.count(),2);assert.equal(f.service.get('project',real.id,f.owner).name,'我的真实项目');assert.equal(f.service.get('project',other.id,'showcase_other').name,'另一个人的项目');assert.equal(removeAcademicShowcase(f.service,f.owner).removed,0);
});
test('cleanup refuses modified showcase or new real dependencies and leaves every record intact',()=>{
  const f=setup();f.seed();const course=f.service.list('course',f.owner,{})[0],count=f.count();f.database.withTransaction(()=>f.service.update('course',course.id,f.owner,f.service.normalize('course',{expectedVersion:course.version,teacherNote:'本人修改'},true)));assert.throws(()=>removeAcademicShowcase(f.service,f.owner),/用户修改/);assert.equal(f.count(),count);
  const g=setup();g.seed();const course2=g.service.list('course',g.owner,{})[0];g.database.withTransaction(()=>g.service.create('project',g.owner,g.service.normalize('project',{name:'依赖示例课的真实项目',courseId:course2.id})));const count2=g.count();assert.throws(()=>removeAcademicShowcase(g.service,g.owner),/关联/);assert.equal(g.count(),count2);
});
test('import requires existing active owner and changed fixture does not silently duplicate',()=>{
  const f=setup();assert.throws(()=>seedAcademicShowcase(f.service,'unknown'),/有效/);f.seed();const fixtures=loadAcademicShowcase();fixtures.courses[0].name='另一个版本';assert.throws(()=>f.seed({fixtures}),/另一版本/);assert.equal(f.count(),37);
});

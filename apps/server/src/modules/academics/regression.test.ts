import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import express from 'express';
import { academicUtc, type Course, type Project, type Task } from '@orulink/shared';
import { authFixture } from '../../test-support/auth.js';
import { issueTokens } from '../../lib/jwt.js';
import { ApiError } from '../../lib/http.js';
import { AcademicService, AcademicError, type AcademicKind } from './service.js';
import { academicId, parseAcademicJson } from './repository.js';
import { createAcademicRouter } from './routes.js';
function setup(t: TestContext) {
  const f = authFixture(t), user = f.seedUser(), service = new AcademicService(f.database);
  const token = issueTokens({id:user.id,studentNo:user.student_no,email:user.email});
  f.repository.insertRefreshToken({userId:user.id,sessionId:token.sessionId,jti:token.refreshJti,token:token.refreshToken,expiresAt:new Date(token.refreshExpiresAt),ipAddress:null,userAgent:null});
  const actor = service.actor(`Bearer ${token.accessToken}`);
  const create = <T,>(kind:AcademicKind,body:unknown,parent='') => {const input=service.normalize(kind,body);return service.mutate(actor,`${kind}.create`,kind,parent,input,academicId('key'),()=>service.create(kind,user.id,input,parent)) as T;};
  return {...f,user,service,token,actor,create};
}
const code = (name:string) => (error:unknown) => error instanceof AcademicError && error.code===name;
describe('课程、项目和统一任务：边界回归',()=>{
  it('项目和子任务截止一致，缩短项目截止不会隐藏晚到任务',t=>{
    const f=setup(t), project=f.create<Project>('project',{name:'期限项目',dueAt:'2026-10-10T10:00:00Z'});
    assert.throws(()=>f.create('task',{title:'太晚',kind:'project_task',projectId:project.id,dueAt:'2026-10-11T10:00:00Z'}),code('VALIDATION_FAILED'));
    f.create<Task>('task',{title:'正常',kind:'project_task',projectId:project.id,dueAt:'2026-10-09T10:00:00Z'});
    const input=f.service.normalize('project',{expectedVersion:project.version,dueAt:'2026-10-08T10:00:00Z'},true);
    assert.throws(()=>f.database.withTransaction(()=>f.service.update('project',project.id,f.user.id,input)),code('RESOURCE_BUSY'));
  });
  it('数据库JSON损坏被阻止，实体类型在读取边界校验',t=>{
    const f=setup(t), project=f.create<Project>('project',{name:'校验项目'});
    assert.throws(()=>parseAcademicJson('{broken'),error=>error instanceof ApiError&&error.code==='INTERNAL_ERROR');
    f.database.execute('UPDATE academic_records SET dto=? WHERE id=?',JSON.stringify({id:project.id,ownerUserId:f.user.id}),project.id);
    assert.throws(()=>f.service.get('project',project.id,f.user.id));
  });
  it('查询结构有允许列表，不把用户文本拼入SQL',t=>{
    const f=setup(t);assert.throws(()=>f.service.repo.rows('project','1=1; DROP TABLE users'),error=>error instanceof ApiError);
    assert.equal(f.service.repo.rows('project','owner_user_id=?',"' OR 1=1 --").length,0);
    assert.ok(f.database.queryOne('SELECT id FROM users WHERE id=?',f.user.id));
  });
  it('本地夏令时不存在或重复的时刻明确拒绝',()=>{
    assert.throws(()=>academicUtc('2026-03-08','02:30','America/New_York'));
    assert.throws(()=>academicUtc('2026-11-01','01:30','America/New_York'));
    assert.equal(academicUtc('2026-10-03','08:00','Asia/Shanghai'),'2026-10-03T00:00:00.000Z');
  });
  it('全局规则读取支持真实学期过滤',t=>{
    const f=setup(t), term=f.create<{id:string}>('term',{name:'学期A',startsOn:'2026-09-07',endsOn:'2026-12-27',teachingWeekStart:'2026-09-07',timezone:'Asia/Shanghai'});
    f.create<Course>('course',{termId:term.id,name:'课程',teacherNote:'老师',location:'A301',rules:[{weekday:1,startLocalTime:'08:00',endLocalTime:'09:00',startWeek:1,endWeek:16,weekParity:'all',location:''}]});
    assert.equal(f.service.list('rule',f.user.id,{termId:term.id}).length,1);
    assert.equal(f.service.list('rule',f.user.id,{termId:'unrelated_term'}).length,0);
  });
  it('HTTP幂等重试不会绕过规则的父课程匹配',async t=>{
    const f=setup(t), term=f.create<{id:string}>('term',{name:'学期',startsOn:'2026-09-07',endsOn:'2026-12-27',teachingWeekStart:'2026-09-07',timezone:'Asia/Shanghai'});
    const a=f.create<Course>('course',{termId:term.id,name:'A',teacherNote:'老师',location:'A301',rules:[{weekday:1,startLocalTime:'08:00',endLocalTime:'09:00',startWeek:1,endWeek:16,weekParity:'all',location:''}]});
    const b=f.create<Course>('course',{termId:term.id,name:'B',teacherNote:'老师',location:'B301',rules:[{weekday:2,startLocalTime:'08:00',endLocalTime:'09:00',startWeek:1,endWeek:16,weekParity:'all',location:''}]});
    const rule=f.service.list('rule',f.user.id,{courseId:a.id})[0] as {id:string;version:number};
    const app=express();app.use(express.json());app.use(createAcademicRouter(f.service));const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));t.after(()=>{server.closeAllConnections();server.close();});const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
    const options={method:'PATCH',headers:{Authorization:`Bearer ${f.token.accessToken}`,'Content-Type':'application/json','Idempotency-Key':academicId('key')},body:JSON.stringify({expectedVersion:rule.version,location:'A302'})};
    assert.equal((await fetch(`${base}/api/v1/courses/${a.id}/rules/${rule.id}`,options)).status,200);
    assert.equal((await fetch(`${base}/api/v1/courses/${b.id}/rules/${rule.id}`,options)).status,404);
  });
});

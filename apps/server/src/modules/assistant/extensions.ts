import { randomUUID } from 'node:crypto';
import { z, academicDate, academicLocalParts, academicUtc, addAcademicDays, type Task, type CampusReminder } from '@orulink/shared';
import type { DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import type { ResourceService } from '../resources/service.js';
import type { OrganizationService } from '../organizations/service.js';
import type { AcademicService } from '../academics/service.js';
import { version } from './schema.js';
export const focusStart=z.object({title:z.string().trim().min(1).max(100),durationMinutes:z.number().int().min(1).max(240),taskId:z.string().max(96).nullable().default(null),remindBeforeMinutes:z.number().int().min(0).max(239).default(0)}).strict();
export const recurrenceInput=z.object({title:z.string().trim().min(1).max(200),startDate:academicDate,untilDate:academicDate,time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),weekdays:z.array(z.number().int().min(1).max(7)).min(1).max(7),taskId:z.string().max(96).nullable().default(null)}).strict();
export const informationInput=z.object({title:z.string().trim().min(1).max(200),content:z.string().trim().min(1).max(30000),sourceUrl:z.string().url().max(2000),category:z.string().max(50),date:academicDate,expiresAt:z.string().datetime().nullable().default(null)}).strict();
type RecordValue=Record<string,unknown>;
const at=()=>new Date().toISOString(),id=()=>`ai_${randomUUID()}`;
export class AssistantExtensions {
 constructor(readonly db:DatabaseAccess,readonly academic:AcademicService,readonly resources:ResourceService,readonly organizations:OrganizationService){}
 private rows(table:string,user:string):RecordValue[]{return this.db.getDb().prepare(`SELECT dto FROM ${table} WHERE owner_id=?`).all(user).map(row=>JSON.parse(String(row.dto)) as RecordValue);}
 private save(table:string,user:string,value:RecordValue){this.db.execute(`INSERT INTO ${table}(id,owner_id,dto) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET dto=excluded.dto`,String(value.id),user,JSON.stringify(value));return value;}
 focus(user:string){return this.rows('assistant_focus',user).find(v=>['running','paused'].includes(String(v.state)))??null;}
 focusWrite(user:string,action:string,raw:RecordValue){return this.db.withTransaction(()=>{
  if(action==='start'){const body=focusStart.parse(raw);if(body.remindBeforeMinutes>=body.durationMinutes)throw new ApiError('VALIDATION_FAILED',{message:'结束前提醒须小于专注时长'});if(this.focus(user))throw new ApiError('VERSION_CONFLICT',{message:'已有正在进行的专注会话'});if(body.taskId)this.academic.get('task',body.taskId,user);return this.save('assistant_focus',user,{...body,id:id(),version:1,state:'running',startedAt:at(),resumedAt:at(),elapsedSeconds:0,finishedAt:null});}
  const current=this.focus(user);if(!current||current.id!==raw.id)throw new ApiError('NOT_FOUND');if(current.version!==version.parse(raw.expectedVersion))throw new ApiError('VERSION_CONFLICT');
  const elapsed=Number(current.elapsedSeconds)+(current.state==='running'?Math.max(0,Math.floor((Date.now()-Date.parse(String(current.resumedAt)))/1000)):0);
  if(action==='resume'&&current.state!=='paused')throw new ApiError('VERSION_CONFLICT',{message:'只有暂停的专注可以继续'});
  return this.save('assistant_focus',user,{...current,version:Number(current.version)+1,state:action==='finish'?'finished':action==='resume'?'running':'paused',resumedAt:action==='resume'?at():current.resumedAt,elapsedSeconds:elapsed,finishedAt:action==='finish'?at():null});
 });}
 setText(user:string,resourceId:string,raw:unknown){const body=z.object({expectedResourceVersion:version,text:z.string().min(1).max(48000)}).strict().parse(raw),resource=this.resources.getResource(user,resourceId);if(resource.version!==body.expectedResourceVersion)throw new ApiError('VERSION_CONFLICT');
  this.db.execute('INSERT INTO assistant_resource_text VALUES (?,?,?,?,?,?) ON CONFLICT(resource_id) DO UPDATE SET resource_version=excluded.resource_version,version=assistant_resource_text.version+1,content=excluded.content,updated_at=excluded.updated_at',resourceId,user,resource.version,1,body.text,at());return {resourceId,resourceVersion:resource.version,characters:body.text.length};}
 text(user:string,ids:string[],query:string,summarize=false){const result:RecordValue[]=[];for(const resourceId of ids){const resource=this.resources.getResource(user,resourceId),row=this.db.queryOne<{content:string;resource_version:number;version:number}>('SELECT * FROM assistant_resource_text WHERE resource_id=? AND owner_id=?',resourceId,user);if(!row)continue;if(row.resource_version!==resource.version)throw new ApiError('VERSION_CONFLICT',{message:'资料信息已更新，请重新核对并提供正文'});
   const paragraphs=row.content.split(/\n\s*\n/).map((text,index)=>({text,index:index+1}));for(const p of paragraphs){if(summarize||!query||p.text.toLowerCase().includes(query.toLowerCase()))result.push({resourceId,title:resource.title,resourceVersion:resource.version,extractionVersion:row.version,paragraph:p.index,text:p.text.slice(0,3000)});if(result.length>=12)break;}if(result.length>=12)break;}
  return {items:result,coverage:{complete:false,truncated:true,reason:'仅查询用户提供且版本有效的正文；段落结果最多 12 项，不代表已读取原文件全部内容'}};}
 information(user:string,includeOrganizations=true){const own=this.rows('assistant_information',user).filter(v=>!v.expiresAt||String(v.expiresAt)>at());
  if(this.db.queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='campus_records'"))for(const row of this.db.getDb().prepare("SELECT dto FROM campus_records WHERE owner_id=? AND kind='article' ORDER BY rowid DESC LIMIT 100").all(user)){const article=JSON.parse(String(row.dto));own.push({...article,date:(article.publishedAt??article.updatedAt).slice(0,10),category:'校园订阅',sourceType:'user_subscribed'});}
  if(includeOrganizations)for(const org of this.organizations.organizations(user)){for(const v of this.organizations.announcements(org.id,user))own.push({...v,sourceUrl:`/app/organizations?organization=${encodeURIComponent(org.id)}`,date:v.createdAt.slice(0,10),category:'组织公告',sourceType:'visible_organization'});}return own;}
 addInformation(user:string,raw:unknown){const body=informationInput.parse(raw);return this.save('assistant_information',user,{...body,id:id(),version:1,sourceType:'user_registered',createdAt:at()});}
 schedule(user:string,raw:unknown){const body=recurrenceInput.parse(raw);if(body.untilDate<body.startDate||Date.parse(body.untilDate)-Date.parse(body.startDate)>366*86400000)throw new ApiError('VALIDATION_FAILED',{message:'提醒区间须在一年以内'});if(body.taskId)this.academic.get('task',body.taskId,user);const next=this.next(body,Date.now());if(!next)throw new ApiError('VALIDATION_FAILED',{message:'选定日期内没有未来提醒时间'});const value={...body,id:id(),version:1,state:'active',channel:'web_inbox',nextAt:next};this.db.execute('INSERT INTO assistant_recurring_reminders VALUES (?,?,?,?,?)',value.id,user,next,'active',JSON.stringify(value));return value;}
 private next(body:z.infer<typeof recurrenceInput>,after:number):string|null{const start=academicLocalParts(new Date(after).toISOString(),'Asia/Shanghai').date;for(let i=0;i<=367;i++){const date=addAcademicDays(start,i);if(date>body.untilDate)return null;if(date<body.startDate)continue;const weekday=(new Date(date).getUTCDay()||7),instant=academicUtc(date,body.time,'Asia/Shanghai');if(body.weekdays.includes(weekday)&&Date.parse(instant)>after)return instant;}return null;}
 tick(){const now=at(),rows=this.db.getDb().prepare("SELECT id,owner_id,next_at,dto FROM assistant_recurring_reminders WHERE state='active' AND next_at<=? ORDER BY next_at LIMIT 100").all(now);for(const row of rows)this.db.withTransaction(()=>{
  const value=JSON.parse(String(row.dto)),user=String(row.owner_id),userRow=this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'",user);let permitted=!!userRow;
  if(value.taskId)try{const task=this.academic.get<Task>('task',value.taskId,user);permitted=permitted&&!['done','cancelled'].includes(task.status);}catch{permitted=false;}
  // Confirmed reminders are business records, independent of later model tool preferences.
  if(permitted){const notice={id:id(),title:value.title,triggerAt:String(row.next_at),state:'unread',version:1,scheduleId:value.id};this.db.execute('INSERT OR IGNORE INTO assistant_notices VALUES (?,?,?,?,?)',notice.id,user,value.id,String(row.next_at),JSON.stringify(notice));}
  const next=permitted?this.next(value,Date.now()):null;value.nextAt=next;value.state=next?'active':'finished';this.db.execute('UPDATE assistant_recurring_reminders SET next_at=?,state=?,dto=? WHERE id=?',next??now,value.state,JSON.stringify(value),value.id);
 });}
 notices(user:string){this.tick();return this.rows('assistant_notices',user).filter(v=>v.state==='unread').slice(-50);}
 /** Read the same message-center records, exposing only user-visible content. */
 campusReminders(user:string,includeTasks:boolean,includeOrganizations:boolean,from?:string,toExclusive?:string,modules?:ReadonlySet<string>){
  if(!this.db.queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='campus_records'"))return {items:[],coverage:{complete:true,truncated:false,excludedSources:[]}};
  const rows=this.db.getDb().prepare("SELECT dto FROM campus_records WHERE owner_id=? AND kind='reminder' ORDER BY CASE json_extract(dto,'$.state') WHEN 'active' THEN 0 ELSE 1 END,json_extract(dto,'$.triggerAt') LIMIT 1001").all(user);
  const excludedSources=new Set<string>();
  const visible=rows.slice(0,1000).map(row=>JSON.parse(String(row.dto)) as CampusReminder & {automation?:{kind:string}}).filter(value=>{
   const date=academicLocalParts(value.triggerAt,'Asia/Shanghai').date;if(from&&date<from||toExclusive&&date>=toExclusive)return false;
   if(!includeTasks&&(value.source==='task'||value.taskId||value.source==='automation'&&value.automation?.kind==='task')){excludedSources.add('tasks');return false;}
   if(!includeOrganizations&&value.source==='organization'){excludedSources.add('organizations');return false;}
   if(value.source==='automation'&&value.automation?.kind==='course'&&!modules?.has('courses')){excludedSources.add('courses');return false;}
   if(value.source==='automation'&&value.automation?.kind==='brief'){const missing=['courses','tasks','calendar','organizations'].filter(name=>!modules?.has(name));if(missing.length){missing.forEach(name=>excludedSources.add(name));return false;}}
   return true;
  });
  const items=visible.slice(0,100).map(value=>({id:value.id,version:value.version,title:value.title,note:value.note,triggerAt:value.triggerAt,repeat:value.repeat,origin:value.source,originRecordId:value.sourceId,sourceUrl:'/app/campus',state:value.state,taskId:value.taskId,robotSpeech:value.robotSpeech,webDeliveredAt:value.webDeliveredAt,readAt:value.readAt,robotState:value.robotState,robotMessage:value.robotMessage,robotDeliveredAt:value.robotDeliveredAt,commandId:value.commandId,occurrence:value.occurrence}));
  return {items,coverage:{complete:rows.length<=1000&&visible.length<=100&&!excludedSources.size,truncated:rows.length>1000||visible.length>100,excludedSources:[...excludedSources],reason:'仅当前账号可访问的消息中心提醒；任务和组织来源依赖相应模块授权，列表最多100条'}};
 }
 acknowledge(user:string,noticeId:string){const value=this.rows('assistant_notices',user).find(v=>v.id===noticeId);if(!value)throw new ApiError('NOT_FOUND');const next={...value,state:'read',version:Number(value.version)+1};this.db.execute('UPDATE assistant_notices SET dto=? WHERE id=? AND owner_id=?',JSON.stringify(next),noticeId,user);return next;}
 schedules(user:string){return this.rows('assistant_recurring_reminders',user);}
 cancelSchedule(user:string,scheduleId:string,expectedVersion:number){const value=this.schedules(user).find(v=>v.id===scheduleId);if(!value)throw new ApiError('NOT_FOUND');if(value.version!==expectedVersion)throw new ApiError('VERSION_CONFLICT');const next={...value,state:'cancelled',version:expectedVersion+1};this.db.execute('UPDATE assistant_recurring_reminders SET state=?,dto=? WHERE id=? AND owner_id=?','cancelled',JSON.stringify(next),scheduleId,user);return next;}
}

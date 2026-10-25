import * as s from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { AcademicService, type AcademicActor, type AcademicKind } from '../academics/service.js';
import { CalendarService } from '../calendar/service.js';
import { OrganizationService } from '../organizations/service.js';
import { LedgerService } from '../ledger/service.js';
import { JournalService } from '../journal/service.js';
import { ResourceService } from '../resources/service.js';
import { RobotService } from '../devices/service.js';
import { TaskReminderService } from '../academics/task-reminders.js';
import { hash, now, decode } from '../devices/repository.js';
import type { DatabaseAccess } from '../../db/index.js';
import { AssistantExtensions, focusStart, recurrenceInput } from './extensions.js';
import { entityId, version, referenceSchema, functionSchema, decodeParameters, objectShape } from './schema.js';
import { matchesQuery, readToolFor } from './loop.js';
import { scheduleAnalysis, analysisSources } from './schedule-analysis.js';
import { registerDirectTools } from './direct-actions.js';
import { registerMusicTools, type MusicToolPort } from './music-tools.js';
import type { CampusService } from '../campus/service.js';
import { registerDailyTools } from './daily-tools.js';

type Obj=Record<string,any>;
export interface ToolContext {
 actor:AcademicActor; conversationId:string; turnId:string|null; settingsVersion:number; profileId:string;
 enabledModules:Set<s.AssistantModule>; activeModules:Set<s.AssistantModule>;
 loadedTools:Set<string>;
 currentStep?:string; memoryModules?:Set<s.AssistantModule>; followUp?:boolean; accessedModules?:Set<s.AssistantModule>;
 assertActive:()=>void;
 executionKey?:string;
 personalOnly?:boolean;
}
export interface PreparedOperation { body:Obj; target:string; parent:string; before:unknown; proposed:unknown; label?:string; staged?:unknown; deletionSnapshot?:unknown; undoAnchor?:unknown; related?:{before:unknown;after:unknown}; }
export interface BusinessTool {
 name:string; module:s.AssistantModule; mode:'read'|'draft'|'plan'|'action'; description:string; schema:s.ZodTypeAny;
 hidden?:boolean;
 directAllowed?:(ctx:ToolContext,operation:PreparedOperation)=>boolean;
 stage?:(ctx:ToolContext,operation:PreparedOperation)=>Promise<PreparedOperation>;
 undo?:(ctx:ToolContext,operation:PreparedOperation,result:Obj,key:string)=>unknown;
 effects:'database'|'device'; read?:(ctx:ToolContext,args:Obj)=>unknown|Promise<unknown>;
 prepare?:(ctx:ToolContext,args:Obj)=>PreparedOperation;
 apply?:(ctx:ToolContext,operation:PreparedOperation,key:string)=>unknown|Promise<unknown>;
}
const {z}=s;
const pageQuery=z.object({q:z.string().max(100).optional(),cursor:z.string().max(4000).optional(),limit:z.number().int().min(1).max(50).default(20),termId:entityId.optional(),courseId:entityId.optional(),projectId:entityId.optional(),activityId:entityId.optional(),parentId:entityId.optional(),organizationId:entityId.optional(),status:z.enum(['active','completed','archived','open','in_progress','submitted','done','cancelled']).optional(),kind:z.enum(['task','project_task','assignment','exam']).optional(),priority:z.enum(['low','normal','high','urgent','none']).optional(),category:z.string().max(50).optional(),date:s.academicDate.optional(),teacher:z.string().max(100).optional(),view:z.enum(['all','today','upcoming','completed']).optional()}).strict();
const dateRange=z.object({from:s.academicDate,to:s.academicDate,termId:entityId.optional()}).strict();
const byId=z.object({id:entityId}).strict(),empty=z.object({}).strict();
const refFields={references:z.array(referenceSchema).max(10).default([])};
const parentFields={organizationId:entityId.optional(),courseId:entityId.optional()};
const missing=():never=>{throw new ApiError('NOT_FOUND',{message:'记录不存在或没有访问权限'});};

export class BusinessToolRegistry {
 campus?:CampusService;
 music:MusicToolPort|null=null;
 readonly tools=new Map<string,BusinessTool>();readonly academic:AcademicService;readonly calendar:CalendarService;readonly organizations:OrganizationService;
 readonly ledger:LedgerService;readonly journal:JournalService;readonly resources:ResourceService;readonly robot:RobotService;readonly reminders:TaskReminderService;readonly extensions:AssistantExtensions;
 constructor(readonly db:DatabaseAccess){
  this.academic=new AcademicService(db);this.calendar=new CalendarService(db,this.academic);this.organizations=this.calendar.organizations;
  this.ledger=new LedgerService(db);this.journal=new JournalService(db);this.resources=new ResourceService(db);this.robot=new RobotService(db);this.reminders=new TaskReminderService(this.academic);
  this.extensions=new AssistantExtensions(db,this.academic,this.resources,this.organizations);this.register();registerDirectTools(this);registerMusicTools(this);registerDailyTools(this);
 }
 add(tool:Omit<BusinessTool,'effects'> & {effects?:'database'|'device'}){if(this.tools.has(tool.name))throw Error(`Duplicate tool ${tool.name}`);this.tools.set(tool.name,{effects:'database',...tool});functionSchema(tool.schema);}
 get(name:string){return this.tools.get(name)??missing();}
 parse(tool:BusinessTool,input:unknown):Obj{const value=tool.schema.parse(decodeParameters(tool.schema,input)) as Obj;if(tool.mode==='read'&&typeof value.limit==='number')value.limit=Math.min(value.limit,40);return value;}
 infos(enabled:Set<s.AssistantModule>):s.AssistantToolInfo[]{return [...this.tools.values()].filter(t=>!t.hidden).map(t=>({name:t.name,functionName:t.name.replaceAll('.','_'),module:t.module,mode:t.mode,description:t.description,parameters:functionSchema(t.schema) as Record<string,unknown>,registered:true,available:enabled.has(t.module),unavailableReason:enabled.has(t.module)?null:'当前调用范围未包含此能力'}));}
 authorize(ctx:ToolContext,tool:BusinessTool){ctx.assertActive();this.academic.authorize(ctx.actor);if(!ctx.enabledModules.has(tool.module))throw new ApiError('FORBIDDEN',{message:'此模块尚未获得助手访问授权'});}
 private read(name:string,module:s.AssistantModule,description:string,schema:s.ZodTypeAny,read:BusinessTool['read']){this.add({name,module,description,schema,mode:'read',read});}
 private action(name:string,module:s.AssistantModule,description:string,schema:s.ZodTypeAny,prepare:NonNullable<BusinessTool['prepare']>,apply:NonNullable<BusinessTool['apply']>,effects:'database'|'device'='database'){this.add({name,module,description,schema,mode:'draft',prepare,apply,effects});}
 private crud(module:s.AssistantModule,name:string,label:string,create:s.ZodTypeAny,patch:s.ZodTypeAny,api:{list:(c:ToolContext,a:Obj)=>unknown;get:(c:ToolContext,id:string,a:Obj)=>Obj;create:(c:ToolContext,o:PreparedOperation,key:string)=>unknown;update:(c:ToolContext,o:PreparedOperation,key:string)=>unknown;remove:(c:ToolContext,o:PreparedOperation,key:string)=>unknown},query:s.ZodTypeAny=pageQuery,{get=true,read=true,remove=true}:{get?:boolean;read?:boolean;remove?:boolean}={}){
  if(read){this.read(`${name}.list`,module,`查询${label}列表。结果为一页，hasMore=true 时继续使用返回游标。`,query,api.list);if(get)this.read(`${name}.get`,module,`读取已授权${label}详情与当前版本。`,byId.extend(parentFields),(c,a)=>api.get(c,a.id,a));}
  this.action(`${name}.create_draft`,module,`新增${label}的操作草稿，供用户核对；不立即写入。references 仅引用同对话的已有创建草稿。`,z.object({...parentFields,data:create,...refFields}).strict(),(c,a)=>({body:create.parse(a.data) as Obj,target:'',parent:a.organizationId??a.courseId??'',before:null,proposed:create.parse(a.data)}),api.create);
  const shape=objectShape(patch),keys=Object.keys(shape).filter(k=>k!=='expectedVersion');
  const changes=z.object(Object.fromEntries(keys.map(k=>[k,shape[k]!]))).partial().strict();
  this.action(`${name}.update_draft`,module,`修改${label}草稿。fields 必须仅列用户要求修改的字段；changes 中其他字段忽略。先读取版本，不能猜测对象。`,z.object({...parentFields,id:entityId,expectedVersion:version,fields:z.array(z.enum(keys as [string,...string[]])).min(1).max(keys.length),changes,...refFields}).strict(),(c,a)=>{
   const old=api.get(c,a.id,a);if(old.version!==a.expectedVersion)throw new ApiError('VERSION_CONFLICT');
   const selected:Obj={};for(const key of a.fields){if(!Object.hasOwn(a.changes,key))throw new ApiError('VALIDATION_FAILED',{message:`请提供修改字段 ${key} 的明确值`});selected[key]=a.changes[key];}
   if(name==='tasks'&&Object.hasOwn(selected,'priority')&&!Object.hasOwn(selected,'priorityMode'))selected.priorityMode='manual';
   // Partial business patches must not resubmit every field of an existing record.
   // Some services require a full update schema; fill only their required fields.
   const required=Object.fromEntries(Object.entries(shape).filter(([key,value])=>key!=='expectedVersion'&&!value.isOptional()).map(([key])=>[key,old[key]]));
   const base=name.startsWith('ledger.')?Object.fromEntries(keys.map(key=>[key,old[key]])):required;
   const body=patch.parse({...base,...selected,expectedVersion:a.expectedVersion}) as Obj;
   return {body,target:a.id,label:String(old.title??old.name??a.id),parent:a.organizationId??a.courseId??'',before:Object.fromEntries(Object.keys(selected).map(k=>[k,old[k]])),proposed:Object.fromEntries(Object.keys(selected).map(k=>[k,body[k]]))};
  },api.update);
  if(remove)this.action(`${name}.delete_draft`,module,`删除${label}草稿；展示具体对象与删除效果，确认后执行。`,z.object({...parentFields,id:entityId,expectedVersion:version}).strict(),(c,a)=>{const old=api.get(c,a.id,a);if(old.version!==a.expectedVersion)throw new ApiError('VERSION_CONFLICT');return {body:{expectedVersion:a.expectedVersion},target:a.id,parent:a.organizationId??a.courseId??'',before:old,proposed:{delete:true,id:a.id,title:old.title??old.name??''}};},api.remove);
 }
 private academicPage(kind:AcademicKind,c:ToolContext,a:Obj){const query={...a};delete query.date;delete query.teacher;const q=query.q;delete query.q;let rows=this.academic.list(kind,c.actor.userId,query) as Obj[];
  if(q)rows=rows.filter(v=>matchesQuery(v,String(q)));
  if(a.teacher)rows=rows.filter(v=>String(v.teacherNote??'').includes(a.teacher));
  if(a.date)rows=rows.filter(v=>v.plannedDate===a.date||[v.startsAt,v.dueAt].some(t=>t&&s.academicLocalParts(t,'Asia/Shanghai').date===a.date));
  return this.academic.page(rows,c.actor.userId,`ai.${kind}.list`,a);
 }
 private ledgerFilter(a:Obj){const today=s.ledgerDay(new Date().toISOString()),[year,month]=today.split('-').map(Number),end=new Date(Date.UTC(year!,month!,0)).toISOString().slice(0,10);return s.ledgerFilterSchema.parse({startDate:today.slice(0,7)+'-01',endDate:end,...a});}
 private register(){
  const academic:[s.AssistantModule,string,AcademicKind,s.ZodTypeAny,s.ZodTypeAny,string][]=[['courses','terms','term',s.termCreate,s.termPatch,'学期'],['courses','courses','course',s.courseCreate,s.coursePatch,'课程'],['projects','projects','project',s.projectCreate,s.projectPatch,'项目'],['tasks','tasks','task',s.taskCreate,s.taskPatch,'任务']];
  for(const [module,name,kind,create,patch,label] of academic)this.crud(module,name,label,create,patch,{
   list:(c,a)=>this.academicPage(kind,c,a),get:(c,id)=>this.academic.get(kind,id,c.actor.userId),
   create:(c,o,key)=>this.academic.mutate(c.actor,`${kind}.create`,kind,'',o.body,key,()=>this.academic.create(kind,c.actor.userId,o.body)),
   update:(c,o,key)=>this.academic.mutate(c.actor,`${kind}.update`,kind,o.target,o.body,key,()=>this.academic.update(kind,o.target,c.actor.userId,o.body)),
   remove:(c,o,key)=>this.academic.mutate(c.actor,`${kind}.delete`,kind,o.target,o.body,key,()=>this.academic.remove(kind,o.target,c.actor.userId,o.body.expectedVersion)),
  });
  this.read('courses.day.read','courses','指定自然日的实际课次，包含例外调课；日期 YYYY-MM-DD。',z.object({date:s.academicDate,termId:entityId.optional(),courseId:entityId.optional()}).strict(),(c,a)=>({items:this.academic.occurrences(c.actor.userId,{from:a.date,to:s.addAcademicDays(a.date,1),termId:a.termId,courseId:a.courseId})}));
  this.read('courses.schedule.read','courses','读取课程重复规则和单次例外。',z.object({courseId:entityId}).strict(),(c,a)=>{this.academic.get('course',a.courseId,c.actor.userId);return {rules:this.academic.list('rule',c.actor.userId,{courseId:a.courseId}),exceptions:this.academic.list('exception',c.actor.userId,{courseId:a.courseId})};});
  for(const [name,action,kind,schema] of [['courses.rule_create_draft','create','rule',s.ruleCreate],['courses.rule_update_draft','update','rule',s.rulePatch],['courses.rule_delete_draft','delete','rule',s.academicVersion],['courses.occurrence_change_draft','create','exception',s.exceptionCreate],['courses.exception_delete_draft','delete','exception',s.academicVersion]] as const){
   this.action(name,'courses',`课表${kind==='rule'?'重复规则':'单次取消/调整例外'}${action}草稿，单次停课不删除整门课。`,z.object({courseId:entityId,id:action==='create'?entityId.optional():entityId,data:schema}).strict(),(c,a)=>{this.academic.get('course',a.courseId,c.actor.userId);const before=action==='create'?null:this.academic.get<Obj>(kind,a.id,c.actor.userId);if(before&&before.courseId!==a.courseId)missing();return {body:action==='delete'?s.academicVersion.parse(a.data):this.academic.normalize(kind,a.data,action==='update'),target:action==='create'?'':a.id,parent:a.courseId,before,proposed:a.data};},(c,o,key)=>this.academic.mutate(c.actor,`${kind}:${o.parent}.${action}`,kind,action==='create'?o.parent:o.target,o.body,key,()=>action==='create'?this.academic.create(kind,c.actor.userId,o.body,o.parent):action==='update'?this.academic.update(kind,o.target,c.actor.userId,o.body,o.parent):this.academic.remove(kind,o.target,c.actor.userId,o.body.expectedVersion,o.parent)));
  }
  this.read('projects.members.read','projects','读取权限内项目成员。',byId,(c,a)=>({items:this.academic.projectPeople(a.id,c.actor.userId)}));
  this.read('projects.progress.read','projects','确定性统计项目有效任务；分母包含子任务，排除取消任务。',byId,(c,a)=>{const project=this.academic.get('project',a.id,c.actor.userId),tasks=this.academic.list('task',c.actor.userId,{projectId:a.id}) as s.Task[],valid=tasks.filter(t=>t.status!=='cancelled');return {project,total:valid.length,done:valid.filter(t=>t.status==='done').length,includesSubtasks:true,tasks:valid};});
  this.read('tasks.tree.read','tasks','读取有界任务树；深度最多 6。',byId.extend({depth:z.number().int().min(1).max(6).default(3)}),(c,a)=>{const root=this.academic.get<Obj>('task',a.id,c.actor.userId),rows=this.academic.list('task',c.actor.userId,{}) as s.Task[];let truncated=false;const tree=(node:Obj,depth:number):Obj=>{const children=rows.filter(t=>t.source.kind==='task'&&t.source.id===node.id);if(children.length>40||(!depth&&children.length))truncated=true;return {...node,children:depth?children.slice(0,40).map(child=>tree(child,depth-1)):[]};};const data=tree(root,a.depth);return {...data,coverage:{complete:!truncated,truncated,reason:truncated?'任务树达到深度或子项上限，请按具体子任务继续读取':null}};});
  for(const action of ['start','complete','cancel','restore'])this.action(`tasks.${action}_draft`,'tasks',`任务 ${action} 草稿。restore 仅将已完成/取消任务重新打开，不能恢复删除记录。`,byId.extend({expectedVersion:version}),(c,a)=>({target:a.id,parent:'',body:{expectedVersion:a.expectedVersion},before:this.academic.get('task',a.id,c.actor.userId),proposed:{action}}),(c,o,key)=>this.academic.mutate(c.actor,`task.${action}`,'task',o.target,o.body,key,()=>this.academic.transition(o.target,c.actor.userId,action,o.body.expectedVersion)));
  this.read('tasks.reminders.read','tasks','查询本人现有一次性任务提醒，版本与任务版本独立。',empty,c=>({items:this.reminders.list(c.actor.userId)}));
  for(const ack of [false,true])this.action(ack?'tasks.reminder_ack_draft':'tasks.reminder_set_draft','tasks',ack?'确认已经到时的任务提醒草稿。':'设置一次性网页任务提醒，必须使用提醒当前版本；新提醒版本为 0。',z.object({taskId:entityId,data:ack?s.academicVersion:s.taskReminderInput}).strict(),(c,a)=>{this.academic.get('task',a.taskId,c.actor.userId);return {target:a.taskId,parent:'',body:a.data,before:this.reminders.record(a.taskId,c.actor.userId)?.value??null,proposed:a.data};},(c,o,key)=>this.reminders.write(o.target,c.actor.userId,o.body,key,ack));

  this.read('calendar.list','calendar','聚合日历，from 包含、to 不包含，最长 90 天。投影记录应编辑源对象。',dateRange,(c,a)=>this.visibleWindow(c,a));
  this.read('calendar.day.read','calendar','查询指定自然日安排；保留截止 marker 与来源。',z.object({date:s.academicDate,includeCompleted:z.boolean().default(false)}).strict(),(c,a)=>{const w=this.visibleWindow(c,{from:a.date,to:s.addAcademicDays(a.date,1)}),done=new Set(w.tasks.filter(t=>['done','cancelled'].includes(t.status)).map(t=>t.id));return {...w,items:a.includeCompleted?w.items:w.items.filter(v=>!v.cancelled&&!done.has(v.sourceId))};});
  this.read('calendar.event.get','calendar','读取本人个人日程，不读取课表投影。',byId,(c,a)=>this.calendar.get(a.id,c.actor.userId));
  this.read('calendar.types.read','calendar','读取本人自定义日程类型。',empty,c=>({items:this.calendar.eventTypes(c.actor.userId)}));
  const intervalInput=z.object({date:s.academicDate,startsAt:z.string().datetime(),endsAt:z.string().datetime()}).strict();
  this.read('calendar.conflicts.read','calendar','检查已有时间区间冲突；截止与全天标记独立提示。',intervalInput,(c,a)=>{if(a.startsAt>=a.endsAt)throw new ApiError('VALIDATION_FAILED');const w=this.visibleWindow(c,{from:a.date,to:s.addAcademicDays(a.date,1)});return {conflicts:w.items.filter(v=>!v.cancelled&&!v.marker&&!v.allDay&&v.startsAt!<a.endsAt&&v.endsAt!>a.startsAt),constraints:w.items.filter(v=>!v.cancelled&&(v.marker||v.allDay)),coverage:w.coverage,limitations:'无估算时长的任务无法当作占用区间'};});
  const freeInput=z.object({date:s.academicDate,durationMinutes:z.number().int().min(5).max(480),startLocalTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),endLocalTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),excludeAllDay:z.boolean().default(false)}).strict();
  this.read('calendar.free_slots.read','calendar','根据用户明确给定可用时段计算空档；不得猜测全天事件占用策略。',freeInput,(c,a)=>this.freeSlots(c,a));
  for(const [action,schema] of [['create',s.calendarEventCreate],['update',s.calendarEventPatch],['cancel',s.academicVersion]] as const)this.action(`calendar.${action}_draft`,'calendar',`本人个人日程 ${action} 草稿；update 仅修改 data 明确提供字段。`,z.object({id:action==='create'?entityId.optional():entityId,data:schema,...refFields}).strict(),(c,a)=>({body:schema.parse(a.data) as Obj,target:action==='create'?'':a.id,parent:'',before:action==='create'?null:this.calendar.get(a.id,c.actor.userId),proposed:a.data}), (c,o,key)=>this.calendar.write(c.actor,action,o.target,o.body,key));

  this.registerOrganizations();this.registerPrivateRecords();this.registerDeviceAndExtensions();
  const modules=z.array(s.assistantModule).min(1).max(13).default(['calendar','tasks']);
  this.read('summary.day.read','summary','查询某日信息，默认仅安排；账本与日记需明确加入 modules 并取得授权。',z.object({date:s.academicDate,modules}).strict(),(c,a)=>this.summary(c,a.date,s.addAcademicDays(a.date,1),a.modules));
  this.read('summary.range.read','summary','聚合有界日期区间，toExclusive 不包含。',z.object({from:s.academicDate,toExclusive:s.academicDate,modules}).strict(),(c,a)=>this.summary(c,a.from,a.toExclusive,a.modules));
  this.read('summary.schedule.analysis','summary','对完整已授权安排做确定性统计：每日课程、待办截止、完成、逾期及优先级。from包含、toExclusive不包含，最多90天；模块必须实际获授权。计数不依赖返回的一页列表，不推测学习时长。',z.object({from:s.academicDate,toExclusive:s.academicDate,modules:z.array(z.enum(['courses','tasks','calendar'])).min(1).max(3).default(['courses','tasks','calendar'])}).strict(),(c,a)=>{const snapshot=this.summary(c,a.from,a.toExclusive,a.modules);return {analysis:scheduleAnalysis(snapshot,a.from,a.toExclusive,new Date().toISOString()),records:analysisSources(snapshot),...(snapshot.coverage?{coverage:snapshot.coverage}:{})};});
  this.read('entities.resolve','summary','按名称或内容关键词定位有权访问的记录，返回真实 ID 和版本。不要让用户提供 ID；有多个候选时列出名称和日期请用户选择。刚保存的对象先读 context.records。',z.object({module:z.enum(['courses','projects','tasks','resources','journal','organizations']),query:z.string().min(1).max(100),limit:z.number().int().min(1).max(20).default(10)}).strict(),async(c,a)=>{this.requireModule(c,a.module);const tool=this.get(`${a.module}.list`);this.authorize(c,tool);return {module:a.module,readTool:`${a.module}.get`,...(await tool.read!(c,this.parse(tool,{q:a.query,limit:a.limit})) as Obj)};});
  this.add({name:'planning.study.propose',module:'summary',mode:'plan',description:'基于课程和日历提出学习计划，不写入；用户给出可用时段与目标。',schema:freeInput.extend({goals:z.array(z.string().min(1).max(200)).min(1).max(10)}),read:(c,a)=>({goals:a.goals,...this.freeSlots(c,a),saved:false})});
 }
 private registerOrganizations(){
  const o=this.organizations,user=(c:ToolContext)=>c.actor.userId;
  const orgWrite=(c:ToolContext,op:string,target:string,body:Obj,key:string,guard:()=>unknown,run:()=>unknown)=>o.write(c.actor,op,target,body,key,guard,run as never);
  this.crud('organizations','organizations','组织',s.organizationCreate,s.organizationPatch,{list:(c,a)=>o.page(o.organizations(user(c)).filter(v=>!a.q||v.name.includes(a.q)),user(c),'ai.organizations',a),get:(c,id)=>o.organization(id,user(c)),create:(c,p,k)=>orgWrite(c,'organization.create','',p.body,k,()=>undefined,()=>o.createOrganization(user(c),p.body)),update:(c,p,k)=>orgWrite(c,'organization.update',p.target,p.body,k,()=>o.manager(p.target,user(c),true),()=>o.updateOrganization(p.target,user(c),p.body)),remove:(c,p,k)=>orgWrite(c,'organization.delete',p.target,p.body,k,()=>o.manager(p.target,user(c),true),()=>o.deleteOrganization(p.target,user(c),p.body.expectedVersion))});
  for(const [name,label,create,patch,list,get,add,update,remove] of [
   ['activities','活动',s.organizationActivityCreate,s.organizationActivityPatch,o.activities.bind(o),o.activity.bind(o),o.createActivity.bind(o),o.updateActivity.bind(o),o.deleteActivity.bind(o)],
   ['announcements','公告',s.organizationAnnouncementCreate,s.organizationAnnouncementPatch,o.announcements.bind(o),o.announcement.bind(o),o.createAnnouncement.bind(o),o.updateAnnouncement.bind(o),o.deleteAnnouncement.bind(o)],
  ] as const)this.crud('organizations',name,label,create,patch,{list:(c,a)=>{const org=entityId.parse(a.organizationId);return o.page(list(org,user(c)).filter(v=>!a.q||v.title.includes(a.q)),user(c),`ai.${name}`,a,org);},get:(c,id,a)=>get(entityId.parse(a.organizationId),id,user(c)),create:(c,p,k)=>orgWrite(c,`${name}.create`,p.parent,p.body,k,()=>o.manager(p.parent,user(c)),()=>add(p.parent,user(c),p.body)),update:(c,p,k)=>orgWrite(c,`${name}.update`,`${p.parent}:${p.target}`,p.body,k,()=>o.manager(p.parent,user(c)),()=>update(p.parent,p.target,user(c),p.body)),remove:(c,p,k)=>orgWrite(c,`${name}.delete`,`${p.parent}:${p.target}`,p.body,k,()=>o.manager(p.parent,user(c)),()=>remove(p.parent,p.target,user(c),p.body.expectedVersion))});
  this.read('organizations.workspace.read','organizations','读取权限内组织工作区汇总。',z.object({organizationId:entityId}).strict(),(c,a)=>o.workspace(a.organizationId,user(c)));
  this.read('organizations.members.read','organizations','读取有效组织成员与角色。',z.object({organizationId:entityId}).strict(),(c,a)=>({items:o.members(a.organizationId,user(c))}));
  this.read('activities.registration.read','organizations','读取本人活动报名。',byId,(c,a)=>o.myRegistration(a.id,user(c)));
  for(const cancel of [false,true])this.action(cancel?'activities.unregister_draft':'activities.register_draft','organizations',cancel?'取消本人活动报名草稿。':'报名活动草稿，确认时复核容量与重复报名。',byId.extend({expectedVersion:version.optional()}),(c,a)=>({body:cancel?s.academicVersion.parse({expectedVersion:a.expectedVersion}):{},target:a.id,parent:'',before:o.myRegistration(a.id,user(c)),proposed:{registration:!cancel}}),(c,p,k)=>orgWrite(c,cancel?'registration.cancel':'registration.create',p.target,p.body,k,()=>o.activityById(p.target,user(c)),()=>cancel?o.cancelRegistration(p.target,user(c),p.body.expectedVersion):o.register(p.target,user(c))));
  this.read('invitations.list','organizations','读取本人可见组织邀请。',pageQuery,(c,a)=>o.page(o.invitations(user(c),a.organizationId),user(c),'ai.invitations',a,a.organizationId));
  this.read('organization_applications.list','organizations','读取本人申请或可管理组织的申请。',pageQuery,(c,a)=>o.page(o.joining.list(user(c),a.organizationId),user(c),'ai.applications',a,a.organizationId));
  this.action('organizations.members_update_draft','organizations','成员职务/角色修改草稿，保留当前角色管理权限。',z.object({organizationId:entityId,id:entityId,data:s.organizationMemberPatch}).strict(),(c,a)=>({target:a.id,parent:a.organizationId,body:a.data,before:o.membership(a.organizationId,a.id,user(c)),proposed:a.data}),(c,p,k)=>orgWrite(c,'membership.update',`${p.parent}:${p.target}`,p.body,k,()=>{o.member(p.parent,user(c));if(p.body.role)o.manager(p.parent,user(c),true);},()=>o.updateMember(p.parent,p.target,user(c),p.body)));
  this.action('organizations.invite_draft','organizations','邀请组织成员草稿，按实际人员 ID 或用户明确提供的学号/标识。',z.object({organizationId:entityId,byIdentifier:z.boolean().default(false),data:z.union([s.invitationCreate,s.organizationInviteByIdentifier])}).strict(),(_c,a)=>({target:'',parent:a.organizationId,body:a.data,before:null,proposed:{...a.data,byIdentifier:a.byIdentifier}}),(c,p,k)=>orgWrite(c,'invitation.create',p.parent,p.body,k,()=>o.manager(p.parent,user(c)),()=>o.invite(p.parent,user(c),p.body,(p.proposed as Obj).byIdentifier)));
  this.action('invitations.respond_draft','organizations','接受、拒绝或撤销指定邀请草稿。',byId.extend({expectedVersion:version,action:z.enum(['accept','decline','revoke'])}),(c,a)=>({target:a.id,parent:'',body:{expectedVersion:a.expectedVersion,action:a.action},before:o.invitationGuard(a.id,user(c),a.action==='revoke'),proposed:{action:a.action}}),(c,p,k)=>orgWrite(c,`invitation.${p.body.action}`,p.target,p.body,k,()=>o.invitationGuard(p.target,user(c),p.body.action==='revoke'),()=>o.respondInvitation(p.target,user(c),p.body.expectedVersion,p.body.action)));
  this.action('organizations.apply_draft','organizations','按用户提供的有效加入码创建组织申请草稿。',z.object({data:s.organizationApplicationCreate}).strict(),(_c,a)=>({target:'',parent:'',body:a.data,before:null,proposed:a.data}),(c,p,k)=>orgWrite(c,'application.create','',p.body,k,()=>o.joining.code(p.body),()=>o.joining.create(user(c),p.body)));
  this.action('organizations.application_review_draft','organizations','组织申请审核草稿，仅当前有权角色可执行。',z.object({organizationId:entityId,id:entityId,data:s.organizationApplicationReview}).strict(),(c,a)=>({target:a.id,parent:a.organizationId,body:a.data,before:o.joining.get(a.id,user(c)),proposed:a.data}),(c,p,k)=>orgWrite(c,'application.review',`${p.parent}:${p.target}`,p.body,k,()=>o.manager(p.parent,user(c),true),()=>o.joining.review(p.parent,p.target,user(c),p.body)));
  this.action('organizations.leave_draft','organizations','退出组织草稿，显示当前成员身份及影响。',z.object({organizationId:entityId,expectedVersion:version}).strict(),(c,a)=>({target:a.organizationId,parent:'',body:{expectedVersion:a.expectedVersion},before:o.member(a.organizationId,user(c)),proposed:{leave:true}}),(c,p,k)=>orgWrite(c,'membership.leave',p.target,p.body,k,()=>o.leaveReplayGuard(p.target,user(c)),()=>o.leave(p.target,user(c),p.body.expectedVersion)));
  this.action('organizations.transfer_draft','organizations','所有权交接草稿，显示交接对象并严格复核角色。',z.object({organizationId:entityId,data:s.organizationTransfer}).strict(),(c,a)=>({target:a.organizationId,parent:'',body:a.data,before:o.organization(a.organizationId,user(c)),proposed:a.data}),(c,p,k)=>orgWrite(c,'ownership.transfer',p.target,p.body,k,()=>o.member(p.target,user(c)),()=>o.transfer(p.target,user(c),p.body)));
  this.read('contacts.list','organizations','读取本人现有联系人。',pageQuery,(c,a)=>this.academic.page(this.academic.contacts(user(c)),user(c),'ai.contacts',a));
  this.read('people.resolve','organizations','只在现有有效关系内按姓名定位人员，不能全校枚举。',z.object({q:z.string().max(100),limit:z.number().int().min(1).max(20).default(10)}).strict(),(c,a)=>{const matches=this.academic.people(user(c)).filter(v=>v.name.includes(a.q));return {items:matches.slice(0,a.limit),hasMore:matches.length>a.limit};});
 }
 private registerPrivateRecords(){
  const r=this.resources,j=this.journal,l=this.ledger,u=(c:ToolContext)=>c.actor.userId;
  const rw=(c:ToolContext,name:string,o:PreparedOperation,key:string,run:()=>unknown)=>r.write(u(c),name,key,o.body,run);
  this.crud('resources','resources','资料',s.resourceCreateSchema,s.resourcePatchSchema,{list:(c,a)=>r.listResources(u(c),a),get:(c,id)=>r.getResource(u(c),id),create:(c,o,k)=>rw(c,'POST:/resources',o,k,()=>r.createResource(u(c),o.body)),update:(c,o,k)=>rw(c,`PATCH:/resources/${o.target}`,o,k,()=>r.updateResource(u(c),o.target,o.body)),remove:(c,o,k)=>rw(c,`DELETE:/resources/${o.target}`,o,k,()=>r.deleteRecord(u(c),o.target,o.body.expectedVersion,'resource'))},s.resourceFilterSchema);
  this.crud('resources','achievements','成果',s.achievementCreateSchema,s.achievementPatchSchema,{list:(c,a)=>r.listAchievements(u(c),a),get:(c,id)=>r.getAchievement(u(c),id),create:(c,o,k)=>rw(c,'POST:/achievements',o,k,()=>r.createAchievement(u(c),o.body)),update:(c,o,k)=>rw(c,`PATCH:/achievements/${o.target}`,o,k,()=>r.updateAchievement(u(c),o.target,o.body)),remove:(c,o,k)=>rw(c,`DELETE:/achievements/${o.target}`,o,k,()=>r.deleteRecord(u(c),o.target,o.body.expectedVersion,'achievement'))},s.achievementFilterSchema);
  this.crud('resources','resource_folders','资料目录',s.resourceFolderCreateSchema,s.resourceFolderPatchSchema,{list:c=>({items:r.folders(u(c)),hasMore:false,nextCursor:null}),get:(c,id)=>r.folders(u(c)).find(v=>v.id===id)??missing(),create:(c,o,k)=>rw(c,'POST:/resource-folders',o,k,()=>r.createFolder(u(c),o.body)),update:(c,o,k)=>rw(c,`PATCH:/resource-folders/${o.target}`,o,k,()=>r.updateFolder(u(c),o.target,o.body)),remove:(c,o,k)=>rw(c,`DELETE:/resource-folders/${o.target}`,o,k,()=>r.deleteFolder(u(c),o.target,o.body.expectedVersion))},empty,{get:false});
  this.read('resources.workspace.read','resources','读取本人资料分类与数量，不读取原文件。',empty,c=>r.workspace(u(c)));
  for(const summarize of [false,true])this.read(summarize?'resources.content_summarize':'resources.content_search','resources',summarize?'读取用户明确提供的正文段落供总结，保留段落出处；不会假装读过原文件。':'在用户明确提供的教材/资料正文中搜索段落，保留出处。',z.object({resourceIds:z.array(entityId).min(1).max(10),query:z.string().max(200).default('')}).strict(),(c,a)=>this.extensions.text(u(c),a.resourceIds,a.query,summarize));
  const jw=(c:ToolContext,name:string,o:PreparedOperation,key:string,run:()=>unknown)=>j.write(u(c),key,name,o.body,run);
  this.crud('journal','journal','私有日记/随手记',s.journalCreateSchema,s.journalPatchSchema,{list:(c,a)=>{const page=j.list(u(c),a);return {...page,items:page.items.map(({content,...entry})=>({...entry,excerpt:content.slice(0,120)}))};},get:(c,id)=>j.get(u(c),id),create:(c,o,k)=>jw(c,'journal.create',o,k,()=>j.create(u(c),o.body)),update:(c,o,k)=>jw(c,`journal.update:${o.target}`,o,k,()=>j.update(u(c),o.target,o.body)),remove:(c,o,k)=>jw(c,`journal.delete:${o.target}`,o,k,()=>j.delete(u(c),o.target,o.body.expectedVersion))},s.journalFilterSchema);
  this.read('journal.overview.read','journal','读取月度统计；默认移除 memories 正文。',z.object({month:s.journalMonthSchema}).strict(),(c,a)=>{const {memories,...overview}=j.overview(u(c),a.month);return {...overview,memories:memories.map(v=>({id:v.id,title:v.title,journalDate:v.journalDate,version:v.version}))};});
  this.read('journal.versions.read','journal','查看用户明确选择的日记历史版本。',byId.extend({limit:z.number().int().min(1).max(20).default(10),cursor:z.string().max(4000).optional()}),(c,a)=>j.versions(u(c),a.id,a.limit,a.cursor));
  this.action('journal.restore_draft','journal','恢复在保留期内软删除日记的草稿。',byId.extend({expectedVersion:version}),(c,a)=>({target:a.id,parent:'',body:{expectedVersion:a.expectedVersion},before:j.get(u(c),a.id),proposed:{restore:true}}),(c,o,k)=>jw(c,`journal.restore:${o.target}`,o,k,()=>j.restore(u(c),o.target,o.body.expectedVersion)));
  this.action('journal.preferences_update_draft','journal','更新日记显示偏好草稿。',z.object({data:s.journalPreferencesPatchSchema}).strict(),(c,a)=>({target:'',parent:'',body:a.data,before:j.preferences(u(c)),proposed:a.data}),(c,o,k)=>jw(c,'journal.preferences',o,k,()=>j.setPreferences(u(c),o.body)));
  const lw=(c:ToolContext,name:string,o:PreparedOperation,key:string,run:()=>unknown)=>l.write(u(c),key,name,o.body,run);
  this.read('ledger.summary.read','ledger','统计完整已登记账目；日期首尾包含，金额以人民币分汇总，不把一页交易相加。',s.ledgerFilterSchema,(c,a)=>l.summary(u(c),this.ledgerFilter(a)));
  this.read('ledger.accounts.read','ledger','只读本人账本账户。',empty,c=>({items:l.accounts(u(c))}));
  this.crud('ledger','ledger.transactions','账目',s.ledgerEntryInputSchema,s.ledgerEntryUpdateSchema,{list:(c,a)=>l.list(u(c),this.ledgerFilter(a)),get:(c,id)=>l.getEntry(u(c),id),create:(c,o,k)=>lw(c,'POST:/transactions',o,k,()=>l.createEntry(u(c),o.body)),update:(c,o,k)=>lw(c,`PATCH:/transactions/${o.target}`,o,k,()=>l.updateEntry(u(c),o.target,o.body)),remove:(c,o,k)=>lw(c,`DELETE:/transactions/${o.target}`,o,k,()=>l.deleteEntry(u(c),o.target,o.body.expectedVersion))},s.ledgerFilterSchema);
  this.crud('ledger','ledger.budgets','预算',s.ledgerBudgetInputSchema,s.ledgerBudgetUpdateSchema,{list:c=>({items:l.budgets(u(c)),hasMore:false}),get:(c,id)=>l.budgets(u(c)).find(v=>v.id===id)??missing(),create:(c,o,k)=>lw(c,'POST:/budgets',o,k,()=>l.createBudget(u(c),o.body)),update:(c,o,k)=>lw(c,`PATCH:/budgets/${o.target}`,o,k,()=>l.updateBudget(u(c),o.target,o.body)),remove:(c,o,k)=>lw(c,`DELETE:/budgets/${o.target}`,o,k,()=>l.deleteBudget(u(c),o.target,o.body.expectedVersion))},empty);
  this.crud('ledger','ledger.shops','店铺',s.ledgerShopInputSchema,s.ledgerShopUpdateSchema,{list:(c,a)=>({items:l.shops(u(c),a.startDate,a.endDate),hasMore:false}),get:(c,id)=>{const f=this.ledgerFilter({});return l.shops(u(c),f.startDate,f.endDate).find(v=>v.id===id)??missing();},create:(c,o,k)=>lw(c,'POST:/shops',o,k,()=>l.createShop(u(c),o.body)),update:(c,o,k)=>lw(c,`PATCH:/shops/${o.target}`,o,k,()=>l.updateShop(u(c),o.target,o.body)),remove:(c,o,k)=>lw(c,`DELETE:/shops/${o.target}`,o,k,()=>l.deleteShop(u(c),o.target,o.body.expectedVersion))},z.object({startDate:s.ledgerDateSchema,endDate:s.ledgerDateSchema}).strict());
 }
 private registerDeviceAndExtensions(){
  const robotActor=(c:ToolContext)=>this.robot.session(c.actor.userId,c.actor.sessionId);
  this.read('devices.status.read','devices','实际设备状态与模式；simulated 不等于真机。',empty,c=>this.robot.status(robotActor(c)));
  this.read('devices.command.get','devices','读取本人命令受理、执行与媒体状态。',byId,(c,a)=>this.robot.command(robotActor(c),a.id));
  this.action('devices.command_draft','devices','白名单设备命令草稿。采集必须说明目的并由用户确认。',z.object({data:s.commandInputSchema}).strict(),(_c,a)=>({target:'',parent:'',body:a.data,before:null,proposed:a.data}),(c,o,k)=>this.robot.submit(robotActor(c),o.body as s.RobotCommandInput,k),'device');
  this.action('devices.presentation_draft','devices','网页信息卡与设备预设展示草稿；不承诺实体文字屏。',z.object({data:s.presentationInputSchema}).strict(),(_c,a)=>({target:'',parent:'',body:a.data,before:null,proposed:a.data}),async(c,o,key)=>{
   const p=o.body,contextId='pres_'+hash([c.actor.userId,key]).slice(0,32),existing=this.db.queryOne<{dto:string}>('SELECT dto FROM robot_presentations WHERE id=? AND user_id=?',contextId,c.actor.userId),card={id:contextId,version:1,createdAt:now(),updatedAt:now(),...p,physicalTextSupported:false};
   if(existing){const previous=decode<Obj>(existing.dto);if(previous.text!==p.text||previous.preset!==p.preset||previous.deviceSessionId!==p.deviceSessionId)throw new ApiError('IDEMPOTENCY_CONFLICT');}
   this.db.execute('INSERT OR IGNORE INTO robot_presentations VALUES (?,?,?)',contextId,c.actor.userId,JSON.stringify(card));const command=await this.robot.submit(robotActor(c),{deviceSessionId:p.deviceSessionId,type:'presentation.set',payload:{preset:p.preset,contextId,contextVersion:1}},key);return {card:existing?decode(existing.dto):card,command};
  },'device');
  this.action('devices.command_cancel_draft','devices','取消命令草稿，已执行结果不会伪称回滚。',byId.extend({expectedVersion:version}),(c,a)=>({target:a.id,parent:'',body:{expectedVersion:a.expectedVersion},before:this.robot.command(robotActor(c),a.id),proposed:{cancel:true}}),(c,o)=>this.robot.cancel(robotActor(c),o.target,o.body.expectedVersion),'device');
  this.read('campus.information.search','campus','查询本人登记的来源信息与权限内组织公告；当前没有校园全站联网检索。',z.object({query:z.string().max(100),date:s.academicDate.optional(),category:z.string().max(50).optional(),limit:z.number().int().min(1).max(30).default(10)}).strict(),(c,a)=>{
   const includeOrganizations=c.enabledModules.has('organizations');if(includeOrganizations)this.requireModule(c,'organizations');
   const matches=this.extensions.information(c.actor.userId,includeOrganizations).filter(v=>(!a.query||matchesQuery(v,a.query))&&(!a.date||v.date===a.date)&&(!a.category||v.category===a.category));
   const hasMore=matches.length>a.limit;return {items:matches.slice(0,a.limit),hasMore,totalMatches:matches.length,connectedSources:['user_registered','user_subscribed',...(includeOrganizations?['visible_organization']:[])],coverage:{complete:false,truncated:hasMore,reason:hasMore?'已登记来源的匹配结果超出本次上限，请缩小关键词或日期；未连接校园全站信息':'仅已登记且获得模块授权的来源；未连接校园全站信息'}};
  });
  this.read('campus.information.get','campus','读取当前授权来源信息及出处。',byId,(c,a)=>this.extensions.information(c.actor.userId,c.enabledModules.has('organizations')).find(v=>v.id===a.id)??missing());
  this.read('focus.get_active','focus','查询本人的运行/暂停专注会话。',empty,c=>this.extensions.focus(c.actor.userId));
  for(const action of ['start','pause','finish'])this.action(`focus.${action}_draft`,'focus',`专注会话 ${action} 草稿。`,action==='start'?z.object({data:focusStart}).strict():byId.extend({expectedVersion:version}),(c,a)=>{if(a.data?.taskId)this.requireModule(c,'tasks');return {target:a.id??'',parent:'',body:action==='start'?a.data:a,before:this.extensions.focus(c.actor.userId),proposed:action==='start'?a.data:{action}};},(c,o)=>this.extensions.focusWrite(c.actor.userId,action,{...o.body,...(o.target?{id:o.target}:{})}));
  this.read('reminders.list','reminders','查询本人消息中心提醒及网页送达、机器人播放、已读状态，也包括一次性任务、组织与网页周期提醒；这些状态不代表事项已完成。',empty,c=>{const result:Obj={campus:this.extensions.campusReminders(c.actor.userId,c.enabledModules.has('tasks'),c.enabledModules.has('organizations'),undefined,undefined,c.enabledModules),recurring:this.extensions.schedules(c.actor.userId),notices:this.extensions.notices(c.actor.userId)};if(c.enabledModules.has('tasks'))result.tasks=this.reminders.list(c.actor.userId);if(c.enabledModules.has('organizations'))result.organization=this.organizations.reminders(c.actor.userId);return result;});
  this.action('reminders.create_draft','reminders','创建现有组织事项的一次性网页提醒草稿。普通任务使用 tasks.reminder_set_draft。',z.object({data:s.organizationReminderCreate}).strict(),(c,a)=>{this.requireModule(c,'organizations');return {target:a.data.source.id,parent:'',body:a.data,before:null,proposed:a.data};},(c,o,key)=>this.organizations.write(c.actor,'reminder.create',o.target,o.body,key,()=>this.organizations.reminderSource(o.body.source,c.actor.userId),()=>this.organizations.createReminder(c.actor.userId,o.body)));
  this.action('reminders.recurring_draft','reminders','创建限定日期和周几的周期网页提醒；仅写入网页收件箱，不承诺手机/邮件推送。',z.object({data:recurrenceInput}).strict(),(c,a)=>{if(a.data.taskId)this.requireModule(c,'tasks');return {target:'',parent:'',body:a.data,before:null,proposed:{...a.data,channel:'web_inbox'}};},(c,o)=>this.extensions.schedule(c.actor.userId,o.body));
 }
 requireModule(c:ToolContext,module:s.AssistantModule){c.assertActive();if(!c.enabledModules.has(module))throw new ApiError('FORBIDDEN',{message:`当前调用范围未包含 ${module} 模块`});c.accessedModules?.add(module);c.memoryModules?.add(module);}
 private visibleWindow(c:ToolContext,input:unknown){const w=this.calendar.window(c.actor.userId,input),map:Record<s.CalendarSource,s.AssistantModule>={course:'courses',task:'tasks',project:'projects',activity:'organizations',personal:'calendar',life:'calendar'},excluded=[...new Set(w.items.filter(v=>!c.enabledModules.has(map[v.source])).map(v=>map[v.source]))];return {...w,items:w.items.filter(v=>c.enabledModules.has(map[v.source])),tasks:c.enabledModules.has('tasks')?w.tasks:[],coverage:{complete:excluded.length===0,truncated:false,reason:excluded.length?'部分日历来源模块未授权，已省略这些记录':null}};}
 private summary(c:ToolContext,from:string,to:string,modules:s.AssistantModule[]){const days=(Date.parse(to)-Date.parse(from))/86400000;if(days<1||days>90)throw new ApiError('VALIDATION_FAILED',{message:'摘要区间须为 1–90 天'});return this.db.withTransaction(()=>{const value:Obj={from,toExclusive:to,timezone:'Asia/Shanghai'};for(const module of [...new Set(modules)]){
  this.requireModule(c,module);
  if(['calendar','courses'].includes(module)){const w=this.visibleWindow(c,{from,to});value[module]=module==='courses'?w.items.filter(v=>v.source==='course'):w;if(w.coverage.complete===false)value.coverage=w.coverage;}
  else if(module==='tasks')value.tasks=(this.academic.list('task',c.actor.userId,{}) as s.Task[]).filter(t=>!!t.plannedDate&&t.plannedDate>=from&&t.plannedDate<to||[t.startsAt,t.dueAt].some(at=>at&&s.academicLocalParts(at,'Asia/Shanghai').date>=from&&s.academicLocalParts(at,'Asia/Shanghai').date<to));
  else if(module==='projects')value.projects=this.academic.list('project',c.actor.userId,{});
  else if(module==='ledger')value.ledger=this.ledger.summary(c.actor.userId,this.ledgerFilter({startDate:from,endDate:s.addAcademicDays(to,-1),scope:'personal'}));
  else if(module==='journal'){const page=this.journal.list(c.actor.userId,{dateFrom:from,dateTo:s.addAcademicDays(to,-1),limit:50});value.journal={...page,items:page.items.map(v=>({id:v.id,version:v.version,title:v.title,journalDate:v.journalDate,kind:v.kind}))};}
  else if(module==='organizations')value.organizations=this.organizations.organizations(c.actor.userId);
  else if(module==='resources')value.resources=this.resources.workspace(c.actor.userId);
  else if(module==='focus')value.focus=this.extensions.focus(c.actor.userId);
  else if(module==='campus')value.campus={items:this.extensions.information(c.actor.userId,c.enabledModules.has('organizations')),coverage:{complete:false,truncated:false,reason:'仅已登记且获得模块授权的来源；未连接校园全站信息'}};
  else if(module==='reminders'){if(c.enabledModules.has('tasks'))value.reminders=this.reminders.list(c.actor.userId);value.reminderCenter=this.extensions.campusReminders(c.actor.userId,c.enabledModules.has('tasks'),c.enabledModules.has('organizations'),from,to,c.enabledModules);}
  else if(module!=='summary')throw new ApiError('VALIDATION_FAILED',{message:'设备状态请用独立设备查询'});
 }return value;});}
 private freeSlots(c:ToolContext,a:Obj){this.requireModule(c,'calendar');const w=this.visibleWindow(c,{from:a.date,to:s.addAcademicDays(a.date,1)}),start=Date.parse(s.academicUtc(a.date,a.startLocalTime,'Asia/Shanghai')),end=Date.parse(s.academicUtc(a.date,a.endLocalTime,'Asia/Shanghai'));if(start>=end)throw new ApiError('VALIDATION_FAILED',{message:'可用时段结束须晚于开始'});
  const constraints=w.items.filter(v=>!v.cancelled&&(v.marker||v.allDay)),busy=w.items.filter(v=>!v.cancelled&&!v.marker&&!v.allDay&&v.startsAt&&v.endsAt).map(v=>[Math.max(start,Date.parse(v.startsAt!)),Math.min(end,Date.parse(v.endsAt!))]).filter(v=>v[0]!<v[1]!).sort((x,y)=>x[0]!-y[0]!);
  const slots:Obj[]=[];let cursor=start;for(const [b,e] of busy){if(b!-cursor>=a.durationMinutes*60000)slots.push({startsAt:new Date(cursor).toISOString(),endsAt:new Date(b!).toISOString()});cursor=Math.max(cursor,e!);}if(end-cursor>=a.durationMinutes*60000)slots.push({startsAt:new Date(cursor).toISOString(),endsAt:new Date(end).toISOString()});return {date:a.date,timezone:'Asia/Shanghai',slots:a.excludeAllDay&&constraints.some(v=>v.allDay)?[]:slots,constraints,coverage:w.coverage,limitations:['任务没有估算时长，截止标记不表示实际占用','只依据已登记安排，不保证用户现实中有空']};
 }
}

export function toolResult(module:s.AssistantModule,value:unknown,toolName?:string):s.AssistantToolResult {
 let truncated=false,partial=false;const reasons=new Set<string>(),sourceRefs:s.AssistantSourceRef[]=[];
 const control=toolName?.startsWith('tools.')||toolName?.startsWith('work.')||toolName==='context.records'||toolName==='actions.revise_draft';
 const urls:Record<string,string>={courses:'/app/courses',projects:'/app/courses',tasks:'/app/tasks',calendar:'/app/calendar',organizations:'/app/organizations',resources:'/app/resources',journal:'/app/diary',ledger:'/app/ledger',devices:'/app/devices',campus:'/app/campus',focus:'/app/campus',reminders:'/app/campus',summary:'/app'};
 const sourceModules:Record<string,s.AssistantModule>={course:'courses',task:'tasks',project:'projects',activity:'organizations',personal:'calendar',life:'calendar'};
 function bounded(v:unknown,depth=0,currentModule:s.AssistantModule=module,collect=true):unknown {
  if(typeof v==='string'){if(v.length>8000){truncated=true;return v.slice(0,8000);}return v;}
  if(Array.isArray(v)){if(v.length>40)truncated=true;return v.slice(0,40).map(item=>bounded(item,depth+1,currentModule,collect));}
  if(v&&typeof v==='object'){
   const record=v as Obj;if(record.hasMore)truncated=true;
   if(record.coverage?.complete===false)partial=true;if(record.coverage?.truncated)truncated=true;if(typeof record.coverage?.reason==='string')reasons.add(record.coverage.reason);
   const isDraft=typeof record.toolName==='string'&&typeof record.contentHash==='string',sourceModule=s.ASSISTANT_MODULES.includes(record.module)?record.module:typeof record.source==='string'?sourceModules[record.source]??currentModule:currentModule;
   const resourceId=record.sourceId??record.id??record.resourceId??record.courseId;
   if(collect&&!isDraft&&typeof resourceId==='string'&&sourceRefs.length<40)sourceRefs.push({module:sourceModule,resourceId,version:record.sourceVersion??record.version??record.resourceVersion??record.courseVersion??null,title:String(record.title??record.name??record.courseName??record.type??''),url:typeof record.sourceUrl==='string'&&record.sourceUrl.startsWith('/app')&&!record.sourceUrl.startsWith('//')?record.sourceUrl:urls[sourceModule]!,...(toolName&&module===sourceModule&&readToolFor(toolName)?{readTool:readToolFor(toolName)}:{}),...(record.organizationId?{parentId:record.organizationId}:{})});
   if(depth>10){truncated=true;return null;}
   return Object.fromEntries(Object.entries(record).map(([k,val])=>[k,bounded(val,depth+1,s.ASSISTANT_MODULES.includes(k as s.AssistantModule)?k as s.AssistantModule:sourceModule,collect&&!isDraft)]));
  }return v;
 }
 let data=bounded(value,0,module,!control);
 if(toolName==='context.records')for(const item of (value as Obj)?.items??[])if(item.ref)sourceRefs.push(item.ref);
 if((JSON.stringify(data)??'').length>64000){data={message:'结果超出单次上下文上限，请缩小日期、字段或列表范围后重查'};truncated=true;sourceRefs.length=0;}
 const complete=!truncated&&!partial;if(truncated)reasons.add('仅返回有界结果；继续分页或缩小范围，不能当作完整统计');
 return {status:complete?(value===null||(value as Obj)?.items?.length===0?'empty':'ok'):'partial',data,coverage:{complete,truncated,reason:[...reasons].join('；')||null},sourceRefs:[...new Map(sourceRefs.map(v=>[`${v.module}:${v.resourceId}`,v])).values()],observedAt:new Date().toISOString()};
}

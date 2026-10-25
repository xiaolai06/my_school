import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Parser from 'rss-parser';
import { z, reminderCreate, nextCampusReminderAt, reminderAnnouncementText, subscriptionInput, quizCreate, academicLocalParts, academicUtc, addAcademicDays, type CampusReminder, type CampusSubscription, type CampusArticle, type StudyQuestion, type Task } from '@orulink/shared';
import { type DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { config } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { CalendarService } from '../calendar/service.js';
import { AssistantService } from '../assistant/service.js';
import { RobotService, type Actor } from '../devices/service.js';
import { RobotVoiceService } from '../devices/voice.js';
import { TaskReminderService } from '../academics/task-reminders.js';
import { endpointUrl, providerFetch } from '../assistant/transport.js';
import { boundedBytes, RobotError } from '../../integrations/robot/RobotClient.js';
import { normalizeTtsWav } from '../../integrations/robot/audio.js';
import {CampusAutomation,type AutomationLink} from './automation.js';
import {CampusCompanion} from './companion.js';
import {focusElapsedSeconds,focusFeedbackPlan,focusFeedbackText,type FocusFeedbackStage,type FocusTiming} from '@orulink/shared';

const at=()=>new Date().toISOString(), uid=(kind:string)=>`${kind}_${randomUUID()}`;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict=()=>{throw new ApiError('VERSION_CONFLICT',{message:'内容已变化，请刷新后再操作'});};
const plain=(value:string)=>value.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
type StoredReminder=CampusReminder & {authority:Actor|null;epoch:string|null;grantId:string|null;grantRevision:number|null;nextAttemptAt:number;attempt?:number;automation?:AutomationLink;scheduleAnchorAt?:string;focusFeedback?:{stage:FocusFeedbackStage;focusVersion:number}};
type StoredQuiz={id:string;version:number;title:string;createdAt:string;nextReviewAt:string;completed:number;questions:StudyQuestion[];attempts?:Record<string,{correct:boolean;answeredAt:string}>};
const publicReminder=(v:StoredReminder):CampusReminder=>{const {authority:_,epoch:__,grantId:___,grantRevision:____,nextAttemptAt:_____,attempt:______,automation:_______,scheduleAnchorAt:________,focusFeedback:_________,...value}=v;return value;};

/** Durable schedules and delivery receipts. Never infer physical delivery from TTS completion. */
export class CampusService {
  readonly db:DatabaseAccess;
  readonly calendar:CalendarService;
  readonly taskReminders:TaskReminderService;
  readonly automation:CampusAutomation;
  readonly companion:CampusCompanion;
  private timer:NodeJS.Timeout|null=null;
  private ticking=false;
  private closing=false;
  private work=new Set<Promise<void>>();
  private broadcasting=new Set<string>();
  private controllers=new Set<AbortController>();
  private fetching=new Set<string>();
  private sourceWork=new Set<Promise<CampusSubscription>>();
  private lastImport=0;
  constructor(readonly assistant:AssistantService,readonly robot:RobotService,readonly voice:RobotVoiceService){
    this.automation=new CampusAutomation(this);
    this.companion=new CampusCompanion(this);
    this.db=robot.db;
    assistant.registry.campus=this;
    this.calendar=new CalendarService(this.db,assistant.registry.academic);
    this.taskReminders=new TaskReminderService(assistant.registry.academic);
    this.db.getDb().exec(readFileSync(new URL('../../db/campus.sql',import.meta.url),'utf8'));
    this.companion.recover();
    // Playback assets already transferred to the connector have a separate lifetime.
    this.db.execute("DELETE FROM robot_media WHERE id LIKE 'notice_audio_%'");
    // An interrupted attempt is reconciled by its original command, never replayed.
    for(const row of this.db.getDb().prepare("SELECT dto FROM campus_records WHERE kind='reminder'").all()){
      const value=JSON.parse(String(row.dto)) as StoredReminder;
      if(value.robotState==='preparing'&&!value.commandId){value.robotState='failed';value.robotMessage='服务在准备播报时重启，请核对后手动重试';this.put('reminder',value.authority?.userId??this.owner(value.id),value);}
    }
    if(!config.isTest){this.timer=setInterval(()=>void this.tick(),2000);this.timer.unref();}
  }
  private owner(id:string){return String(this.db.queryOne<{owner_id:string}>('SELECT owner_id FROM campus_records WHERE id=?',id)?.owner_id??'');}
  rows<T>(kind:string,user:string):T[]{return this.db.getDb().prepare('SELECT dto FROM campus_records WHERE owner_id=? AND kind=? ORDER BY rowid DESC LIMIT 1000').all(user,kind).map(r=>JSON.parse(String(r.dto)) as T);}
  get<T>(kind:string,user:string,id:string):T{const row=this.db.queryOne<{dto:string}>('SELECT dto FROM campus_records WHERE id=? AND owner_id=? AND kind=?',id,user,kind);if(!row)throw new ApiError('NOT_FOUND');return JSON.parse(row.dto) as T;}
  private put<T extends {id:string;version:number}>(kind:string,user:string,value:T){this.db.execute('INSERT INTO campus_records VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,dto=excluded.dto',value.id,user,kind,value.version,JSON.stringify(value));}
  replay<T>(actor:Actor,key:string,body:unknown):{value:T}|null{
    if(!/^[A-Za-z0-9._:-]{16,128}$/.test(key))throw new ApiError('VALIDATION_FAILED',{message:'操作需要有效请求标识'});
    if(this.robot.session(actor.userId,actor.sessionId).version!==actor.version)throw new ApiError('SESSION_REVOKED');
    const old=this.db.queryOne<{digest:string;dto:string}>('SELECT digest,dto FROM campus_requests WHERE owner_id=? AND request_key=?',actor.userId,key);
    if(!old)return null;if(old.digest!==digest(body))throw new ApiError('IDEMPOTENCY_CONFLICT');return {value:JSON.parse(old.dto) as T};
  }
  write<T>(actor:Actor,key:string,body:unknown,action:()=>T):T{
    if(!/^[A-Za-z0-9._:-]{16,128}$/.test(key))throw new ApiError('VALIDATION_FAILED',{message:'操作需要有效请求标识'});
    return this.db.withTransaction(()=>{if(this.robot.session(actor.userId,actor.sessionId).version!==actor.version)throw new ApiError('SESSION_REVOKED');const hash=digest(body),old=this.db.queryOne<{digest:string;dto:string}>('SELECT digest,dto FROM campus_requests WHERE owner_id=? AND request_key=?',actor.userId,key);
      if(old){if(old.digest!==hash)throw new ApiError('IDEMPOTENCY_CONFLICT');return JSON.parse(old.dto) as T;}
      const value=action();this.db.execute('INSERT INTO campus_requests VALUES (?,?,?,?)',actor.userId,key,hash,JSON.stringify(value));return value;
    });
  }
  reminders(user:string){return this.rows<StoredReminder>('reminder',user).map(publicReminder).sort((a,b)=>a.triggerAt.localeCompare(b.triggerAt));}
  deliveries(user:string){return this.db.getDb().prepare('SELECT dto FROM campus_deliveries WHERE owner_id=? ORDER BY scheduled_at DESC LIMIT 100').all(user).map(r=>JSON.parse(String(r.dto)));}
  async createReminder(actor:Actor,raw:unknown,key:string){
    const body=reminderCreate.parse(raw);
    const replay=this.replay<CampusReminder>(actor,key,{action:'createReminder',body});if(replay)return replay.value;
    return this.commitReminder(actor,await this.prepareReminder(actor,body),key);
  }
  async prepareReminder(actor:Actor,raw:unknown){
    const body=reminderCreate.parse(raw);
    if(Date.parse(body.triggerAt)<=Date.now())throw new ApiError('VALIDATION_FAILED',{message:'请选择未来的提醒时间'});
    if(body.repeat==='custom'&&!body.recurrence)throw new ApiError('VALIDATION_FAILED',{message:'请设置自定义重复规则'});
    if(body.recurrence?.untilDate&&body.recurrence.untilDate<academicLocalParts(body.triggerAt,'Asia/Shanghai').date)throw new ApiError('VALIDATION_FAILED',{message:'结束日期不能早于首次提醒日期'});
    if(body.repeat==='custom'&&body.recurrence?.unit==='week'&&!body.recurrence.weekdays.length)throw new ApiError('VALIDATION_FAILED',{message:'请至少选择一个重复星期'});
    if(body.taskId)this.assistant.registry.academic.get('task',body.taskId,actor.userId);
    if(body.robotSpeech&&body.title.length+body.note.length>180)throw new ApiError('VALIDATION_FAILED',{message:'机器人播报请将标题和说明合计控制在180字以内，较长内容可保存在网页提醒中'});
    const device=body.robotSpeech?await this.robot.authorize(actor,body.deviceSessionId??'','audio.play'):null;
    return {body,device};
  }
  commitReminder(actor:Actor,prepared:Awaited<ReturnType<CampusService['prepareReminder']>>,key:string){
    const {body,device}=prepared;
    if(Date.parse(body.triggerAt)<=Date.now())throw new ApiError('VALIDATION_FAILED',{message:'提醒时间已过去，请重新设置'});
    return this.write(actor,key,{action:'createReminder',body},()=>{
      if(body.taskId)this.assistant.registry.academic.get('task',body.taskId,actor.userId);
      this.checkPreparedGrant(prepared);
      const value:StoredReminder={...body,id:uid('reminder'),version:1,state:'active',createdAt:at(),source:'manual',sourceId:null,webDeliveredAt:null,readAt:null,robotState:body.robotSpeech?'pending':'disabled',robotMessage:body.robotSpeech?'等待到时播报':'未启用机器人播报',robotDeliveredAt:null,commandId:null,occurrence:1,authority:body.robotSpeech?actor:null,epoch:device?.robot.connectionEpoch??null,grantId:device?.grant.grantId??null,grantRevision:device?.grant.grantRevision??null,nextAttemptAt:0};
      value.scheduleAnchorAt=body.triggerAt;this.put('reminder',actor.userId,value);return publicReminder(value);
    });
  }
  private checkPreparedGrant(prepared:Awaited<ReturnType<CampusService['prepareReminder']>>){
    if(!prepared.body.robotSpeech)return;const device=prepared.device;
    const grant=device?.grant.grantId?this.robot.repo.grant(device.grant.grantId):null;
    if(!grant||grant.dto.state!=='active'||grant.dto.version!==device?.grant.grantRevision||grant.epoch!==device.robot.connectionEpoch)throw new ApiError('FORBIDDEN',{message:'机器人授权已变化，请重新检查连接后再保存'});
  }
  commitReminderUpdate(actor:Actor,id:string,expectedVersion:number,prepared:Awaited<ReturnType<CampusService['prepareReminder']>>,key:string){
    const {body,device}=prepared;
    return this.write(actor,key,{action:'updateReminder',id,expectedVersion,body},()=>{
      const value=this.get<StoredReminder>('reminder',actor.userId,id);if(value.version!==expectedVersion)conflict();
      if(value.source!=='manual'||value.state!=='active')throw new ApiError('VALIDATION_FAILED',{message:'仅可修改未结束的个人提醒'});
      if(['preparing','playing','unknown'].includes(value.robotState))throw new ApiError('VERSION_CONFLICT',{message:'播报正在执行或结果未知，不能修改'});
      if(Date.parse(body.triggerAt)<=Date.now())throw new ApiError('VALIDATION_FAILED',{message:'提醒时间已过去'});
      if(body.taskId)this.assistant.registry.academic.get('task',body.taskId,actor.userId);this.checkPreparedGrant(prepared);
      if(value.webDeliveredAt||value.robotDeliveredAt)this.archive(actor.userId,value);
      const updated:StoredReminder={...value,...body,version:value.version+1,occurrence:value.occurrence+1,webDeliveredAt:null,readAt:null,commandId:null,robotDeliveredAt:null,robotState:body.robotSpeech?'pending':'disabled',robotMessage:'已修改，等待到时提醒',authority:body.robotSpeech?actor:null,epoch:device?.robot.connectionEpoch??null,grantId:device?.grant.grantId??null,grantRevision:device?.grant.grantRevision??null,nextAttemptAt:0,scheduleAnchorAt:body.triggerAt};
      this.put('reminder',actor.userId,updated);return publicReminder(updated);
    });
  }
  async changeReminder(actor:Actor,id:string,raw:unknown,key:string){
    const body=z.object({expectedVersion:z.number().int().positive(),action:z.enum(['complete','cancel','snooze','read','retry']),minutes:z.number().int().min(1).max(1440).optional(),deviceSessionId:z.string().max(96).optional()}).strict().parse(raw);
    const replay=this.replay<CampusReminder>(actor,key,{id,body});if(replay)return replay.value;
    const original=this.get<StoredReminder>('reminder',actor.userId,id);
    if(original.version!==body.expectedVersion)conflict();
    if(['preparing','playing','unknown'].includes(original.robotState)&&body.action!=='read')throw new ApiError('VERSION_CONFLICT',{message:'播报正在执行或结果待确认，请先核对原命令，不会重复播放'});
    let retryDevice:Awaited<ReturnType<RobotService['authorize']>>|null=null;
    if(body.deviceSessionId&&body.action!=='retry')throw new ApiError('VALIDATION_FAILED');
    if(body.action==='retry'){
      if(original.state!=='active'||!['failed','skipped'].includes(original.robotState))throw new ApiError('VALIDATION_FAILED',{message:'当前提醒不能重复播报'});
      const device=await this.robot.authorize(actor,body.deviceSessionId??original.deviceSessionId??'','audio.play');
      if(!body.deviceSessionId&&(device.robot.connectionEpoch!==original.epoch||device.grant.grantId!==original.grantId||device.grant.grantRevision!==original.grantRevision))throw new ApiError('FORBIDDEN',{message:'设备绑定或授权已变化，请选择使用当前机器人重试'});
      retryDevice=device;
    }
    return this.commitReminderChange(actor,id,body,key,retryDevice);
  }
  commitReminderChange(actor:Actor,id:string,body:{expectedVersion:number;action:'complete'|'cancel'|'snooze'|'read'|'retry';minutes?:number;deviceSessionId?:string},key:string,retryDevice:Awaited<ReturnType<RobotService['authorize']>>|null=null){
    if(body.action==='retry'&&!retryDevice)throw new ApiError('VALIDATION_FAILED',{message:'重新播报需要重新检查设备授权'});
    return this.write(actor,key,{id,body},()=>{const value=this.get<StoredReminder>('reminder',actor.userId,id);if(value.version!==body.expectedVersion)conflict();
      if(['preparing','playing','unknown'].includes(value.robotState)&&body.action!=='read')throw new ApiError('VERSION_CONFLICT',{message:'播报正在执行或结果待确认，请先核对原命令'});
      if(body.action==='read'){value.readAt=at();if(value.source==='assistant'&&value.sourceId)this.assistant.registry.extensions.acknowledge(actor.userId,value.sourceId);}
      if(body.action==='complete'||body.action==='cancel'){
        value.state=body.action==='complete'?'completed':'cancelled';
        if(value.source==='task'&&value.taskId){const linked=this.taskReminders.record(value.taskId,actor.userId)?.value;if(linked?.state==='active')this.taskReminders.write(value.taskId,actor.userId,{expectedVersion:linked.version,triggerAt:null,note:linked.note},`campus_cancel_${id}_${value.version}`);}
        if(value.source==='assistant'&&value.sourceId)this.assistant.registry.extensions.acknowledge(actor.userId,value.sourceId);
        if(value.source==='organization'&&value.sourceId){const linked=this.assistant.registry.organizations.reminder(value.sourceId,actor.userId);if(linked.state==='active')this.assistant.registry.organizations.cancelReminder(linked.id,actor.userId,linked.version);}
        if(value.robotState==='pending'){value.robotState='skipped';value.robotMessage='提醒已结束，未播报';}
      }
      if(body.action==='snooze'){
        if(value.source==='focus')throw new ApiError('VALIDATION_FAILED',{message:'计时阶段提醒随计时进度安排，不能单独延后；请暂停或调整计时'});
        if(value.state!=='active')throw new ApiError('VALIDATION_FAILED',{message:'已结束提醒不能延后'});
        if(value.webDeliveredAt)this.archive(actor.userId,value);
        value.triggerAt=new Date(Date.now()+(body.minutes??10)*60000).toISOString();value.webDeliveredAt=null;value.readAt=null;value.commandId=null;value.robotDeliveredAt=null;value.robotState=value.robotSpeech?'pending':'disabled';value.robotMessage='已延后';value.occurrence++;
        if(value.source==='task'&&value.taskId){const linked=this.taskReminders.record(value.taskId,actor.userId)?.value;if(linked)this.taskReminders.write(value.taskId,actor.userId,{expectedVersion:linked.version,triggerAt:value.triggerAt,note:linked.note},`campus_snooze_${id}_${value.version}`);}
        if(value.source==='organization'&&value.sourceId){const linked=this.assistant.registry.organizations.reminder(value.sourceId,actor.userId);this.assistant.registry.organizations.snoozeReminder(linked.id,actor.userId,linked.version,value.triggerAt);}
      }
      if(body.action==='retry'){value.authority=actor;if(retryDevice){value.deviceSessionId=retryDevice.deviceSessionId;value.epoch=retryDevice.robot.connectionEpoch;value.grantId=retryDevice.grant.grantId;value.grantRevision=retryDevice.grant.grantRevision;}value.robotState='pending';value.commandId=null;value.nextAttemptAt=0;value.attempt=(value.attempt??0)+1;value.robotMessage='已绑定当前机器人，等待重试播报';}
      value.version++;this.put('reminder',actor.userId,value);if(value.webDeliveredAt)this.archive(actor.userId,value);return publicReminder(value);
    });
  }
  reminder(user:string,id:string){return publicReminder(this.get<StoredReminder>('reminder',user,id));}
  reminderAnchor(user:string,id:string){const value=this.get<StoredReminder>('reminder',user,id);return {epoch:value.epoch,grantId:value.grantId,grantRevision:value.grantRevision};}
  /** Compensation changes a future schedule; delivery history remains immutable. */
  undoReminder(actor:Actor,id:string,expectedVersion:number,before:CampusReminder|null,key:string,anchor?:unknown){
    return this.write(actor,key,{action:'undoReminder',id,expectedVersion,before},()=>{
      const value=this.get<StoredReminder>('reminder',actor.userId,id);if(value.version!==expectedVersion)conflict();
      if(value.source!=='manual')throw new ApiError('VALIDATION_FAILED',{message:'请在原始模块修改此提醒'});
      if(['preparing','playing','unknown'].includes(value.robotState))throw new ApiError('VERSION_CONFLICT',{message:'当前播报正在执行或结果未知，不能撤销'});
      if(before){
        const binding=(anchor??value) as {epoch:string|null;grantId:string|null;grantRevision:number|null};
        if(before.robotSpeech){const grant=binding.grantId?this.robot.repo.grant(binding.grantId):null;if(!grant||grant.dto.state!=='active'||grant.dto.userId!==actor.userId||grant.dto.deviceSessionId!==before.deviceSessionId||grant.dto.version!==binding.grantRevision||grant.epoch!==binding.epoch)throw new ApiError('VERSION_CONFLICT',{message:'原机器人播报授权已变化，请用当前机器人重新设置提醒'});}
        if(before.state==='active'&&Date.parse(before.triggerAt)<=Date.now())throw new ApiError('VERSION_CONFLICT',{message:'原提醒时间已经过去，请设置新的时间'});
        if(value.webDeliveredAt||value.robotDeliveredAt)this.archive(actor.userId,value);
        const restored:StoredReminder={...value,...before,version:value.version+1,occurrence:Math.max(value.occurrence,before.occurrence)+1,webDeliveredAt:null,readAt:null,commandId:null,robotDeliveredAt:null,robotState:before.robotSpeech?'pending':'disabled',robotMessage:'已撤销上次修改，等待原定时间',nextAttemptAt:0,scheduleAnchorAt:before.triggerAt,authority:before.robotSpeech?actor:null,epoch:before.robotSpeech?binding.epoch:null,grantId:before.robotSpeech?binding.grantId:null,grantRevision:before.robotSpeech?binding.grantRevision:null};
        this.put('reminder',actor.userId,restored);return publicReminder(restored);
      }
      value.state='cancelled';value.version++;if(value.robotState==='pending')value.robotState='skipped';value.robotMessage=value.robotDeliveredAt?'已取消后续提醒；已播放的声音无法撤回':'已撤销创建，后续不再提醒';this.put('reminder',actor.userId,value);return publicReminder(value);
    });
  }
  cancelLinkedReminders(user:string,taskId:string,message='关联任务创建已撤销，后续不再提醒'){
    const rows=this.rows<StoredReminder>('reminder',user).filter(r=>r.taskId===taskId&&r.state==='active');
    if(rows.some(r=>['preparing','playing','unknown'].includes(r.robotState)))throw new ApiError('VERSION_CONFLICT',{message:'关联提醒正在播报或结果未知，请等待回执后撤销'});
    for(const value of rows){value.state='cancelled';value.version++;if(value.robotState==='pending')value.robotState='skipped';value.robotMessage=message;this.put('reminder',user,value);}
  }
  private archive(user:string,value:StoredReminder){this.db.execute('INSERT INTO campus_deliveries VALUES (?,?,?,?,?) ON CONFLICT(reminder_id,occurrence) DO UPDATE SET dto=excluded.dto',value.id,user,value.occurrence,value.triggerAt,JSON.stringify(publicReminder(value)));}
  queueFocusFeedback(user:string,focus:Record<string,unknown>,stage:FocusFeedbackStage){
    const prefixes:Record<FocusFeedbackStage,string>={started:'start',joined:'join',midpoint:'midpoint',soon:'soon',paused:'pause',resumed:'resume',completed:'notice',stopped:'stopped'};
    const transition=['joined','paused','resumed'].includes(stage);
    const id=`focus_${prefixes[stage]}_${focus.id}${transition?`_${focus.version}`:''}`;
    if(this.db.queryOne('SELECT id FROM campus_records WHERE id=?',id))return;
    const titles:Record<FocusFeedbackStage,string>={started:'专注开始',joined:'陪伴开启',midpoint:'专注已过半',soon:'专注即将结束',paused:'专注暂停',resumed:'专注继续',completed:'专注结束',stopped:'专注提前结束'};
    const now=at(),binding=this.companion.decorate(user,String(focus.id),stage);
    // Lifecycle feedback is useful only when speech has explicitly been enabled.
    if(['started','joined','paused','resumed','stopped'].includes(stage)&&!('robotSpeech' in binding))return;
    const value:StoredReminder={id,version:1,title:`${titles[stage]}：${focus.title}`,note:focusFeedbackText(stage,focus as unknown as FocusTiming),triggerAt:stage==='completed'||stage==='stopped'?String(focus.finishedAt):now,repeat:'once',taskId:null,robotSpeech:false,deviceSessionId:null,state:'active',createdAt:now,source:'focus',sourceId:String(focus.id),webDeliveredAt:null,readAt:null,robotState:'disabled',robotMessage:'网页提醒',robotDeliveredAt:null,commandId:null,occurrence:1,authority:null,epoch:null,grantId:null,grantRevision:null,nextAttemptAt:0,focusFeedback:{stage,focusVersion:Number(focus.version)}};
    if(Date.now()-Date.parse(value.triggerAt)<5*60000)Object.assign(value,binding);this.put('reminder',user,value);
  }
  private focusFeedbackCurrent(user:string,value:StoredReminder){
    const marker=value.focusFeedback;if(!marker)return true;
    const row=this.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE id=? AND owner_id=?',value.sourceId,user);
    if(!row)return false;const focus=JSON.parse(row.dto) as FocusTiming & {version:number};
    const elapsed=focusElapsedSeconds(focus),total=focus.durationMinutes*60;
    if(marker.stage==='completed'||marker.stage==='stopped')return focus.state==='finished'&&Date.now()-Date.parse(value.triggerAt)<(marker.stage==='completed'?5*60000:60000);
    if(['started','joined','paused','resumed'].includes(marker.stage))return focus.version===marker.focusVersion&&focus.state===(marker.stage==='paused'?'paused':'running')&&Date.now()-Date.parse(value.triggerAt)<60000;
    const plan=focusFeedbackPlan(focus.durationMinutes,focus.remindBeforeMinutes),index=plan.findIndex(v=>v.stage===marker.stage);
    if(index<0)return false;const target=plan[index]!.elapsedSeconds,deadline=Math.min(total,target+60,plan[index+1]?.elapsedSeconds??total);
    return focus.state==='running'&&elapsed>=target&&elapsed<deadline;
  }
  private importReminders(user:string){
    const entries:{id:string;title:string;triggerAt:string;source:CampusReminder['source'];sourceId:string;taskId:string|null}[]=[];
    for(const value of this.taskReminders.list(user))if(value.state==='active'&&value.triggerAt){const task=this.assistant.registry.academic.get<Task>('task',value.taskId,user);entries.push({id:`task_notice_${digest([value.id,value.triggerAt]).slice(0,24)}`,title:task.title,triggerAt:value.triggerAt,source:'task',sourceId:value.id,taskId:task.id});}
    for(const value of this.assistant.registry.extensions.notices(user))entries.push({id:`assistant_notice_${value.id}`,title:String(value.title),triggerAt:String(value.triggerAt),source:'assistant',sourceId:String(value.id),taskId:null});
    for(const row of this.db.getDb().prepare("SELECT dto FROM assistant_focus WHERE owner_id=? AND json_extract(dto,'$.state')='finished' ORDER BY rowid DESC LIMIT 100").all(user)){
      const focus=JSON.parse(String(row.dto));
      if(focus.elapsedSeconds>=focus.durationMinutes*60){
        // Keep the original completion timestamp and fixed ID for older sessions too.
        this.queueFocusFeedback(user,focus,'completed');
      }else if(Date.now()-Date.parse(focus.finishedAt)<60000)this.queueFocusFeedback(user,focus,'stopped');
    }
    for(const org of this.assistant.registry.organizations.organizations(user))for(const value of this.assistant.registry.organizations.inbox(org.id,user))if(!value.acknowledgedAt)entries.push({id:`org_notice_${digest(value.reminderId).slice(0,24)}`,title:value.title,triggerAt:value.triggerAt,source:'organization',sourceId:value.reminderId,taskId:null});
    for(const entry of entries){if(this.db.queryOne('SELECT id FROM campus_records WHERE id=?',entry.id)||this.rows<StoredReminder>('reminder',user).some(v=>v.state==='active'&&v.sourceId===entry.sourceId&&v.source===entry.source&&v.triggerAt===entry.triggerAt))continue;const value:StoredReminder={...entry,version:1,note:'',repeat:'once',robotSpeech:false,deviceSessionId:null,state:'active',createdAt:at(),webDeliveredAt:null,readAt:null,robotState:'disabled',robotMessage:'原模块提醒，仅在网页显示',robotDeliveredAt:null,commandId:null,occurrence:1,authority:null,epoch:null,grantId:null,grantRevision:null,nextAttemptAt:0};if(entry.source==='focus')Object.assign(value,this.companion.decorate(user,entry.sourceId));this.put('reminder',user,value);}
    for(const value of this.rows<StoredReminder>('reminder',user))if(value.state==='active'&&!this.broadcasting.has(value.id)&&!['preparing','playing','unknown'].includes(value.robotState)&&!this.eligible(user,value)){
      value.state='cancelled';value.version++;if(value.robotState==='pending')value.robotState='skipped';value.robotMessage=value.focusFeedback?'专注阶段已变化或已过时，跳过旧播报':'关联事项已完成、取消或不可访问';this.put('reminder',user,value);if(value.webDeliveredAt)this.archive(user,value);
    }
  }
  overview(actor:Actor){
    this.importReminders(actor.userId);
    const date=academicLocalParts(at(),'Asia/Shanghai').date,calendar=this.calendar.window(actor.userId,{from:date,to:addAcademicDays(date,1),timezone:'Asia/Shanghai'});
    const tasks=calendar.tasks.filter(v=>!['done','cancelled'].includes(v.status)),activeTasks=new Set(tasks.map(v=>v.id));
    return {date,generatedAt:at(),timezone:'Asia/Shanghai',agenda:calendar.items.filter(v=>!v.cancelled&&(v.source!=='task'||activeTasks.has(v.sourceId))),tasks,studyTasks:(this.assistant.registry.academic.list('task',actor.userId,{}) as Task[]).filter(v=>!['done','cancelled'].includes(v.status)).slice(0,100),reminders:this.reminders(actor.userId),deliveries:this.deliveries(actor.userId),articles:this.articles(actor.userId),subscriptions:this.rows<CampusSubscription>('subscription',actor.userId),focus:(()=>{const focus=this.assistant.registry.extensions.focus(actor.userId);return focus?{...focus,companion:this.companion.view(actor.userId,String(focus.id))}:null;})(),resources:this.studyResources(actor.userId),reviews:this.rows<StoredQuiz>('quiz',actor.userId).map(v=>({id:v.id,title:v.title,createdAt:v.createdAt,nextReviewAt:v.nextReviewAt,questions:v.questions.length,completed:v.completed}))};
  }
  private eligible(user:string,value:StoredReminder){
    const userRow=this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'",user);if(!userRow)return false;
    if(value.source==='automation'&&(!value.automation||!this.automation.eligible(user,value.automation)))return false;
    if(value.taskId){try{const task=this.assistant.registry.academic.get<Task>('task',value.taskId,user);if(['done','cancelled'].includes(task.status))return false;
      if(value.source==='task'){const link=this.taskReminders.record(value.taskId,user)?.value;if(!link||link.state!=='active'||link.triggerAt!==value.triggerAt)return false;}
    }catch{return false;}}
    if(value.source==='organization'&&!this.assistant.registry.organizations.reminders(user).some(v=>v.id===value.sourceId&&v.state==='active'&&v.triggerAt===value.triggerAt))return false;
    // Submitted commands must retain their receipt even if the timer subsequently changes.
    const needsDelivery=!value.webDeliveredAt||['pending','preparing'].includes(value.robotState);
    if(value.source==='focus'&&!value.commandId&&needsDelivery){if(!this.focusFeedbackCurrent(user,value))return false;if(!value.focusFeedback&&value.id.startsWith('focus_soon_')){const row=this.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE id=? AND owner_id=?',value.sourceId,user);if(!row||JSON.parse(row.dto).state!=='running')return false;}}
    if(value.source==='assistant'&&!this.db.queryOne('SELECT id FROM assistant_notices WHERE id=? AND owner_id=?',value.sourceId,user))return false;
    return true;
  }
  async tick(){
    if(this.ticking||this.closing)return;this.ticking=true;
    try{
      for(const row of this.db.getDb().prepare("SELECT owner_id,dto FROM assistant_focus WHERE json_extract(dto,'$.state') IN ('running','paused') LIMIT 1000").all()){
        const focus=JSON.parse(String(row.dto)),user=String(row.owner_id);
        this.companion.observe(user,focus);
        if(focus.state==='paused')continue;
        const elapsed=focusElapsedSeconds(focus),remaining=focus.durationMinutes*60-elapsed;
        if(remaining<=0){this.assistant.registry.extensions.focusWrite(user,'finish',{id:focus.id,expectedVersion:focus.version});this.importReminders(user);}
        else for(const milestone of focusFeedbackPlan(focus.durationMinutes,focus.remindBeforeMinutes))if(elapsed>=milestone.elapsedSeconds&&elapsed<milestone.elapsedSeconds+60)this.queueFocusFeedback(user,focus,milestone.stage);
      }
      if(Date.now()-this.lastImport>30000){this.lastImport=Date.now();this.automation.tick();for(const row of this.db.getDb().prepare("SELECT id FROM users WHERE status='active' LIMIT 1000").all())try{this.importReminders(String(row.id));}catch{logger.warn('Campus source reminders unavailable');}}
      const rows=this.db.getDb().prepare("SELECT owner_id,dto FROM campus_records WHERE kind='reminder' AND json_extract(dto,'$.state')='active' AND json_extract(dto,'$.triggerAt')<=? AND (json_extract(dto,'$.webDeliveredAt') IS NULL OR json_extract(dto,'$.robotState') IN ('pending','playing','unknown') OR json_extract(dto,'$.repeat')!='once') ORDER BY (json_extract(dto,'$.webDeliveredAt') IS NOT NULL),json_extract(dto,'$.triggerAt') LIMIT 100").all(at());
      for(const row of rows){const user=String(row.owner_id),value=JSON.parse(String(row.dto)) as StoredReminder;
        if(!this.eligible(user,value)){value.state='cancelled';value.version++;value.robotState='skipped';value.robotMessage=value.focusFeedback?'专注阶段已变化或已过时，跳过旧播报':'关联事项已完成、取消或不可访问';this.put('reminder',user,value);if(value.webDeliveredAt)this.archive(user,value);continue;}
        if(!value.webDeliveredAt){value.webDeliveredAt=at();value.version++;this.put('reminder',user,value);this.archive(user,value);}
        if(value.robotSpeech&&value.robotState==='pending'&&value.nextAttemptAt<=Date.now()&&this.work.size===0){const work=this.broadcast(user,value).finally(()=>this.work.delete(work));this.work.add(work);}
        if(!this.broadcasting.has(value.id)&&value.commandId&&['playing','unknown'].includes(value.robotState)){const cmd=this.robot.repo.command(value.commandId);if(cmd){const result=this.robot.repo.dto(cmd);if(result.execution.state==='succeeded'&&result.state==='succeeded'){value.robotState='delivered';value.robotDeliveredAt=result.execution.completedAt;value.robotMessage='设备已确认播放完成';value.version++;this.put('reminder',user,value);this.archive(user,value);}else if(['failed','cancelled','expired'].includes(result.state)){value.robotState='failed';value.robotMessage=result.error?.message??'设备未完成播放';value.version++;this.put('reminder',user,value);this.archive(user,value);}}}
        const finished=['disabled','delivered','failed','skipped'].includes(value.robotState);
        if(!this.broadcasting.has(value.id)&&value.repeat!=='once'&&finished&&value.webDeliveredAt){
          this.archive(user,value);value.scheduleAnchorAt??=value.triggerAt;
          const next=nextCampusReminderAt(value,value.scheduleAnchorAt,Date.now());
          if(next){value.triggerAt=next;value.occurrence++;value.webDeliveredAt=null;value.readAt=null;value.commandId=null;value.robotDeliveredAt=null;value.robotState=value.robotSpeech?'pending':'disabled';value.robotMessage='等待下一次提醒';}else{value.state='completed';}
          value.version++;this.put('reminder',user,value);
        }
      }
      if(this.work.size===0&&!this.db.queryOne("SELECT id FROM campus_records WHERE kind='reminder' AND json_extract(dto,'$.state')='active' AND json_extract(dto,'$.robotState') IN ('pending','preparing','playing','unknown') AND json_extract(dto,'$.triggerAt')<=? LIMIT 1",at())){const work=this.companion.tick().finally(()=>this.work.delete(work));this.work.add(work);}
      for(const row of this.db.getDb().prepare("SELECT owner_id,dto FROM campus_records WHERE kind='subscription' AND json_extract(dto,'$.enabled')=1 LIMIT 100").all()){
        const source=JSON.parse(String(row.dto)) as CampusSubscription;if(!this.fetching.has(source.id)&&(!source.lastCheckedAt||Date.now()-Date.parse(source.lastCheckedAt)>source.intervalMinutes*60000)&&this.fetching.size<2)void this.refreshSource(String(row.owner_id),source.id).catch(()=>{});
      }
    }catch(error){logger.error('Campus scheduler failed',{category:error instanceof Error?error.name:'unknown'});}finally{this.ticking=false;}
  }
  private async broadcast(user:string,original:StoredReminder){
    this.broadcasting.add(original.id);
    const controller=new AbortController();this.controllers.add(controller);let mediaId:string|null=null;
    const deviceIdle=(deviceSessionId:string,epoch:string)=>{if(this.db.queryOne("SELECT id FROM robot_commands WHERE json_extract(dto,'$.deviceSessionId')=? AND json_extract(dto,'$.connectionEpoch')=? AND json_extract(dto,'$.state') NOT IN ('succeeded','failed','cancelled','expired') AND COALESCE(json_extract(dto,'$.resourceRelease.state'),'')<>'released' LIMIT 1",deviceSessionId,epoch))throw new RobotError('RESOURCE_BUSY','等待当前设备操作结束后播报');};
    const live=()=>{const value=this.get<StoredReminder>('reminder',user,original.id);if(value.state!=='active'||value.occurrence!==original.occurrence||!this.eligible(user,value))throw new ApiError('FORBIDDEN',{message:'提醒或关联事项已变化'});return value;};
    try{
      if(!original.authority)throw new ApiError('FORBIDDEN',{message:'播报没有有效设备授权'});
      const actor=this.robot.session(user,original.authority.sessionId);
      if(actor.version!==original.authority.version)throw new ApiError('SESSION_REVOKED');
      const status=await this.robot.authorize(actor,original.deviceSessionId??'','audio.play');
      if(status.robot.connectionEpoch!==original.epoch||status.grant.grantId!==original.grantId||status.grant.grantRevision!==original.grantRevision)throw new ApiError('FORBIDDEN',{message:'设备连接或授权已变化，请重新创建播报提醒'});
      deviceIdle(original.deviceSessionId!,original.epoch!);
      this.voice.assertAnnouncementAvailable(actor);
      let value=live();value.robotState='preparing';value.robotMessage='正在准备提醒声音';value.version++;this.put('reminder',user,value);
      const focusRow=value.focusFeedback?this.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE id=? AND owner_id=?',value.sourceId,user):null;
      const speechText=value.focusFeedback&&focusRow?focusFeedbackText(value.focusFeedback.stage,JSON.parse(focusRow.dto)):reminderAnnouncementText(value);
      const prepared=await this.voice.synthesizeAnnouncement(actor,speechText,controller.signal);
      value=live();
      mediaId=uid('notice_audio');const normalized=normalizeTtsWav(prepared.wav),checksum=createHash('sha256').update(normalized).digest('hex');
      const createdAt=at();this.db.execute('INSERT INTO robot_media VALUES (?,?,?,?,?)',mediaId,user,uid('notice_media'),JSON.stringify({id:mediaId,version:1,ownerUserId:user,commandId:null,kind:'wav',mimeType:'audio/wav',sizeBytes:normalized.length,sha256:checksum,createdAt,updatedAt:createdAt,retainedUntil:new Date(Date.now()+3600000).toISOString(),contentUrl:`/api/v1/device-media/${mediaId}`,quality:null}),normalized);
      prepared.assertSettingsCurrent();await this.voice.withAnnouncement(actor,async()=>{
        live();const fresh=await this.robot.authorize(actor,original.deviceSessionId!,'audio.play');if(fresh.robot.connectionEpoch!==original.epoch||fresh.grant.grantId!==original.grantId||fresh.grant.grantRevision!==original.grantRevision)throw new ApiError('FORBIDDEN',{message:'准备声音期间设备连接或授权已变化'});
        deviceIdle(original.deviceSessionId!,original.epoch!);prepared.assertSettingsCurrent();
        const command=await this.robot.submit(actor,{deviceSessionId:original.deviceSessionId!,type:'audio.play',payload:{mediaId:mediaId!}},`notice_${original.id}_${original.occurrence}_${original.attempt??0}`);
        value=live();value.commandId=command.id;value.robotState=command.state==='unknown'?'unknown':'playing';value.robotMessage=command.state==='unknown'?'投递结果待确认，不会自动重播':'正在机器人上播放';value.version++;this.put('reminder',user,value);this.archive(user,value);
        const deadline=Math.min(Date.now()+95000,Date.parse(command.expiresAt)+1000);
        while(Date.now()<deadline){controller.signal.throwIfAborted();value=live();const result=this.robot.command(actor,command.id);if(result.execution.state==='succeeded'&&result.state==='succeeded'){value.robotState='delivered';value.robotDeliveredAt=result.execution.completedAt;value.robotMessage='设备已确认播放完成';value.version++;this.put('reminder',user,value);this.archive(user,value);return;}
          if(['failed','cancelled','expired'].includes(result.state)){value.robotState='failed';value.robotMessage=result.error?.message??'设备未完成播放';value.version++;this.put('reminder',user,value);this.archive(user,value);throw new RobotError('COMMAND_RESULT_UNKNOWN',value.robotMessage);}
          if(result.state==='unknown')throw new RobotError('COMMAND_RESULT_UNKNOWN',result.error?.message??'播放结果未确认');
          await new Promise<void>(resolve=>setTimeout(resolve,250));
        }
        throw new RobotError('COMMAND_RESULT_UNKNOWN','播放完成回执超时，不会自动重复播报');
      });
      this.db.execute('DELETE FROM robot_media WHERE id=? AND user_id=?',mediaId,user);
    }catch(error){
      const value=this.get<StoredReminder>('reminder',user,original.id);
      if(value.state!=='active'||value.occurrence!==original.occurrence)return;
      const retryable=error instanceof RobotError&&['RESOURCE_BUSY','STATUS_STALE','CONNECTOR_UNAVAILABLE'].includes(error.code);
      if(retryable&&!value.commandId&&Date.now()-Date.parse(value.triggerAt)<5*60000){value.robotState='pending';value.nextAttemptAt=Date.now()+5000;value.robotMessage=error.code==='RESOURCE_BUSY'?'等待当前对话或动作结束后播报':'设备暂未就绪，5分钟内等待恢复';}
      else{value.robotState=value.commandId&&value.robotState!=='failed'?'unknown':'failed';value.robotMessage=error instanceof Error?error.message.slice(0,300):'播报失败';}
      value.version++;this.put('reminder',user,value);this.archive(user,value);
    }finally{if(mediaId)this.db.execute('DELETE FROM robot_media WHERE id=? AND user_id=?',mediaId,user);this.controllers.delete(controller);this.broadcasting.delete(original.id);}
  }
  private sourceUrl(raw:string){let url:URL;try{url=new URL(raw);}catch{throw new ApiError('VALIDATION_FAILED',{message:'请填写有效订阅地址'});}const base=new URL(url);base.search='';endpointUrl(base.href);if(url.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw new ApiError('VALIDATION_FAILED',{message:'订阅来源须为公开 HTTPS 地址'});return url;}
  saveSource(actor:Actor,id:string|null,raw:unknown,key:string){const input=id?subscriptionInput.extend({expectedVersion:z.number().int().positive()}).parse(raw):subscriptionInput.parse(raw);this.sourceUrl(input.url);
    return this.write(actor,key,{action:'source',id,input},()=>{const old=id?this.get<CampusSubscription>('subscription',actor.userId,id):null;if(old&&old.version!==('expectedVersion' in input?input.expectedVersion:0))conflict();const {expectedVersion:_,...body}=input as typeof input & {expectedVersion?:number};const value:CampusSubscription={...body,id:id??uid('source'),version:(old?.version??0)+1,lastCheckedAt:old?.lastCheckedAt??null,lastSuccessAt:old?.lastSuccessAt??null,error:null};this.put('subscription',actor.userId,value);return value;});}
  refreshSource(user:string,id:string){
    if(this.closing)return Promise.reject(new ApiError('VERSION_CONFLICT',{message:'服务正在关闭'}));
    const work=this.fetchSource(user,id).finally(()=>this.sourceWork.delete(work));this.sourceWork.add(work);return work;
  }
  private async fetchSource(user:string,id:string){
    if(this.fetching.has(id))throw new ApiError('VERSION_CONFLICT',{message:'该来源正在更新'});
    if(this.fetching.size>=2)throw new ApiError('RATE_LIMITED',{status:429,message:'正在更新其他来源，请稍后重试'});
    const source=this.get<CampusSubscription>('subscription',user,id);if(!source.enabled)throw new ApiError('VALIDATION_FAILED',{message:'请先启用订阅'});
    this.fetching.add(id);const controller=new AbortController();this.controllers.add(controller);
    try{
      const url=this.sourceUrl(source.url),base=new URL('/',url),response=await providerFetch(base,{allowQuery:true})(url,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),headers:{Accept:'application/rss+xml, application/atom+xml, application/json, text/xml'}});
      if(!response.ok)throw new Error(`来源返回 HTTP ${response.status}`);const body=(await boundedBytes(response,512*1024)).toString('utf8');
      let entries:{title:string;content:string;url:string;publishedAt:string|null}[]=[];
      if(source.format==='rss'){if(/<!DOCTYPE|<!ENTITY/i.test(body))throw new Error('不接受包含外部实体的订阅文件');const feed=await new Parser().parseString(body);entries=feed.items.slice(0,100).map(v=>({title:v.title??'',content:plain(v.contentSnippet??v.content??''),url:v.link??'',publishedAt:v.isoDate&&!Number.isNaN(Date.parse(v.isoDate))?new Date(v.isoDate).toISOString():null}));}
      else{entries=z.object({items:z.array(z.object({title:z.string().min(1).max(200),content:z.string().max(30000).default(''),url:z.string().url(),publishedAt:z.string().datetime().nullable().default(null)})).max(100)}).parse(JSON.parse(body)).items;}
      this.db.withTransaction(()=>{const latest=this.get<CampusSubscription>('subscription',user,id);if(latest.version!==source.version||!latest.enabled)conflict();
        for(const item of entries){if(!item.title||!item.url)continue;const link=new URL(item.url,url);if(link.protocol!=='https:'||link.username||link.password)continue;const articleId=`article_${digest([user,id,link.href]).slice(0,32)}`;const row=this.db.queryOne<{dto:string}>('SELECT dto FROM campus_records WHERE id=?',articleId);const old=row?JSON.parse(row.dto) as CampusArticle:null;const value:CampusArticle={id:articleId,title:plain(item.title).slice(0,200),content:item.content.slice(0,30000),sourceUrl:link.href,sourceName:source.name,sourceId:id,publishedAt:item.publishedAt,updatedAt:old&&old.title===plain(item.title).slice(0,200)&&old.content===item.content.slice(0,30000)?old.updatedAt:at(),readAt:old?.readAt??null,sourceType:'subscription'};this.put('article',user,{...value,version:1});}
        latest.lastCheckedAt=at();latest.lastSuccessAt=at();latest.error=null;latest.version++;this.put('subscription',user,latest);
      });
    }catch(error){const latest=this.get<CampusSubscription>('subscription',user,id);if(latest.version===source.version){latest.lastCheckedAt=at();latest.error=error instanceof Error?error.message.slice(0,200):'来源更新失败';latest.version++;this.put('subscription',user,latest);}throw error;
    }finally{this.controllers.delete(controller);this.fetching.delete(id);}
    return this.get<CampusSubscription>('subscription',user,id);
  }
  articles(user:string){const own=this.rows<CampusArticle & {version:number}>('article',user).map(({version:_,...value})=>value);const registered=this.assistant.registry.extensions.information(user).filter(v=>v.sourceType!=='user_subscribed').map(v=>({id:String(v.id),title:String(v.title),content:String(v.content??''),sourceUrl:String(v.sourceUrl),sourceName:v.sourceType==='visible_organization'?'组织公告':'已登记来源',sourceId:null,publishedAt:String(v.createdAt??v.date),updatedAt:String(v.updatedAt??v.createdAt??v.date),readAt:this.db.queryOne('SELECT id FROM campus_records WHERE id=? AND owner_id=? AND kind=?',`read_${v.id}`,user,'read')?at():null,sourceType:String(v.sourceType)}));return [...own,...registered].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,100);}
  readArticle(actor:Actor,id:string,key:string){return this.write(actor,key,{action:'readArticle',id},()=>{const article=this.articles(actor.userId).find(v=>v.id===id);if(!article)throw new ApiError('NOT_FOUND');if(article.sourceId)this.put('article',actor.userId,{...article,version:1,readAt:at()});else this.put('read',actor.userId,{id:`read_${id}`,version:1});return {id,readAt:at()};});}
  studyResources(user:string){return this.assistant.registry.resources.listResources(user,{limit:100}).items.map(resource=>{const text=this.db.queryOne<{resource_version:number;updated_at:string}>('SELECT resource_version,updated_at FROM assistant_resource_text WHERE owner_id=? AND resource_id=?',user,resource.id);return {id:resource.id,title:resource.title,version:resource.version,updatedAt:text?.updated_at??resource.updatedAt,textAvailable:!!text&&text.resource_version===resource.version};});}
  createQuiz(actor:Actor,raw:unknown,key:string){const body=quizCreate.parse(raw);return this.write(actor,key,{action:'quiz',body},()=>{
    const resource=this.assistant.registry.resources.getResource(actor.userId,body.resourceId),row=this.db.queryOne<{content:string;resource_version:number;version:number}>('SELECT content,resource_version,version FROM assistant_resource_text WHERE resource_id=? AND owner_id=?',body.resourceId,actor.userId);
    if(!row||row.resource_version!==resource.version)throw new ApiError('VALIDATION_FAILED',{message:'请先在资料模块登记并核对正文，当前没有可用的资料正文'});
    const questions:StudyQuestion[]=[];const paragraphs=row.content.split(/\n\s*\n/);
    for(let i=0;i<paragraphs.length&&questions.length<body.limit;i++){const excerpt=paragraphs[i]!.trim().slice(0,600);const match=excerpt.match(/([\u4e00-\u9fffA-Za-z0-9]{2,16})\s*[：:]\s*([^\n]{4,100})/);if(!match)continue;questions.push({id:uid('question'),resourceId:resource.id,resourceVersion:resource.version,textVersion:row.version,paragraph:i+1,prompt:`根据资料，补全：${match[1]}：______`,answer:match[2]!,excerpt});}
    if(!questions.length)throw new ApiError('VALIDATION_FAILED',{message:'正文暂不适合自动填空，请加入“概念：解释”形式的知识点再生成小测'});
    const value={id:uid('quiz'),version:1,title:resource.title,createdAt:at(),nextReviewAt:new Date(Date.now()+86400000).toISOString(),completed:0,questions};this.put('quiz',actor.userId,value);return {...value,questions:questions.map(({answer:_,excerpt:__,...v})=>v)};
  });}
  private validQuestion(user:string,question:StudyQuestion){const resource=this.assistant.registry.resources.getResource(user,question.resourceId),text=this.db.queryOne<{version:number;resource_version:number}>('SELECT version,resource_version FROM assistant_resource_text WHERE owner_id=? AND resource_id=?',user,question.resourceId);if(resource.version!==question.resourceVersion||!text||text.resource_version!==resource.version||text.version!==question.textVersion)throw new ApiError('VERSION_CONFLICT',{message:'资料或正文已更新，请重新生成小测'});}
  quiz(user:string,id:string){const value=this.get<StoredQuiz>('quiz',user,id);for(const question of value.questions)this.validQuestion(user,question);const {attempts:_,...publicValue}=value;return {...publicValue,questions:value.questions.map(({answer:_,excerpt:__,...v})=>v)};}
  answerQuiz(actor:Actor,id:string,raw:unknown,key:string){const body=z.object({questionId:z.string().max(96),answer:z.string().max(1000),reveal:z.boolean().default(false)}).strict().parse(raw);return this.write(actor,key,{action:'answerQuiz',id,body},()=>{
    const quiz=this.get<StoredQuiz>('quiz',actor.userId,id),question=quiz.questions.find(v=>v.id===body.questionId);if(!question)throw new ApiError('NOT_FOUND');this.validQuestion(actor.userId,question);
    const normalized=(v:string)=>v.replace(/[\s，。；：、,.!?！?]/g,'').toLowerCase(),correct=!body.reveal&&normalized(body.answer)===normalized(question.answer);
    if(!body.reveal){quiz.attempts??={};quiz.attempts[question.id]={correct,answeredAt:at()};quiz.completed=Object.keys(quiz.attempts).length;quiz.nextReviewAt=new Date(Date.now()+(quiz.completed===quiz.questions.length&&Object.values(quiz.attempts).every(v=>v.correct)?3:1)*86400000).toISOString();quiz.version++;this.put('quiz',actor.userId,quiz);}
    return {correct:body.reveal?null:correct,expected:question.answer,excerpt:question.excerpt,paragraph:question.paragraph,resourceId:question.resourceId,resourceVersion:question.resourceVersion,textVersion:question.textVersion,nextReviewAt:quiz.nextReviewAt,judgement:body.reveal?'查看原文，不计作答':'按原文匹配，可对照资料自行核对近义表述'};
  });}
  async shutdown(){this.closing=true;this.companion.close();if(this.timer)clearInterval(this.timer);for(const c of this.controllers)c.abort();await Promise.allSettled([...this.work,...this.sourceWork]);}
}

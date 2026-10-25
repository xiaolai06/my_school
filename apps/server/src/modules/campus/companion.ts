import {z,focusElapsedSeconds,focusFeedbackPlan,type FocusTiming,type FocusFeedbackStage,type DeviceStatus} from '@orulink/shared';
import {focusStart} from '../assistant/extensions.js';
import {ApiError} from '../../lib/http.js';
import {RobotError} from '../../integrations/robot/RobotClient.js';
import type {Actor} from '../devices/service.js';
import type {CampusService} from './service.js';

const options={robotCompanion:z.boolean().default(false),robotSpeech:z.boolean().default(false),withMotion:z.boolean().default(false),deviceSessionId:z.string().max(96).nullable().default(null)};
export const campusFocusStart=focusStart.extend(options).strict();
export const companionInput=z.object({...options,expectedVersion:z.number().int().positive()}).strict();
interface Companion {
 id:string;version:number;focusId:string;robotCompanion:boolean;robotSpeech:boolean;withMotion:boolean;deviceSessionId:string|null;
 authority:Actor;epoch:string;grantId:string;grantRevision:number;state:string;message:string;
 lastCueAt:number;lastPhase:string;commandId:string|null;cue:number;
 observedState?:string;observedVersion?:number;speechEnabledElapsed?:number;
}
/** Explicitly enabled, sparse companion feedback. All actions use normal grants and receipts. */
export class CampusCompanion {
 private closing=false;
 constructor(private readonly service:CampusService){}
 private stored(user:string,focusId:string):Companion|null{
  const row=this.service.db.queryOne<{dto:string}>('SELECT dto FROM campus_records WHERE owner_id=? AND kind=? AND id=?',user,'companion',`companion_${focusId}`);
  return row?JSON.parse(row.dto):null;
 }
 private save(user:string,value:Companion){this.service.db.execute('INSERT INTO campus_records VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,dto=excluded.dto',value.id,user,'companion',value.version,JSON.stringify(value));}
 view(user:string,focusId:string){const value=this.stored(user,focusId);return value?{enabled:value.robotCompanion,robotSpeech:value.robotSpeech,withMotion:value.withMotion,state:value.state,message:value.message,commandId:value.commandId}:null;}
 private async device(actor:Actor,body:z.infer<typeof campusFocusStart>|z.infer<typeof companionInput>):Promise<DeviceStatus|null>{
  if(!body.robotCompanion){if(body.robotSpeech||body.withMotion)throw new ApiError('VALIDATION_FAILED',{message:'请先开启机器人陪伴'});return null;}
  const status=await this.service.robot.authorize(actor,body.deviceSessionId??'','expression.set');
  if(body.robotSpeech)await this.service.robot.authorize(actor,body.deviceSessionId??'','audio.play');
  if(body.withMotion)await this.service.robot.authorize(actor,body.deviceSessionId??'','motion.play');
  return status;
 }
 private install(actor:Actor,focusId:string,body:z.infer<typeof campusFocusStart>|z.infer<typeof companionInput>,device:DeviceStatus|null,newSession=false){
  const previous=this.stored(actor.userId,focusId);
  if(!device){if(previous){previous.robotCompanion=false;previous.robotSpeech=false;previous.withMotion=false;previous.state='stopping';previous.lastPhase='';previous.lastCueAt=0;previous.message='陪伴已关闭，等待设备空闲后恢复待机表情；专注计时继续';previous.version++;this.save(actor.userId,previous);}return;}
  const value:Companion={id:`companion_${focusId}`,version:(previous?.version??0)+1,focusId,robotCompanion:true,robotSpeech:body.robotSpeech,withMotion:body.withMotion,deviceSessionId:body.deviceSessionId,authority:actor,epoch:device.robot.connectionEpoch!,grantId:device.grant.grantId!,grantRevision:device.grant.grantRevision!,state:'waiting',message:'等待设备空闲后进入陪伴',lastCueAt:0,lastPhase:'',commandId:null,cue:previous?.cue??0};
  const focus=this.service.assistant.registry.extensions.focus(actor.userId);
  if(focus&&focus.id===focusId){value.observedState=String(focus.state);value.observedVersion=Number(focus.version);value.speechEnabledElapsed=focusElapsedSeconds(focus as unknown as FocusTiming);}
  this.save(actor.userId,value);
  if(body.robotSpeech&&focus&&focus.id===focusId&&focus.state==='running'&&(!previous?.robotCompanion||!previous.robotSpeech))this.service.queueFocusFeedback(actor.userId,focus,newSession?'started':'joined');
 }
 async start(actor:Actor,raw:unknown,key:string){
  const body=campusFocusStart.parse(raw),request={action:'focus',input:body};
  const replay=this.service.replay(actor,key,request);if(replay)return replay.value;
  const device=await this.device(actor,body);
  return this.service.write(actor,key,request,()=>{
   const {robotCompanion,robotSpeech,withMotion,deviceSessionId,...input}=body;
   const focus=this.service.assistant.registry.extensions.focusWrite(actor.userId,'start',input);
   this.install(actor,String(focus.id),body,device,true);
   return {...focus,companion:this.view(actor.userId,String(focus.id))};
  });
 }
 async configure(actor:Actor,focusId:string,raw:unknown,key:string){
  const body=companionInput.parse(raw),request={action:'focusCompanion',focusId,body};
  const replay=this.service.replay(actor,key,request);if(replay)return replay.value;
  const device=await this.device(actor,body);
  return this.service.write(actor,key,request,()=>{
   const focus=this.service.assistant.registry.extensions.focus(actor.userId);
   if(!focus||focus.id!==focusId)throw new ApiError('NOT_FOUND');
   if(focus.version!==body.expectedVersion)throw new ApiError('VERSION_CONFLICT');
   const previous=this.stored(actor.userId,focusId);
   if(previous?.state==='interacting')throw new RobotError('RESOURCE_BUSY','机器人正在完成陪伴反馈，请稍后修改');
   if(previous?.commandId){const command=this.service.robot.repo.command(previous.commandId);if(command&&!['succeeded','failed','cancelled','expired'].includes(this.service.robot.repo.dto(command).state))throw new RobotError('RESOURCE_BUSY','请等待当前陪伴动作结束或确认执行结果');}
   const notices=this.service.rows<any>('reminder',actor.userId).filter(v=>v.source==='focus'&&v.sourceId===focusId&&v.state==='active'&&v.robotSpeech);
   if(notices.some(v=>['preparing','playing','unknown'].includes(v.robotState)))throw new RobotError('RESOURCE_BUSY','请先等待当前专注播报结束或确认结果');
   // Reconfiguration applies to future events only; do not replay already delivered events.
   for(const notice of notices){
    if(!notice.webDeliveredAt){notice.state='cancelled';notice.robotState='skipped';notice.robotMessage='陪伴设置已变化';}
    else if(notice.robotState==='pending'&&(!body.robotCompanion||!body.robotSpeech)){notice.robotSpeech=false;notice.robotState='skipped';notice.robotMessage='已关闭机器人播报，网页提醒保留';}
    else continue;
    notice.version++;this.service.db.execute('UPDATE campus_records SET version=?,dto=? WHERE id=?',notice.version,JSON.stringify(notice),notice.id);
   }
   this.install(actor,focusId,body,device);return this.view(actor.userId,focusId);
  });
 }
 observe(user:string,focus:Record<string,unknown>){
  const value=this.stored(user,String(focus.id));if(!value?.robotCompanion)return;
  if(value.observedVersion===focus.version&&value.observedState===focus.state)return;
  if(value.observedState&&focus.state!==value.observedState||value.observedState==='running'&&focus.state==='running'&&value.observedVersion!==focus.version){
   if(focus.state==='paused'||focus.state==='running')this.service.queueFocusFeedback(user,focus,focus.state==='paused'?'paused':'resumed');
  }
  value.observedState=String(focus.state);value.observedVersion=Number(focus.version);value.version++;this.save(user,value);
 }
 decorate(user:string,focusId:string,stage?:FocusFeedbackStage){
  const value=this.stored(user,focusId);
  if(!value?.robotCompanion||!value.robotSpeech)return {};
  if(stage==='midpoint'||stage==='soon'){
   const row=this.service.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE owner_id=? AND id=?',user,focusId);
   if(row){const focus=JSON.parse(row.dto),target=focusFeedbackPlan(focus.durationMinutes,focus.remindBeforeMinutes).find(v=>v.stage===stage)?.elapsedSeconds;
    if(target===undefined||(value.speechEnabledElapsed??0)>=target)return {};}
  }
  return {robotSpeech:true,deviceSessionId:value.deviceSessionId,authority:value.authority,epoch:value.epoch,grantId:value.grantId,grantRevision:value.grantRevision,robotState:'pending' as const,robotMessage:'等待到时播报'};
 }
 private async cue(user:string,value:Companion,focus:Record<string,unknown>){
  const actor=this.service.robot.session(user,value.authority.sessionId);
  if(actor.version!==value.authority.version)throw new RobotError('SESSION_REVOKED','陪伴登录已变化，请重新开启');
  const status=await this.service.robot.authorize(actor,value.deviceSessionId??'','expression.set');
  if(status.robot.connectionEpoch!==value.epoch||status.grant.grantId!==value.grantId||status.grant.grantRevision!==value.grantRevision)throw new RobotError('DEVICE_NOT_AUTHORIZED','设备连接或授权已变化，请重新开启机器人陪伴');
  if(this.service.db.queryOne("SELECT id FROM robot_commands WHERE json_extract(dto,'$.deviceSessionId')=? AND json_extract(dto,'$.state') NOT IN ('succeeded','failed','cancelled','expired') AND COALESCE(json_extract(dto,'$.resourceRelease.state'),'')<>'released' LIMIT 1",value.deviceSessionId!))throw new RobotError('RESOURCE_BUSY','等待当前对话或设备操作结束');
  this.service.voice.assertAnnouncementAvailable(actor);
  const stopping=value.state==='stopping';
  const phase=stopping?'paused':String(focus.state),changed=value.lastPhase!==phase;
  const oldCommand=value.commandId?this.service.robot.repo.command(value.commandId):null;
  if(oldCommand&&this.service.robot.repo.dto(oldCommand).state==='unknown')throw new RobotError('COMMAND_RESULT_UNKNOWN','原陪伴动作结果待确认，请在设备操作记录中核对');
  await this.service.voice.withAnnouncement(actor,async()=>{
   const fresh=this.stored(user,value.focusId);if(!fresh||(!fresh.robotCompanion&&!stopping)||fresh.version!==value.version)return;
   value.cue++;value.lastCueAt=Date.now();value.lastPhase=phase;value.state='interacting';value.message=phase==='paused'?'已暂停专注，机器人安静等待':phase==='finished'?'专注结束，正在恢复待机':'机器人正在回应陪伴';value.version++;this.save(user,value);
   const send=async(type:'expression.set'|'motion.play',payload:any)=>{
    const latestFocus=this.service.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE owner_id=? AND id=?',user,value.focusId);
    if(!latestFocus||JSON.parse(latestFocus.dto).version!==focus.version)return false;
    const freshStatus=await this.service.robot.authorize(actor,value.deviceSessionId!,type);
    if(freshStatus.robot.connectionEpoch!==value.epoch||freshStatus.grant.grantId!==value.grantId||freshStatus.grant.grantRevision!==value.grantRevision)throw new RobotError('DEVICE_NOT_AUTHORIZED','陪伴授权已变化');
    const command=await this.service.robot.submit(actor,{deviceSessionId:value.deviceSessionId!,type,payload} as any,`companion_${value.focusId}_${value.cue}_${type}`);
    value.commandId=command.id;this.save(user,value);
    const deadline=Date.now()+12000;
    while(Date.now()<deadline){const result=this.service.robot.command(actor,command.id);
     if(result.state==='succeeded'&&result.execution.state==='succeeded')return true;
     if(['failed','cancelled','expired','unknown'].includes(result.state))throw new RobotError('COMMAND_RESULT_UNKNOWN',result.error?.message??'陪伴动作未完成');
     await new Promise<void>(resolve=>setTimeout(resolve,200));
    }
    throw new RobotError('COMMAND_RESULT_UNKNOWN','陪伴动作完成回执超时，不会重复执行');
   };
   if(!await send('expression.set',{preset:phase==='running'?['focused','gentle_listening','soft_smile'][(value.cue-1)%3]:'standby'})){value.state='waiting';value.lastPhase='';value.message='专注状态已变化，等待同步';value.version++;this.save(user,value);return;}
   if(value.withMotion&&phase!=='paused'&&(changed||value.cue%3===0)&&!await send('motion.play',{preset:phase==='finished'?'center':'nod',repeat:1,amplitude:'gentle'})){value.state='waiting';value.lastPhase='';value.message='专注状态已变化，等待同步';value.version++;this.save(user,value);return;}
   value.state='active';value.message='机器人陪你专注';
   if(phase==='finished'){value.state='finished';value.message='专注已结束，机器人已恢复待机';}
   else if(phase==='paused'){value.state='paused';value.message='已暂停，机器人安静等待';}
   if(stopping){value.state='stopped';value.message='机器人已恢复待机，专注计时继续';}
   value.version++;this.save(user,value);
  });
 }
 async tick(){
  if(this.closing)return;
  for(const row of this.service.db.getDb().prepare("SELECT owner_id,dto FROM campus_records WHERE kind='companion' AND (json_extract(dto,'$.robotCompanion')=1 OR json_extract(dto,'$.state')='stopping') AND json_extract(dto,'$.state') NOT IN ('finished','stopped','failed') LIMIT 100").all()){
   const user=String(row.owner_id),value=JSON.parse(String(row.dto)) as Companion;
   const record=this.service.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE owner_id=? AND id=?',user,value.focusId);if(!record)continue;
   const focus=JSON.parse(record.dto);
   if(value.lastPhase===focus.state&&(focus.state==='paused'||Date.now()-value.lastCueAt<90000))continue;
   try{await this.cue(user,value,focus);}catch(error){
    const current=this.stored(user,value.focusId);if(!current||(current.version!==value.version&&current.state!=='interacting'))continue;
    const busy=error instanceof RobotError&&['RESOURCE_BUSY','STATUS_STALE','CONNECTOR_UNAVAILABLE'].includes(error.code);
    current.state=busy?(current.robotCompanion?'waiting':'stopping'):'failed';current.message=error instanceof Error?error.message:'机器人陪伴未完成';current.version++;this.save(user,current);
   }
   break;
  }
 }
 close(){this.closing=true;}
 recover(){for(const row of this.service.db.getDb().prepare("SELECT owner_id,dto FROM campus_records WHERE kind='companion' AND json_extract(dto,'$.state')='interacting'").all()){const value=JSON.parse(String(row.dto)) as Companion;value.state='failed';value.message='服务在陪伴反馈期间重启，请核对设备操作记录后重新开启';value.version++;this.save(String(row.owner_id),value);}}
}

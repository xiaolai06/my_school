import {createHash} from 'node:crypto';
import {campusAutomationInput,academicLocalParts,academicUtc,addAcademicDays,type CampusAutomationSettings,type CampusReminder} from '@orulink/shared';
import {ApiError} from '../../lib/http.js';
import {RobotError} from '../../integrations/robot/RobotClient.js';
import type {Actor} from '../devices/service.js';
import type {CampusService} from './service.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const defaults:CampusAutomationSettings={version:0,dailyBrief:false,briefTime:'08:00',weekdaysOnly:false,courseReminders:false,taskReminders:false,leadMinutes:15,robotSpeech:false,deviceSessionId:null};
type Stored=CampusAutomationSettings & {id:string;activatedAt:string;authority:Actor|null;epoch:string|null;grantId:string|null;grantRevision:number|null};
export interface AutomationLink {version:number;kind:'brief'|'course'|'task';recordId:string;sourceAt:string;}
export class CampusAutomation {
  constructor(private readonly service:CampusService){}
  private stored(user:string):Stored|null{const row=this.service.db.queryOne<{dto:string}>("SELECT dto FROM campus_records WHERE owner_id=? AND kind='automation'",user);return row?JSON.parse(row.dto):null;}
  settings(user:string):CampusAutomationSettings{const value=this.stored(user);if(!value)return {...defaults};const {id:_,activatedAt:__,authority:___,epoch:____,grantId:_____,grantRevision:______,...publicValue}=value;return publicValue;}
  async save(actor:Actor,raw:unknown,key:string){
    const body=campusAutomationInput.parse(raw);
    const replay=this.service.replay<CampusAutomationSettings>(actor,key,{action:'automation',body});if(replay)return replay.value;
    const device=body.robotSpeech?await this.service.robot.authorize(actor,body.deviceSessionId??'','audio.play'):null;
    const result=this.service.write(actor,key,{action:'automation',body},()=>{
      const current=this.settings(actor.userId);if(current.version!==body.expectedVersion)throw new ApiError('VERSION_CONFLICT',{message:'提醒设置已变化，请刷新后保存'});
      const active=this.service.db.getDb().prepare("SELECT dto FROM campus_records WHERE owner_id=? AND kind='reminder' AND json_extract(dto,'$.source')='automation' AND json_extract(dto,'$.state')='active'").all(actor.userId).map(row=>JSON.parse(String(row.dto)));
      if(active.some(value=>['preparing','playing','unknown'].includes(value.robotState)))throw new RobotError('RESOURCE_BUSY','请先等待当前自动播报结束或确认原指令结果，再修改设置',409);
      for(const value of active){value.state='cancelled';value.version++;if(value.robotState==='pending')value.robotState='skipped';value.robotMessage='自动提醒规则已调整';this.service.db.execute('UPDATE campus_records SET version=?,dto=? WHERE id=? AND owner_id=?',value.version,JSON.stringify(value),value.id,actor.userId);}
      const {expectedVersion,...fields}=body;
      const value:Stored={...fields,id:`automation_${hash(actor.userId).slice(0,24)}`,version:current.version+1,activatedAt:new Date().toISOString(),authority:body.robotSpeech?actor:null,epoch:device?.robot.connectionEpoch??null,grantId:device?.grant.grantId??null,grantRevision:device?.grant.grantRevision??null};
      this.service.db.execute('INSERT INTO campus_records VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,dto=excluded.dto',value.id,actor.userId,'automation',value.version,JSON.stringify(value));
      return this.settings(actor.userId);
    });
    this.tickOwner(actor.userId);return result;
  }
  eligible(user:string,link:AutomationLink){
    const settings=this.stored(user);if(!settings||settings.version!==link.version)return false;
    if(link.kind==='brief'){const date=academicLocalParts(link.sourceAt,'Asia/Shanghai').date;return settings.dailyBrief&&date===link.recordId&&date>=academicLocalParts(new Date().toISOString(),'Asia/Shanghai').date&&academicUtc(date,settings.briefTime,'Asia/Shanghai')===link.sourceAt&&(!settings.weekdaysOnly||![0,6].includes(new Date(date).getUTCDay()));}
    if(link.kind==='course'&&!settings.courseReminders||link.kind==='task'&&!settings.taskReminders)return false;
    const date=academicLocalParts(link.sourceAt,'Asia/Shanghai').date,window=this.service.calendar.window(user,{from:date,to:addAcademicDays(date,1),timezone:'Asia/Shanghai'});
    const item=window.items.find(value=>value.occurrenceId===link.recordId&&!value.cancelled&&value.startsAt===link.sourceAt);
    return !!item&&(link.kind!=='task'||window.tasks.some(value=>value.id===item.sourceId&&!['done','cancelled'].includes(value.status)));
  }
  private stage(user:string,settings:Stored,link:AutomationLink,title:string,note:string,triggerAt:string){
    if(Date.parse(triggerAt)<Date.parse(settings.activatedAt)){if(link.kind==='brief'||Date.parse(link.sourceAt)<=Date.parse(settings.activatedAt))return;triggerAt=settings.activatedAt;}
    const id=`auto_${hash([user,link]).slice(0,40)}`;
    const existing=this.service.db.queryOne<{dto:string}>('SELECT dto FROM campus_records WHERE id=? AND owner_id=?',id,user);
    if(title.length>200){note=`${title}。${note}`;title=link.kind==='course'?'课前提醒':'待办截止提醒';}
    const spoken=settings.robotSpeech&&title.length+note.length<=180;
    if(existing){const value=JSON.parse(existing.dto);if(value.state==='active'&&!value.webDeliveredAt&&!['preparing','playing','unknown'].includes(value.robotState)&&(value.title!==title||value.note!==note)){value.title=title;value.note=note;value.robotSpeech=spoken;value.authority=spoken?settings.authority:null;value.robotState=spoken?'pending':'disabled';value.robotMessage=spoken?'等待到时播报':settings.robotSpeech?'内容较长，将完整送达网页':'网页提醒';value.version++;this.service.db.execute('UPDATE campus_records SET version=?,dto=? WHERE id=? AND owner_id=?',value.version,JSON.stringify(value),id,user);}return;}
    const value:CampusReminder & Record<string,unknown>={id,version:1,title,note,triggerAt,taskId:null,repeat:'once',robotSpeech:spoken,deviceSessionId:settings.deviceSessionId,state:'active',createdAt:new Date().toISOString(),source:'automation',sourceId:link.recordId,webDeliveredAt:null,readAt:null,robotState:spoken?'pending':'disabled',robotMessage:spoken?'等待到时播报':settings.robotSpeech?'内容较长，将完整送达网页':'网页提醒',robotDeliveredAt:null,commandId:null,occurrence:1,authority:spoken?settings.authority:null,epoch:settings.epoch,grantId:settings.grantId,grantRevision:settings.grantRevision,nextAttemptAt:0,automation:link};
    this.service.db.execute('INSERT OR IGNORE INTO campus_records VALUES (?,?,?,?,?)',id,user,'reminder',1,JSON.stringify(value));
  }
  tickOwner(user:string){
    const settings=this.stored(user);if(!settings||!settings.dailyBrief&&!settings.courseReminders&&!settings.taskReminders)return;
    const now=new Date().toISOString(),today=academicLocalParts(now,'Asia/Shanghai').date;
    const window=this.service.calendar.window(user,{from:today,to:addAcademicDays(today,2),timezone:'Asia/Shanghai'});
    const activeTasks=new Set(window.tasks.filter(value=>!['done','cancelled'].includes(value.status)).map(value=>value.id));
    const items=window.items.filter(value=>!value.cancelled&&(value.source!=='task'||activeTasks.has(value.sourceId)));
    for(const item of items){
      const kind=item.source==='course'&&settings.courseReminders?'course':item.source==='task'&&item.taskTiming==='deadline'&&settings.taskReminders?'task':null;
      if(!kind||!item.startsAt||item.allDay)continue;
      const triggerAt=new Date(Date.parse(item.startsAt)-settings.leadMinutes*60000).toISOString();
      const time=academicLocalParts(item.startsAt,'Asia/Shanghai').time;
      this.stage(user,settings,{version:settings.version,kind,recordId:item.occurrenceId,sourceAt:item.startsAt},kind==='course'?`课前提醒：${item.title}`:`待办截止提醒：${item.title}`,`${time}${kind==='course'?'开始':'截止'}${item.location?`，地点：${item.location}`:''}。`,triggerAt);
    }
    for(const date of [today,addAcademicDays(today,1)]){
      if(!settings.dailyBrief||settings.weekdaysOnly&&[0,6].includes(new Date(date).getUTCDay()))continue;
      const triggerAt=academicUtc(date,settings.briefTime,'Asia/Shanghai'),dayItems=items.filter(value=>value.startDate===date);
      const courses=dayItems.filter(value=>value.source==='course').length,activities=dayItems.filter(value=>['activity','personal','life'].includes(value.source)).length;
      const tasks=new Set(dayItems.filter(value=>value.source==='task').map(value=>value.sourceId)).size;
      const next=dayItems.filter(value=>value.startsAt&&Date.parse(value.startsAt)>=Date.parse(triggerAt)&&!value.marker).sort((a,b)=>a.startsAt!.localeCompare(b.startsAt!))[0];
      let note=`今天已登记${courses}节课程、${tasks}项待办安排和${activities}项活动。`;
      const detail=next?`接下来${academicLocalParts(next.startsAt!,'Asia/Shanghai').time}，${next.title}${next.location?`，地点：${next.location}`:''}。`:'';
      note+=note.length+detail.length<155?detail:'具体时间地点请查看今日简报。';
      if(!dayItems.length)note='今天没有已登记的课程、待办安排或活动。可以在日历和待办中补充安排。';
      this.stage(user,settings,{version:settings.version,kind:'brief',recordId:date,sourceAt:triggerAt},'今日简报',note,triggerAt);
    }
  }
  tick(){for(const row of this.service.db.getDb().prepare("SELECT owner_id FROM campus_records WHERE kind='automation' LIMIT 1000").all())try{this.tickOwner(String(row.owner_id));}catch{/* Retry next scheduler cycle without modifying source records. */}}
}

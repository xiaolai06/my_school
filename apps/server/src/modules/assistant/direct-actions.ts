import * as s from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { reminderTime } from './reminder-time.js';
import type { BusinessToolRegistry, BusinessTool, ToolContext } from './tools.js';

type Obj=Record<string,any>;
const conflict=():never=>{throw new ApiError('VERSION_CONFLICT',{message:'记录已被后续修改，不能直接撤销。请查看最新记录后再调整'});};
const personal=(ctx:ToolContext,record:Obj)=>(!record.ownerUserId||record.ownerUserId===ctx.actor.userId)&&(!record.scope||record.scope.kind==='personal')&&(!record.assigneeId||record.assigneeId===ctx.actor.userId)&&(!record.memberIds||record.memberIds.every((id:string)=>id===ctx.actor.userId));

/** Direct personal writes share the existing domain validators and idempotency services. */
export function registerDirectTools(registry:BusinessToolRegistry){
  const personalRecord=(ctx:ToolContext,record:Obj):boolean=>{
    if(!personal(ctx,record))return false;
    const seen=new Set<string>();let cursor=record;
    for(let depth=0;depth<30;depth++){
      if(cursor.projectId&&!personal(ctx,registry.academic.get<s.Project>('project',cursor.projectId,ctx.actor.userId)))return false;
      if(cursor.source?.kind!=='task')return true;
      const parentId=cursor.source.id;if(!parentId||seen.has(parentId))return false;seen.add(parentId);
      cursor=registry.academic.get<s.Task>('task',parentId,ctx.actor.userId);if(!personal(ctx,cursor))return false;
    }
    return false;
  };
  const current=(ctx:ToolContext,name:string,id:string):Obj=>{
    const reader=registry.get(name);registry.authorize(ctx,reader);
    const value=reader.read!(ctx,registry.parse(reader,{id}));if(!value||typeof (value as Obj).then==='function')throw new Error('Expected synchronous business reader');return value as Obj;
  };
  const alias=(source:string,options:Partial<BusinessTool>)=>{const original=registry.get(source);original.hidden=true;registry.add({...original,name:source.replace(/_draft$/,''),hidden:false,mode:'action',...options});};
  for(const [name,label,reader] of [
    ['terms','学期','terms.get'],['courses','课程','courses.get'],['projects','项目','projects.get'],['tasks','任务','tasks.get'],
    ['resources','资料','resources.get'],['achievements','成果','achievements.get'],['resource_folders','资料目录',''],['journal','日记','journal.get'],
    ['ledger.transactions','收支记录','ledger.transactions.get'],['ledger.budgets','预算','ledger.budgets.get'],['ledger.shops','店铺账本','ledger.shops.get'],
  ] as const){
    const get=(ctx:ToolContext,id:string):Obj=>reader?current(ctx,reader,id):registry.resources.folders(ctx.actor.userId).find(v=>v.id===id)??conflict();
    for(const action of ['create','update'] as const){
      const source=registry.get(`${name}.${action}_draft`);
      alias(source.name,{
        description:`${action==='create'?'新增':'修改'}本人${label}，校验通过后立即保存并返回回执，可撤销。修改前读取版本；fields 只列用户要求改变的字段。组织或共享记录仍须确认。`,
        directAllowed:(ctx,op)=>(name.startsWith('ledger.')||(action!=='update'||personalRecord(ctx,get(ctx,op.target)))&&personalRecord(ctx,{...(action==='update'?get(ctx,op.target):{}),...op.body}))&&!(name==='courses'&&action==='update'&&'rules' in op.body)&&!(name==='projects'&&action==='update'&&'memberIds' in op.body),
        undo:(ctx,op,result,key)=>{
          const live=get(ctx,result.id);if(live.version!==result.version||!name.startsWith('ledger.')&&!personalRecord(ctx,live))conflict();
          if(action==='create'){
            if(name==='tasks')registry.campus?.cancelLinkedReminders(ctx.actor.userId,result.id);
            const remove=registry.get(`${name}.delete_draft`);registry.authorize(ctx,remove);
            return remove.apply!(ctx,remove.prepare!(ctx,registry.parse(remove,{id:live.id,expectedVersion:live.version})),key);
          }
          const inverse=registry.get(`${name}.update_draft`);registry.authorize(ctx,inverse);
          const changes=op.before as Obj;
          return inverse.apply!(ctx,inverse.prepare!(ctx,registry.parse(inverse,{id:live.id,expectedVersion:live.version,fields:Object.keys(changes),changes})),key);
        },
      });
    }
  }
  for(const [name,label] of [['tasks','任务'],['projects','个人项目'],['journal','日记'],['ledger.transactions','收支记录'],['ledger.budgets','预算'],['ledger.shops','店铺账本']] as const){
    const original=registry.get(`${name}.delete_draft`);
    alias(original.name,{
      description:`删除本人${label}，明确对象并读取版本后直接执行，可撤销；有下属或关联对象时遵守业务限制。共享和组织记录仍需确认。这只是本地记录管理，不产生支付或转账。`,
      prepare:(ctx,a)=>{const op=original.prepare!(ctx,a);if(name.startsWith('ledger.'))op.deletionSnapshot=registry.ledger.deletionSnapshot(ctx.actor.userId,name.split('.')[1] as 'transactions'|'budgets'|'shops',a.id);return op;},
      directAllowed:(ctx,op)=>name.startsWith('ledger.')||personalRecord(ctx,op.before as Obj),
      undo:(ctx,op,result)=>{
        if(!name.startsWith('ledger.')&&!personalRecord(ctx,op.before as Obj))conflict();
        if(name==='journal')return registry.journal.restore(ctx.actor.userId,result.id,result.version);
        if(name==='tasks'||name==='projects')return registry.academic.restorePersonalDeletion(name==='tasks'?'task':'project',result.id,ctx.actor.userId,result.version);
        return registry.ledger.restoreDeletion(ctx.actor.userId,name.split('.')[1] as 'transactions'|'budgets'|'shops',result.version,op.deletionSnapshot as ReturnType<typeof registry.ledger.deletionSnapshot>);
      },
    });
  }
  // Dependent organization/shared creations must remain drafts until the whole group is confirmed.
  for(const name of ['tasks','projects'] as const){
    const original=registry.get(`${name}.create_draft`);
    registry.add({...original,hidden:false,name:`${name}.shared_create_draft`,description:`准备组织或共享${name==='tasks'?'任务':'项目'}的创建草稿；尚未创建正式记录。可用 references 关联同对话尚待确认的项目或活动草稿，再整组确认。独立本人日常事项优先使用 ${name}.create 直接保存。`});
  }
  alias('journal.restore_draft',{
    description:'恢复本人回收站中保留期内的日记，读取当前版本后直接保存，可撤销。',
    undo:(ctx,_op,result)=>registry.journal.delete(ctx.actor.userId,result.id,result.version),
  });
  for(const action of ['create','update','cancel'] as const){
    alias(`calendar.${action}_draft`,{
      description:`${action==='create'?'创建':action==='update'?'修改':'取消'}本人的个人日程，立即保存并可撤销。修改或取消前读取当前版本；不改动课程或组织投影。`,
      undo:(ctx,op,result,key)=>{
        const live=registry.calendar.get(result.id,ctx.actor.userId);if(live.version!==result.version)conflict();
        if(action==='create')return registry.calendar.write(ctx.actor,'cancel',live.id,{expectedVersion:live.version},key);
        return registry.calendar.compensate(ctx.actor,live.id,live.version,op.before as s.CalendarEvent,key);
      },
    });
  }
  for(const action of ['start','complete','cancel','restore'] as const)alias(`tasks.${action}_draft`,{
    description:`${action==='start'?'开始':action==='complete'?'完成':action==='cancel'?'取消':'重开'}本人任务，读取版本后直接保存并可撤销；组织任务仍须确认。`,
    directAllowed:(ctx,op)=>personalRecord(ctx,op.before as Obj),
    undo:(ctx,op,result,key)=>{if(!personalRecord(ctx,registry.academic.get<s.Task>('task',result.id,ctx.actor.userId)))conflict();return registry.academic.mutate(ctx.actor,'task.undo','task',result.id,{expectedVersion:result.version,before:op.before},key,()=>registry.academic.compensateTask(result.id,ctx.actor.userId,result.version,op.before as s.Task));},
  });
  for(const action of ['start','pause','finish'] as const)alias(`focus.${action}_draft`,{
    description:`${action==='start'?'开始':action==='pause'?'暂停':'结束'}本人专注计时，直接保存。沿用现有专注与消息中心提醒；结束后已消耗的时间不能撤回。`,
    undo:action==='finish'?undefined:(ctx,op,result)=>{
      const row=registry.db.queryOne<{dto:string}>('SELECT dto FROM assistant_focus WHERE id=? AND owner_id=?',result.id,ctx.actor.userId);if(!row)conflict();
      const live=JSON.parse(row!.dto);if(live.version!==result.version)conflict();
      const now=new Date().toISOString(),before=op.before as Obj|null;
      const value=action==='start'?{...live,version:live.version+1,state:'finished',elapsedSeconds:0,finishedAt:now}:{...live,version:live.version+1,state:before!.state,resumedAt:now,finishedAt:null};
      if(registry.db.execute('UPDATE assistant_focus SET dto=? WHERE id=? AND owner_id=? AND json_extract(dto,\'$.version\')=?',JSON.stringify(value),result.id,ctx.actor.userId,live.version)!==1)conflict();return value;
    },
  });
  const resumeSource=registry.get('focus.pause_draft');
  registry.add({...resumeSource,hidden:false,name:'focus.resume',mode:'action',description:'继续本人已暂停的专注计时，读取版本后立即保存。',apply:(ctx,op)=>registry.extensions.focusWrite(ctx.actor.userId,'resume',{...op.body,id:op.target}),undo:(ctx,_op,result)=>registry.extensions.focusWrite(ctx.actor.userId,'pause',{id:result.id,expectedVersion:result.version})});
  registry.get('tasks.reminder_set_draft').hidden=true;registry.get('tasks.reminder_ack_draft').hidden=true;

  const campus=()=>{if(!registry.campus)throw new ApiError('VALIDATION_FAILED',{message:'消息中心服务尚未启动'});return registry.campus;};
  const actor=(ctx:ToolContext)=>registry.robot.session(ctx.actor.userId,ctx.actor.sessionId);
  registry.add({name:'reminders.get',module:'reminders',mode:'read',description:'读取消息中心提醒的当前版本、时间及真实送达状态。',schema:s.z.object({id:s.z.string().min(1).max(96)}).strict(),read:(ctx,a)=>{const value=campus().reminder(ctx.actor.userId,a.id);if(value.taskId)registry.requireModule(ctx,'tasks');if(value.source==='organization')registry.requireModule(ctx,'organizations');return value;}});
  const timeFields={triggerAt:s.z.string().datetime({offset:true}).optional(),when:s.z.string().min(1).max(100).optional()};
  registry.add({name:'reminders.create',module:'reminders',mode:'action',
    description:'创建个人定时提醒，直接保存到消息中心。when 可写明天晚上八点、半小时后、每周一下午两点；或明确 triggerAt。关联任务可用 minutesBefore 截止前提醒。robotSpeech=true 时使用系统默认声音、语速和互动，先读取 devices.status.read 取得已授权设备，不能声称已播放。提醒时间和任务截止独立。',
    schema:s.z.object({data:s.reminderCreate.omit({triggerAt:true}).extend({...timeFields,repeat:s.reminderCreate.shape.repeat.removeDefault().optional(),minutesBefore:s.z.number().int().min(0).max(525600).optional()})}).strict(),
    prepare:(ctx,a)=>{
      const {when,minutesBefore,...data}=a.data;let timing:ReturnType<typeof reminderTime>;
      if(data.taskId)registry.requireModule(ctx,'tasks');
      if(minutesBefore!==undefined){
        if(!data.taskId||when||data.triggerAt)throw new ApiError('VALIDATION_FAILED',{message:'截止前提醒需指定任务，不能同时填写其他时间'});
        const task=registry.academic.get<s.Task>('task',data.taskId,ctx.actor.userId);if(!task.dueAt)throw new ApiError('VALIDATION_FAILED',{message:'任务还没有截止时间，请先说明提醒时间'});
        timing=reminderTime({triggerAt:new Date(Date.parse(task.dueAt)-minutesBefore*60000).toISOString()});
      }else timing=reminderTime({when,triggerAt:data.triggerAt});
      if(timing.repeat&&data.repeat!==undefined&&data.repeat!==timing.repeat)throw new ApiError('VALIDATION_FAILED',{message:'日期描述与重复方式不一致，请明确重复规则'});
      const body=s.reminderCreate.parse({...data,...timing});
      if(body.robotSpeech)registry.requireModule(ctx,'devices');
      return {target:'',parent:'',body,before:null,proposed:body};
    },
    stage:async(ctx,op)=>({...op,staged:await campus().prepareReminder(actor(ctx),op.body)}),
    apply:(ctx,op,key)=>campus().commitReminder(actor(ctx),op.staged as Awaited<ReturnType<NonNullable<BusinessToolRegistry['campus']>['prepareReminder']>>,key),
    undo:(ctx,_op,result,key)=>{if(result.taskId)registry.requireModule(ctx,'tasks');if(result.robotSpeech)registry.requireModule(ctx,'devices');return campus().undoReminder(actor(ctx),result.id,result.version,null,key);},
  });
  registry.add({name:'reminders.change',module:'reminders',mode:'action',description:'读取提醒版本后，直接完成、取消或延后本人消息中心提醒。minutes 是延后分钟，默认十分钟；不改任务截止日期。原模块导入的提醒保留确认，机器人执行中或状态未知禁止改变。',schema:s.z.object({id:s.z.string().min(1).max(96),expectedVersion:s.z.number().int().positive(),action:s.z.enum(['complete','cancel','snooze']),minutes:s.z.number().int().min(1).max(1440).optional()}).strict(),
    prepare:(ctx,a)=>{const before=campus().reminder(ctx.actor.userId,a.id);if(before.version!==a.expectedVersion)conflict();if(before.taskId)registry.requireModule(ctx,'tasks');if(before.source==='organization')registry.requireModule(ctx,'organizations');if(before.robotSpeech)registry.requireModule(ctx,'devices');return {target:a.id,parent:'',body:a,before,undoAnchor:campus().reminderAnchor(ctx.actor.userId,a.id),proposed:{...a,title:before.title}};},
    directAllowed:(_ctx,op)=>(op.before as s.CampusReminder).source==='manual',
    apply:(ctx,op,key)=>{const {id,...body}=op.body;return campus().commitReminderChange(actor(ctx),id,body as Parameters<NonNullable<BusinessToolRegistry['campus']>['commitReminderChange']>[2],key);},
    undo:(ctx,op,result,key)=>{if(result.taskId)registry.requireModule(ctx,'tasks');if(result.robotSpeech)registry.requireModule(ctx,'devices');return campus().undoReminder(actor(ctx),result.id,result.version,op.before as s.CampusReminder,key,op.undoAnchor);},
  });
  registry.add({name:'reminders.update',module:'reminders',mode:'action',description:'修改个人提醒的名称、时间、重复方式或播报设置。先 reminders.get 读取版本，data 仅填写明确要修改的字段；when 和 triggerAt 只选一项，提醒时间不改变任务截止。使用系统声音配置，开启或保留机器人播报需已授权设备。',schema:s.z.object({id:s.z.string().min(1).max(96),expectedVersion:s.z.number().int().positive(),data:s.reminderCreate.partial().omit({triggerAt:true}).extend(timeFields)}).strict(),
    prepare:(ctx,a)=>{
      const before=campus().reminder(ctx.actor.userId,a.id);if(before.version!==a.expectedVersion)conflict();
      if(before.source!=='manual'||before.state!=='active')throw new ApiError('VALIDATION_FAILED',{message:'请在原模块修改已结束或导入的提醒'});
      if(!Object.keys(a.data).length)throw new ApiError('VALIDATION_FAILED',{message:'请说明要修改的字段'});
      const {when,...patch}=a.data,old=Object.fromEntries(Object.keys(s.reminderCreate.shape).map(key=>[key,(before as Obj)[key]]));
      const timing:Partial<ReturnType<typeof reminderTime>>=when||patch.triggerAt?reminderTime({when,triggerAt:patch.triggerAt}):{};
      if(timing.repeat&&patch.repeat!==undefined&&patch.repeat!==timing.repeat)throw new ApiError('VALIDATION_FAILED',{message:'日期描述与重复方式不一致，请明确重复规则'});
      const body=s.reminderCreate.parse({...old,...patch,...timing});
      if(body.taskId||before.taskId)registry.requireModule(ctx,'tasks');if(body.robotSpeech||before.robotSpeech)registry.requireModule(ctx,'devices');
      return {target:a.id,parent:'',before,body,undoAnchor:campus().reminderAnchor(ctx.actor.userId,a.id),proposed:{...patch,...timing}};
    },
    stage:async(ctx,op)=>({...op,staged:await campus().prepareReminder(actor(ctx),op.body)}),
    apply:(ctx,op,key)=>campus().commitReminderUpdate(actor(ctx),op.target,(op.before as s.CampusReminder).version,op.staged as Awaited<ReturnType<NonNullable<BusinessToolRegistry['campus']>['prepareReminder']>>,key),
    undo:(ctx,op,result,key)=>{if(result.taskId||(op.before as s.CampusReminder).taskId)registry.requireModule(ctx,'tasks');if(result.robotSpeech||(op.before as s.CampusReminder).robotSpeech)registry.requireModule(ctx,'devices');return campus().undoReminder(actor(ctx),result.id,result.version,op.before as s.CampusReminder,key,op.undoAnchor);},
  });
  // Retain legacy draft endpoints for compatibility, but remove them from model discovery.
  registry.get('reminders.recurring_draft').hidden=true;
  // Organization reminders require confirmation and remain discoverable under a clear name.
  const organizationReminder=registry.get('reminders.create_draft');organizationReminder.hidden=true;
  registry.add({...organizationReminder,hidden:false,name:'organizations.reminder_create_draft',module:'organizations',description:'为组织事项创建一次性网页提醒，用户核对后保存；个人提醒使用 reminders.create。'});
}

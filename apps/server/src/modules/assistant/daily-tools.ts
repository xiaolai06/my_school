import { z, academicDate, academicLocalParts, academicUtc, addAcademicDays, type AssistantModule, type CalendarOccurrence, type Task } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import type { BusinessToolRegistry, ToolContext } from './tools.js';

type Obj = Record<string, any>;
const today = () => academicLocalParts(new Date().toISOString(), 'Asia/Shanghai').date;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const limit = z.number().int().min(1).max(20).default(10);
const pending = (task: Task) => !['done', 'cancelled'].includes(task.status);

/** Composite reads use the same authorization and audit scope as individual tools. */
export function registerDailyTools(registry: BusinessToolRegistry) {
  const read = (ctx: ToolContext, name: string, args: Obj = {}) => {
    const tool = registry.get(name);
    registry.requireModule(ctx, tool.module);
    registry.authorize(ctx, tool);
    if(tool.module==='calendar')for(const module of ['courses','projects','tasks','organizations'] as const)if(ctx.enabledModules.has(module))registry.requireModule(ctx,module);
    return tool.read!(ctx, registry.parse(tool, args)) as Obj;
  };
  const coverage = (results: Obj[], omitted: string[]) => ({
    complete: !omitted.length && results.every(value => value.coverage?.complete !== false),
    truncated: results.some(value => value.coverage?.truncated),
    reason: [...(omitted.length ? [`未读取未授权模块：${omitted.join('、')}`] : []), ...results.flatMap(value => value.coverage?.complete === false && value.coverage.reason ? [value.coverage.reason] : [])].join('；') || null,
  });
  registry.add({name:'summary.brief.read', module:'summary', mode:'read',
    description:'综合日常简报：指定日期的安排、未完成任务（含此前逾期及未定日期）、消息中心提醒和可选校园消息。默认今天，只读取所选且已授权模块；不读账本或日记，不自动标已读，不创建事项。计数按完整可见任务快照，列表有上限。',
    schema:z.object({date:academicDate.optional(), modules:z.array(z.enum(['calendar','tasks','reminders','campus'])).min(1).max(4).default(['calendar','tasks','reminders']), limit}).strict(),
    read:(ctx,args) => registry.db.withTransaction(() => {
      const date = args.date ?? today(), observedAt = new Date().toISOString(), end = academicUtc(addAcademicDays(date,1),'00:00','Asia/Shanghai');
      const modules = [...new Set<AssistantModule>(args.modules)].filter(module => ctx.enabledModules.has(module));
      const omitted = args.modules.filter((module: AssistantModule) => !ctx.enabledModules.has(module)), results: Obj[] = [];
      const value: Obj = {date, timezone:'Asia/Shanghai', observedAt, includedModules:modules, omittedModules:omitted};
      if (modules.includes('calendar')) {
        const window = read(ctx,'calendar.day.read',{date}); results.push(window);
        const items = (window.items as CalendarOccurrence[]).filter(item => item.source !== 'task');
        value.calendar = {items:items.slice(0,args.limit), total:items.length, hasMore:items.length>args.limit};
        value.next = date === today() ? items.filter(item => item.startsAt && item.startsAt >= observedAt && !item.marker).sort((a,b)=>a.startsAt!.localeCompare(b.startsAt!))[0] ?? null : null;
      }
      if (modules.includes('tasks')) {
        registry.requireModule(ctx,'tasks');
        const tasks = (registry.academic.list('task',ctx.actor.userId,{}) as Task[]).filter(pending);
        const selected = tasks.filter(task => task.priority==='high' || task.dueAt && task.dueAt < end || task.plannedDate && task.plannedDate <= date || !task.dueAt && !task.plannedDate);
        const overdue = (task: Task) => !!task.dueAt && task.dueAt < observedAt;
        selected.sort((a,b)=>Number(overdue(b))-Number(overdue(a)) || Number(b.priority==='high')-Number(a.priority==='high') || (a.dueAt??'9999').localeCompare(b.dueAt??'9999') || a.id.localeCompare(b.id));
        value.tasks = {items:selected.slice(0,args.limit).map(task=>({module:'tasks',id:task.id,version:task.version,title:task.title,status:task.status,priority:task.priority,plannedDate:task.plannedDate,dueAt:task.dueAt,overdue:overdue(task)})), total:selected.length, overdue:selected.filter(overdue).length, undated:selected.filter(task=>!task.dueAt&&!task.plannedDate).length, hasMore:selected.length>args.limit};
      }
      if (modules.includes('reminders')) {
        registry.requireModule(ctx,'reminders');
        const reminders = registry.extensions.campusReminders(ctx.actor.userId,ctx.enabledModules.has('tasks'),ctx.enabledModules.has('organizations'),date,addAcademicDays(date,1),ctx.enabledModules);
        for (const module of ['tasks','organizations','courses','calendar'] as const) if(ctx.enabledModules.has(module)) registry.requireModule(ctx,module);
        results.push(reminders);
        const items = reminders.items.filter(item=>!['cancelled','completed'].includes(item.state));
        value.reminders = {items:items.slice(0,args.limit).map(item=>({...item,module:'reminders'})), totalVisible:items.length, hasMore:items.length>args.limit, coverage:reminders.coverage};
      }
      if (modules.includes('campus')) {const information=read(ctx,'campus.information.search',{query:'',date,limit:args.limit});results.push(information);value.campus=information;}
      value.coverage=coverage(results,omitted);
      value.limitations=['仅系统已登记且当前账号有权访问的信息，未接入微信、短信或邮箱','任务投影已从日历列表排除，任务另列；提醒触发不等于任务截止','逾期按 observedAt 判断；任务含截至所选日期的待处理、未定日期及未来高优先级事项','提醒送达、机器人播放、已读和事项完成分别看回执'];
      return value;
    }),
  });
  registry.add({name:'summary.inbox.read', module:'summary', mode:'read',
    description:'汇总个人消息：消息中心已送达未读提醒、旧网页未读提醒、指定日期起的已登记/订阅/授权组织消息。不标记已读；校园资讯不冒充未读；未接入微信、短信和邮箱。',
    schema:z.object({since:academicDate.optional(), sources:z.array(z.enum(['reminders','campus'])).min(1).max(2).default(['reminders','campus']), limit}).strict(),
    read:(ctx,args) => registry.db.withTransaction(() => {
      const since=args.since??addAcademicDays(today(),-6), observedAt=new Date().toISOString();
      if(since>today())throw new ApiError('VALIDATION_FAILED',{message:'消息查询开始日期不能晚于今天'});
      const items:Obj[]=[],results:Obj[]=[],omitted:string[]=[];
      for(const module of [...new Set<AssistantModule>(args.sources)]) {
        if(!ctx.enabledModules.has(module)){omitted.push(module);continue;}
        registry.requireModule(ctx,module);
        if(module==='reminders') {
          const center=registry.extensions.campusReminders(ctx.actor.userId,ctx.enabledModules.has('tasks'),ctx.enabledModules.has('organizations'),since,addAcademicDays(today(),1),ctx.enabledModules);
          for(const module of ['tasks','organizations','courses','calendar'] as const)if(ctx.enabledModules.has(module))registry.requireModule(ctx,module);
          results.push(center);
          items.push(...center.items.filter(item=>item.webDeliveredAt&&!item.readAt&&item.state!=='cancelled').map(item=>({module:'reminders',id:item.id,version:item.version,title:item.title,note:item.note,at:item.webDeliveredAt,triggerAt:item.triggerAt,kind:'unread_reminder',sourceUrl:'/app/campus',robotState:item.robotState,robotDeliveredAt:item.robotDeliveredAt})));
          const notices=registry.extensions.notices(ctx.actor.userId);
          const schedules=registry.extensions.schedules(ctx.actor.userId);
          const permittedSchedules=new Set(schedules.filter(item=>!item.taskId||ctx.enabledModules.has('tasks')).map(item=>item.id));
          if(schedules.some(item=>item.taskId&&!ctx.enabledModules.has('tasks')))results.push({coverage:{complete:false,truncated:false,reason:'旧网页任务提醒未获 tasks 模块授权，已省略'}});
          results.push({coverage:{complete:notices.length<50,truncated:notices.length===50,reason:'旧网页提醒最多返回最近50条'}});
          items.push(...notices.filter(item=>permittedSchedules.has(item.scheduleId)&&academicLocalParts(String(item.triggerAt),'Asia/Shanghai').date>=since).map(item=>({...item,module:'reminders',at:item.triggerAt,kind:'unread_legacy_notice',sourceUrl:'/app/assistant'})));
        } else {
          if(ctx.enabledModules.has('organizations'))registry.requireModule(ctx,'organizations');
          const information=registry.extensions.information(ctx.actor.userId,ctx.enabledModules.has('organizations'));
          items.push(...information.filter(item=>String(item.date)>=since&&String(item.date)<=today()).map(item=>({module:'campus',id:item.id,version:item.version,title:item.title,summary:String(item.summary??item.content??item.body??'').slice(0,1200),contentTruncated:String(item.summary??item.content??item.body??'').length>1200,at:item.createdAt??item.publishedAt??item.updatedAt??item.date,kind:'source_information',sourceType:item.sourceType,sourceUrl:item.sourceUrl,readState:'unknown'})));
          results.push({coverage:{complete:false,truncated:false,reason:'消息来源仅限已登记、最近100条订阅文章和权限内组织公告；资讯无统一已读状态'}});
        }
      }
      items.sort((a,b)=>String(b.at).localeCompare(String(a.at))||String(a.id).localeCompare(String(b.id)));
      const unique=[...new Map(items.map(item=>[`${item.kind}:${item.id}`,item])).values()];
      return {since,observedAt,timezone:'Asia/Shanghai',items:unique.slice(0,args.limit),totalVisible:unique.length,hasMore:unique.length>args.limit,omittedModules:omitted,coverage:coverage(results,omitted),limitations:['未读取微信、短信或邮箱','资讯条目不表示未读；没有改动任何消息的已读状态','当前回执只能证明网页送达或设备播放，不能证明用户听到']};
    }),
  });
  registry.add({name:'planning.day.propose', module:'calendar', mode:'read',
    description:'把目标依次放入指定日期和可用时段的真实空档，返回具体起止时间、未能安排的目标与约束。默认避开全天事项，任务截止标记单独提示；不保存。用户明确委托落地时再逐项用 calendar.create 保存并报告真实回执，不能说建议已生效。',
    schema:z.object({date:academicDate,startLocalTime:time,endLocalTime:time,allDayPolicy:z.enum(['avoid','allow']).default('avoid'),breakMinutes:z.number().int().min(0).max(60).default(5),goals:z.array(z.object({title:z.string().trim().min(1).max(200),durationMinutes:z.number().int().min(5).max(480)}).strict()).min(1).max(8)}).strict(),
    read:(ctx,args) => {
      if(args.date<today())throw new ApiError('VALIDATION_FAILED',{message:'请提供今天或之后的规划日期'});
      const free=read(ctx,'calendar.free_slots.read',{date:args.date,startLocalTime:args.startLocalTime,endLocalTime:args.endLocalTime,durationMinutes:5,excludeAllDay:false});
      if(free.coverage?.complete===false)return {date:args.date,timezone:'Asia/Shanghai',saved:false,proposals:[],unplaced:args.goals.map((goal:Obj)=>({...goal,reason:'安排来源未完整授权，无法核实空档'})),constraints:free.constraints,coverage:free.coverage,limitations:['请补充所需来源授权后重新规划，不能把部分日历当作完整空闲时间']};
      // Date-only task/project projections express a plan or deadline, not a whole day of occupancy.
      if(args.allDayPolicy==='avoid'&&free.constraints.some((item:CalendarOccurrence)=>item.allDay&&!item.marker&&!['task','project'].includes(item.source)))free.slots=[];
      const earliest=Math.ceil(Date.now()/60000)*60000;
      const slots=free.slots.map((slot:Obj)=>({start:Math.max(Date.parse(slot.startsAt),earliest),end:Date.parse(slot.endsAt)})).filter((slot:Obj)=>slot.start<slot.end),proposals:Obj[]=[],unplaced:Obj[]=[];
      let slotIndex=0,cursor=slots[0]?.start??0;
      for(const goal of args.goals) {
        const duration=goal.durationMinutes*60000;
        let candidate=slotIndex,start=cursor;
        while(candidate<slots.length&&start+duration>slots[candidate].end){candidate++;start=slots[candidate]?.start??0;}
        if(candidate>=slots.length){unplaced.push({...goal,reason:'在给定时段内没有能容纳该目标的连续空档（按输入顺序安排）'});continue;}
        slotIndex=candidate;cursor=start;
        proposals.push({title:goal.title,durationMinutes:goal.durationMinutes,startsAt:new Date(cursor).toISOString(),endsAt:new Date(cursor+duration).toISOString(),timezone:'Asia/Shanghai'});
        cursor+=duration+args.breakMinutes*60000;
      }
      return {date:args.date,timezone:'Asia/Shanghai',saved:false,proposals,unplaced,breakMinutes:args.breakMinutes,allDayPolicy:args.allDayPolicy,constraints:free.constraints,coverage:free.coverage,limitations:[...free.limitations,'按用户提供顺序安排；间隔默认为5分钟，不能反推真实任务所需时长','建议没有写入日历；保存前重新检查冲突，分别报告保存和未保存的事项']};
    },
  });
}

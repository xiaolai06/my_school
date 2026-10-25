import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ASSISTANT_COMMANDS,ASSISTANT_MODULES,expandAssistantCommand,academicUtc,addAcademicDays} from '@orulink/shared';
import {assistantFixture,waitForTurn} from './fixtures/assistant-runtime.mjs';
import {loadStarterTools} from '../apps/server/src/modules/assistant/routing.ts';
import {lifeModules} from '../apps/server/src/modules/assistant/life.ts';

test('快捷指令保留具体要求，不把普通文本当命令',()=>{
  assert.equal(new Set(ASSISTANT_COMMANDS.map(item=>item.id)).size,ASSISTANT_COMMANDS.length);
  assert.equal(expandAssistantCommand('/简报'),ASSISTANT_COMMANDS.find(item=>item.id==='brief').prompt);
  assert.match(expandAssistantCommand('/FOCUS 只要十分钟'),/只要十分钟/);
  assert.match(expandAssistantCommand('/write 请假说明\n明天上午去医院'),/明天上午去医院/);
  for(const value of ['普通聊天','https://example.test/a','/未知命令 foo','请说 /brief'])assert.equal(expandAssistantCommand(value),value);
  assert.ok(lifeModules('我的消息').includes('campus'));
  assert.ok(lifeModules('我的消息').includes('reminders'));
});

test('日常综合工具：真实记录、权限隔离、规划与保存撤销',async t=>{
  const f=await assistantFixture(),s=f.service,a=f.actors[0],conv=s.createConversation(a,{});
  await s.saveProfile(a,'default',{...f.config,expectedVersion:f.profile.version,enabledModules:[...ASSISTANT_MODULES],streaming:false});
  const context=()=>s.context(a,conv.id,null);
  const call=async(name,args={},ctx=context())=>{ctx.executionKey??=`daily:test:${crypto.randomUUID()}`;return s.invoke(ctx,name,args);};
  const yesterday=addAcademicDays(f.today,-1),afterTomorrow=addAcademicDays(f.today,2);
  try {
    await t.test('简报计数使用完整任务快照，包含旧逾期、当天计划和未来高优先级，不含别人的记录',async()=>{
      const academic=s.registry.academic;
      for(let i=0;i<45;i++)academic.create('task',a.userId,{title:`旧逾期${i}`,dueAt:academicUtc(yesterday,'10:00','Asia/Shanghai')});
      const planned=academic.create('task',a.userId,{title:'今天开始下周截止',plannedDate:f.today,dueAt:academicUtc(addAcademicDays(f.today,7),'10:00','Asia/Shanghai')});
      academic.create('task',a.userId,{title:'尚未定日期'});
      academic.create('task',a.userId,{title:'未来重要任务',priority:'high',priorityMode:'manual',plannedDate:afterTomorrow});
      const done=academic.create('task',a.userId,{title:'已经完成不播报',plannedDate:f.today});
      academic.transition(done.id,a.userId,'complete',done.version);
      s.registry.journal.create(a.userId,{journalDate:f.today,title:'private-diary-marker',content:'private-diary-body',format:'markdown'});
      const result=await call('summary.brief.read',{date:f.today,modules:['tasks'],limit:5});
      assert.equal(result.data.tasks.total,48);assert.equal(result.data.tasks.overdue,45);assert.equal(result.data.tasks.items.length,5);assert.equal(result.coverage.truncated,true);
      assert.equal(result.data.tasks.undated,1);
      assert.ok(!JSON.stringify(result).includes('其他账号不可见'));
      assert.ok(!JSON.stringify(result).includes('private-diary'));
      assert.ok(!JSON.stringify(result).includes('已经完成不播报'));
      const ctx=context();ctx.enabledModules=new Set(['summary']);
      const omitted=await call('summary.brief.read',{modules:['tasks']},ctx);
      assert.deepEqual(omitted.data.omittedModules,['tasks']);assert.equal(omitted.coverage.complete,false);assert.equal(omitted.data.tasks,undefined);
      const more=await call('summary.brief.read',{date:f.today,modules:['tasks'],limit:20});assert.equal(more.data.tasks.total,48);
      assert.ok(academic.get('task',planned.id,a.userId));
    });
    await t.test('消息区分资讯和未读，过滤未授权任务来源，读取不改已读状态',async()=>{
      const inserted=[];
      const put=(id,user,kind,value)=>{inserted.push(id);f.database.execute('INSERT INTO campus_records VALUES (?,?,?,?,?)',id,user,kind,1,JSON.stringify({...value,id,version:1}));};
      const at=new Date().toISOString();
      const reminder={title:'领取材料',note:'带学生证',triggerAt:at,repeat:{kind:'none'},state:'active',source:'manual',sourceId:null,taskId:null,webDeliveredAt:at,readAt:null,robotState:'pending',robotSpeech:false,robotDeliveredAt:null,occurrence:1};
      put('daily_message_own',a.userId,'reminder',reminder);
      put('daily_message_other',f.actors[1].userId,'reminder',{...reminder,title:'other-inbox-private-marker'});
      put('daily_message_task',a.userId,'reminder',{...reminder,title:'restricted-task-message-marker',source:'task',taskId:'unavailable-task'});
      put('daily_message_read',a.userId,'reminder',{...reminder,title:'already-read-marker',readAt:at});
      put('daily_message_article',a.userId,'article',{title:'图书馆开放通知',content:'周末正常开放',publishedAt:at,updatedAt:at,sourceUrl:'https://example.test/library'});
      const ctx=context();ctx.enabledModules=new Set(['summary','reminders','campus']);
      const result=await call('summary.inbox.read',{},ctx);
      assert.ok(result.data.items.some(item=>item.kind==='unread_reminder'&&item.title==='领取材料'));
      assert.ok(result.data.items.some(item=>item.kind==='source_information'&&item.readState==='unknown'));
      for(const marker of ['other-inbox-private-marker','restricted-task-message-marker','already-read-marker'])assert.ok(!JSON.stringify(result).includes(marker));
      const saved=JSON.parse(f.database.queryOne('SELECT dto FROM campus_records WHERE id=?','daily_message_own').dto);assert.equal(saved.readAt,null);
      assert.ok(!ctx.accessedModules.has('journal'));assert.ok(!ctx.accessedModules.has('ledger'));
      await assert.rejects(()=>call('summary.inbox.read',{since:afterTomorrow}));
      for(const id of inserted)f.database.execute('DELETE FROM campus_records WHERE id=?',id);
    });
    await t.test('日程规划避开课程和已有日程，不保存，放不下的长目标不阻挡后续短目标',async()=>{
      const input={date:f.tomorrow,startLocalTime:'08:00',endLocalTime:'13:00',breakMinutes:5,goals:[{title:'短复习',durationMinutes:15},{title:'放不下的长任务',durationMinutes:300},{title:'午间整理',durationMinutes:30}]};
      const planned=(await call('planning.day.propose',input)).data;
      assert.equal(planned.saved,false);assert.equal(planned.proposals.length,2);assert.equal(planned.unplaced.length,1);
      assert.equal(planned.proposals[0].startsAt,academicUtc(f.tomorrow,'09:50','Asia/Shanghai'));
      assert.equal(planned.proposals[1].startsAt,academicUtc(f.tomorrow,'12:00','Asia/Shanghai'));
      assert.equal(s.registry.calendar.window(a.userId,{from:f.tomorrow,to:addAcademicDays(f.tomorrow,1)}).items.filter(item=>item.source==='personal').length,0);
      const overlap=(left,right)=>left.startsAt<right.endsAt&&left.endsAt>right.startsAt;
      const existing=s.registry.calendar.window(a.userId,{from:f.tomorrow,to:addAcademicDays(f.tomorrow,1)}).items.filter(item=>!item.marker&&!item.allDay);
      assert.ok(planned.proposals.every(item=>existing.every(other=>!overlap(item,other))));
      const restricted=context();restricted.enabledModules=new Set(['summary','calendar']);
      const incomplete=(await call('planning.day.propose',input,restricted)).data;
      assert.equal(incomplete.coverage.complete,false);assert.deepEqual(incomplete.proposals,[]);
      const event=s.registry.calendar.write(a,'create','',{title:'全天外出',timing:{kind:'all_day',startDate:f.tomorrow,endDateExclusive:addAcademicDays(f.tomorrow,1),timezone:'Asia/Shanghai'}},'daily:all-day:000001');
      const avoid=(await call('planning.day.propose',input)).data;assert.equal(avoid.proposals.length,0);assert.equal(avoid.unplaced.length,3);
      const allow=(await call('planning.day.propose',{...input,allDayPolicy:'allow'})).data;assert.equal(allow.proposals.length,2);assert.ok(allow.constraints.some(item=>item.allDay));
      s.registry.calendar.write(a,'cancel',event.id,{expectedVersion:event.version},'daily:cancel:0000001');
      const chosen=planned.proposals[0];
      const saved=(await call('calendar.create',{data:{title:chosen.title,timing:{kind:'timed',time:{startsAt:chosen.startsAt,endsAt:chosen.endsAt,timezone:'Asia/Shanghai'}}}})).data;
      assert.equal(saved.state,'succeeded');assert.equal(saved.undo.available,true);assert.equal(saved.receipt.verification,'read_back');
      assert.equal(s.undo(a,saved.id,{expectedVersion:saved.version}).state,'undone');
      await assert.rejects(()=>call('planning.day.propose',{...input,date:yesterday}));
      await assert.rejects(()=>call('planning.day.propose',{...input,startLocalTime:'13:00',endLocalTime:'08:00'}));
    });
    await t.test('工具初选与真实 Agent 执行路径可以直接使用简报命令',async()=>{
      const ctx=context();ctx.activeModules=new Set(['summary','calendar','tasks']);
      loadStarterTools(s.registry,ctx,'今日简报，看看今天安排');assert.ok(ctx.loadedTools.has('summary.brief.read'));
      loadStarterTools(s.registry,ctx,'我的消息');assert.ok(ctx.loadedTools.has('summary.inbox.read'));
      loadStarterTools(s.registry,ctx,'帮我规划空档');assert.ok(ctx.loadedTools.has('planning.day.propose'));
      let sequence=0;
      f.setResponder(async(req,res,body)=>{
        const messages=body.messages??[],called=messages.some(message=>(message.tool_calls??[]).some(tool=>tool.function.name==='summary_brief_read'));
        assert.ok(JSON.stringify(messages).includes('今日简报'));
        assert.ok(body.tools.some(tool=>tool.function.name==='summary_brief_read'));
        const next=called?null:{id:'daily_brief_call',type:'function',function:{name:'summary_brief_read',arguments:JSON.stringify({date:f.today,modules:['tasks'],limit:5})}};
        res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id:`daily_${++sequence}`,object:'chat.completion',created:1,model:body.model,choices:[{index:0,message:{role:'assistant',content:called?'已查询你的真实待处理事项。':null,...(next?{tool_calls:[next]}:{})},finish_reason:called?'stop':'tool_calls'}],usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30}}));return true;
      });
      const turn=s.submit(a,conv.id,{text:'/brief',routingMode:'auto'},'daily:command:brief:0001');
      const result=await waitForTurn(s,a,turn.id);assert.equal(result.state,'complete',result.error);
      assert.ok(result.toolActivity.some(tool=>tool.name==='summary.brief.read'));
      assert.ok(result.usedModules.includes('tasks'));
      assert.equal(s.detail(a,conv.id).messages[0].text,expandAssistantCommand('/brief'));
      assert.ok(s.detail(a,conv.id).messages.at(-1).sourceRefs.some(ref=>ref.module==='tasks'));
    });
  } finally {await f.close();}
});

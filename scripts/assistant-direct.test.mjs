import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantFixture,waitForTurn } from './fixtures/assistant-runtime.mjs';

test('Natural reminder times use Shanghai dates and refuse ambiguous or expired times',async()=>{
  const {reminderTime}=await import('../apps/server/src/modules/assistant/reminder-time.ts');
  const now=Date.parse('2026-10-14T06:00:00Z');
  for(const [when,expected] of [['半小时后','2026-10-14T06:30:00.000Z'],['十分钟后','2026-10-14T06:10:00.000Z'],['两小时后','2026-10-14T08:00:00.000Z'],['明晚八点','2026-10-15T12:00:00.000Z'],['后天上午九点半','2026-10-16T01:30:00.000Z'],['每周一下午两点','2026-10-19T06:00:00.000Z'],['下周一早上8点','2026-10-19T00:00:00.000Z'],['每天早上八点','2026-10-15T00:00:00.000Z'],['每月一号早上八点','2026-11-01T00:00:00.000Z'],['2026-10-18晚上8点','2026-10-18T12:00:00.000Z']])assert.equal(reminderTime({when},now).triggerAt,expected,when);
  for(const when of ['明天','一会儿','今天上午八点','明天25点','每月31号八点','0分钟后','明天吃饭八点','每周一开会下午两点','2026-02-30晚上8点'])assert.throws(()=>reminderTime({when},now));
  assert.equal(reminderTime({triggerAt:'2026-10-14T15:00:00+08:00'},now).triggerAt,'2026-10-14T07:00:00.000Z');
  assert.throws(()=>reminderTime({triggerAt:'2026-10-14T15:00:00+08:00',when:'半小时后'},now));
});

test('Direct personal actions, reminder scheduling and real compensation form a closed loop',async t=>{
  const f=await assistantFixture(),service=f.service,actor=f.actors[0],conv=service.createConversation(actor,{});
  const [{CampusService},{RobotVoiceService}]=await Promise.all([import('../apps/server/src/modules/campus/service.ts'),import('../apps/server/src/modules/devices/voice.ts')]);
  const robot=service.registry.robot,voice=new RobotVoiceService(robot,service),campus=new CampusService(service,robot,voice);
  await service.saveProfile(actor,'default',{...f.config,expectedVersion:f.profile.version,enabledModules:['summary','courses','projects','tasks','calendar','journal','resources','focus','reminders','devices','organizations']});
  const call=async(name,args,key=`test-direct:${crypto.randomUUID()}`)=>{const ctx=service.context(actor,conv.id,null);ctx.executionKey=key;return (await service.invoke(ctx,name,args)).data;};
  const undo=receipt=>service.undo(actor,receipt.id,{expectedVersion:receipt.version});
  const future=(minutes=60)=>new Date(Date.now()+minutes*60000).toISOString();
  try{
    await t.test('create saves immediately, retries are idempotent and ownership is enforced',async()=>{
      const saved=await call('tasks.create',{data:{title:'直接保存测试'}},'test-direct:create:0001');
      assert.equal(saved.state,'succeeded');assert.equal(saved.executionMode,'automatic');assert.equal(saved.receipt.verification,'read_back');assert.equal(saved.undo.available,true);
      assert.equal(service.registry.academic.get('task',saved.result.id,actor.userId).title,'直接保存测试');
      assert.equal((await call('tasks.create',{data:{title:'直接保存测试'}},'test-direct:create:0001')).id,saved.id);
      await assert.rejects(()=>call('tasks.create',{data:{title:'不同内容'}},'test-direct:create:0001'));
      assert.throws(()=>service.undo(f.actors[1],saved.id,{expectedVersion:1}));
      const reverted=undo(saved);assert.equal(reverted.state,'undone');assert.throws(()=>service.registry.academic.get('task',saved.result.id,actor.userId));
      assert.equal(undo(saved).state,'undone');
    });
    await t.test('updates restore selected fields and refuse later edits',async()=>{
      const created=await call('tasks.create',{data:{title:'字段撤销测试'}});
      const changed=await call('tasks.update',{id:created.result.id,expectedVersion:1,fields:['priority'],changes:{priority:'high',title:'不能提交的字段'}});
      assert.equal(changed.result.title,'字段撤销测试');assert.equal(changed.result.priorityMode,'manual');
      undo(changed);const restored=service.registry.academic.get('task',created.result.id,actor.userId);assert.equal(restored.priority,'normal');assert.equal(restored.priorityMode,'auto');
      assert.throws(()=>undo(created));
      const updated=await call('tasks.update',{id:restored.id,expectedVersion:restored.version,fields:['title'],changes:{title:'更新后标题'}});
      service.registry.academic.update('task',restored.id,actor.userId,{expectedVersion:updated.result.version,title:'网页后续修改'});
      assert.throws(()=>undo(updated));assert.equal(service.registry.academic.get('task',restored.id,actor.userId).title,'网页后续修改');
    });
    await t.test('reminders are native message center records with separate receipt states',async()=>{
      const count=campus.reminders(actor.userId).length;
      await assert.rejects(()=>call('reminders.create',{data:{title:'冲突规则',when:'每周一下午两点',repeat:'once'}}));assert.equal(campus.reminders(actor.userId).length,count);
      const weekly=await call('reminders.create',{data:{title:'每周提醒',when:'每周一下午两点'}});assert.equal(weekly.result.repeat,'weekly');
      await assert.rejects(()=>call('reminders.update',{id:weekly.result.id,expectedVersion:weekly.result.version,data:{when:'每周二下午两点',repeat:'once'}}));
      const renamed=await call('reminders.update',{id:weekly.result.id,expectedVersion:weekly.result.version,data:{title:'每周新名称'}});assert.equal(renamed.result.repeat,'weekly');undo(renamed);
      const saved=await call('reminders.create',{data:{title:'喝水',when:'半小时后'}});
      assert.equal(saved.result.source,'manual');assert.equal(saved.result.robotState,'disabled');assert.equal(saved.result.webDeliveredAt,null);
      const read=await call('reminders.get',{id:saved.result.id});assert.equal(read.title,'喝水');
      const changed=await call('reminders.update',{id:read.id,expectedVersion:read.version,data:{when:'明晚八点'}});
      assert.equal(changed.state,'succeeded');assert.notEqual(changed.result.triggerAt,read.triggerAt);
      undo(changed);assert.equal(campus.reminder(actor.userId,read.id).triggerAt,read.triggerAt);
      const current=campus.reminder(actor.userId,read.id),snoozed=await call('reminders.change',{id:current.id,expectedVersion:current.version,action:'snooze',minutes:10});
      undo(snoozed);assert.equal(campus.reminder(actor.userId,read.id).triggerAt,read.triggerAt);
      const current2=campus.reminder(actor.userId,read.id),cancelled=await call('reminders.change',{id:current2.id,expectedVersion:current2.version,action:'cancel'});undo(cancelled);assert.equal(campus.reminder(actor.userId,read.id).state,'active');
      assert.ok(!JSON.stringify(saved.result).includes('grantRevision'));assert.ok(!JSON.stringify(saved.result).includes('authority'));
    });
    await t.test('task lead time, completion and undo include linked future reminders',async()=>{
      const created=await call('tasks.create',{data:{title:'交报告',dueAt:future(120)}});
      const notice=await call('reminders.create',{data:{title:'交报告提醒',taskId:created.result.id,minutesBefore:30}});
      assert.equal(Date.parse(created.result.dueAt)-Date.parse(notice.result.triggerAt),30*60000);
      const started=await call('tasks.start',{id:created.result.id,expectedVersion:created.result.version});
      const finished=await call('tasks.complete',{id:created.result.id,expectedVersion:started.result.version});
      assert.equal(campus.reminder(actor.userId,notice.result.id).state,'cancelled');
      undo(finished);assert.equal(service.registry.academic.get('task',created.result.id,actor.userId).status,'in_progress');assert.equal(campus.reminder(actor.userId,notice.result.id).state,'active');
      const task2=await call('tasks.create',{data:{title:'撤销关联事项'}});const reminder2=await call('reminders.create',{data:{title:'关联提醒',taskId:task2.result.id,triggerAt:future()}});
      undo(task2);assert.equal(campus.reminder(actor.userId,reminder2.result.id).state,'cancelled');
      const oldTask=await call('tasks.create',{data:{title:'原模块提醒撤销',dueAt:future(120)}});
      service.registry.reminders.write(oldTask.result.id,actor.userId,{expectedVersion:0,triggerAt:future(60),note:'原网页提醒'},'test-direct:oldreminder:001');
      const moved=await call('tasks.update',{id:oldTask.result.id,expectedVersion:1,fields:['dueAt'],changes:{dueAt:future(180)}});assert.equal(service.registry.reminders.record(oldTask.result.id,actor.userId).value.state,'cancelled');undo(moved);assert.equal(service.registry.reminders.list(actor.userId).find(r=>r.taskId===oldTask.result.id).state,'active');
    });
    await t.test('organization scope retains confirmation and irreversible delete remains a draft',async()=>{
      const organization=service.registry.academic.create('organization',actor.userId,{name:'隔离组织'});
      const proposed=await call('projects.create',{data:{name:'组织项目',scope:{kind:'organization',organizationId:organization.id}}},'test-direct:organization:001');assert.equal(proposed.state,'pending');assert.ok(!service.registry.academic.list('project',actor.userId,{}).some(v=>v.name==='组织项目'));
      const saved=await service.confirm(actor,proposed.id,{expectedVersion:1,contentHash:proposed.contentHash});assert.equal(saved.state,'succeeded');assert.equal(saved.executionMode,'confirmed');assert.equal(saved.undo.available,false);assert.equal((await call('projects.create',{data:{name:'组织项目',scope:{kind:'organization',organizationId:organization.id}}},'test-direct:organization:001')).id,saved.id);
      const task=await call('tasks.create',{data:{title:'删除需确认'}}),ctx=service.context(actor,conv.id,null);
      const deletion=(await service.invoke(ctx,'tasks.delete_draft',{id:task.result.id,expectedVersion:1})).data;assert.equal(deletion.state,'pending');assert.equal(service.registry.academic.get('task',task.result.id,actor.userId).title,'删除需确认');
    });
    await t.test('undo group runs in reverse and rolls back everything on conflicts',async()=>{
      const first=await call('tasks.create',{data:{title:'整组甲'}}),second=await call('tasks.create',{data:{title:'整组乙'}});
      service.registry.academic.update('task',first.result.id,actor.userId,{expectedVersion:1,title:'已修改'});
      assert.throws(()=>service.undoGroup(actor,{conversationId:conv.id,executions:[first,second].map(d=>({executionId:d.id,expectedVersion:1}))}));
      assert.equal(service.registry.academic.get('task',second.result.id,actor.userId).title,'整组乙');assert.equal(service.draft(actor,second.id).state,'succeeded');
      const parent=await call('projects.create',{data:{name:'整组项目'}}),child=await call('tasks.create',{data:{title:'整组子任务',projectId:parent.result.id}});
      const group=service.undoGroup(actor,{conversationId:conv.id,executions:[parent,child].map(d=>({executionId:d.id,expectedVersion:1}))});assert.equal(group.items.length,2);assert.ok(group.items.every(v=>v.state==='undone'));
    });
    await t.test('calendar, journal and focus actions use existing validators',async()=>{
      const day=f.tomorrow,calendar=await call('calendar.create',{data:{title:'读书',timing:{kind:'timed',time:{startsAt:day+'T10:00:00.000Z',endsAt:day+'T11:00:00.000Z',timezone:'Asia/Shanghai'}}}});
      const cancelled=await call('calendar.cancel',{id:calendar.result.id,data:{expectedVersion:1}});undo(cancelled);assert.equal(service.registry.calendar.get(calendar.result.id,actor.userId).status,'active');
      const journal=await call('journal.create',{data:{title:'测试记录',content:'今天完成了开发',format:'markdown',journalDate:day}});assert.equal(journal.state,'succeeded');undo(journal);assert.ok(service.registry.journal.get(actor.userId,journal.result.id).deletedAt);
      const focus=await call('focus.start',{data:{title:'开发专注',durationMinutes:25}});assert.equal(focus.result.state,'running');undo(focus);assert.equal(service.registry.extensions.focus(actor.userId),null);
    });
    await t.test('robot speech checks scopes, uses normal schedule and stores no private authority in receipts',async()=>{
      const id='fixture_grant_direct',deviceSessionId='fixture_device_direct',epoch='fixture_epoch_direct',now=new Date().toISOString();
      robot.repo.saveGrant({id,version:1,createdAt:now,updatedAt:now,deviceSessionId,userId:actor.userId,role:'controller',scopes:['robot.audio'],state:'active',revokedAt:null},epoch);
      robot.authorize=async()=>({deviceSessionId,robot:{connectionEpoch:epoch},grant:{grantId:id,grantRevision:1}});
      const saved=await call('reminders.create',{data:{title:'起身活动一下',triggerAt:future(),robotSpeech:true,deviceSessionId}});
      assert.equal(saved.result.robotState,'pending');assert.equal(saved.result.robotDeliveredAt,null);assert.equal(saved.result.robotSpeech,true);assert.ok(!JSON.stringify(saved).includes(epoch));undo(saved);
      let active=true;const interrupted=service.context(actor,conv.id,null);interrupted.executionKey='test-direct:interrupted:001';const originalAssert=interrupted.assertActive;interrupted.assertActive=()=>{originalAssert();if(!active)throw new Error('本轮已停止');};const count=campus.reminders(actor.userId).length;
      robot.authorize=async()=>{active=false;return {deviceSessionId,robot:{connectionEpoch:epoch},grant:{grantId:id,grantRevision:1}};};await assert.rejects(()=>service.invoke(interrupted,'reminders.create',{data:{title:'取消途中',triggerAt:future(),robotSpeech:true,deviceSessionId}}));assert.equal(campus.reminders(actor.userId).length,count);
      robot.authorize=async()=>{robot.repo.saveGrant({id,version:2,createdAt:now,updatedAt:now,deviceSessionId,userId:actor.userId,role:'controller',scopes:['robot.audio'],state:'revoked',revokedAt:now},epoch);return {deviceSessionId,robot:{connectionEpoch:epoch},grant:{grantId:id,grantRevision:1}};};await assert.rejects(()=>call('reminders.create',{data:{title:'授权变化',triggerAt:future(),robotSpeech:true,deviceSessionId}}));assert.equal(campus.reminders(actor.userId).length,count);
      robot.authorize=async()=>{throw new Error('设备未授权');};const before=campus.reminders(actor.userId).length;
      await assert.rejects(()=>call('reminders.create',{data:{title:'不能保存播报',triggerAt:future(),robotSpeech:true,deviceSessionId}}));assert.equal(campus.reminders(actor.userId).length,before);
      const ctx=service.context(actor,conv.id,null);ctx.enabledModules.delete('devices');ctx.executionKey='test-direct:scope:001';await assert.rejects(()=>service.invoke(ctx,'reminders.create',{data:{title:'无模块权限',triggerAt:future(),robotSpeech:true,deviceSessionId}}));
    });
    await t.test('due web reminders are delivered by the real scheduler; delivered history survives cancellation',async()=>{
      const created=await call('reminders.create',{data:{title:'实际调度',triggerAt:future()}});
      const stored=campus.get('reminder',actor.userId,created.result.id);stored.triggerAt=new Date(Date.now()-1000).toISOString();f.database.execute('UPDATE campus_records SET dto=? WHERE id=?',JSON.stringify(stored),stored.id);
      await campus.tick();const delivered=campus.reminder(actor.userId,stored.id);assert.ok(delivered.webDeliveredAt);assert.ok(campus.deliveries(actor.userId).some(v=>v.id===stored.id));assert.equal(delivered.robotState,'disabled');assert.throws(()=>undo(created));
    });
    await t.test('Agent discovers direct tools, writes and returns complete without confirmation',async()=>{
      f.setResponder((_req,res,body)=>{
        const previous=body.messages?.filter(m=>m.role==='tool')??[],message=previous.length?{role:'assistant',content:'已添加待办：整理实验资料。'}:{role:'assistant',content:null,tool_calls:[{id:'direct_call',type:'function',function:{name:'tasks_create',arguments:JSON.stringify({data:{title:'整理实验资料'}})}}]};
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message}]}));return true;
      });
      const c=service.createConversation(actor,{}),turn=service.submit(actor,c.id,{text:'新增待办：整理实验资料',profileId:f.second.id,modules:['tasks']},'test-direct:agent:001');
      const result=await waitForTurn(service,actor,turn.id);assert.equal(result.state,'complete');const detail=service.detail(actor,c.id);assert.equal(detail.drafts[0].state,'succeeded');assert.equal(detail.drafts[0].executionMode,'automatic');assert.ok(detail.messages.at(-1).text.includes('已添加'));
      const tools=service.tools(actor);assert.ok(tools.some(t=>t.name==='tasks.create'&&t.mode==='action'));assert.ok(!tools.some(t=>t.name==='tasks.create_draft'));
    });
    await t.test('multi-step Agent writes complete the plan from actual saved receipts',async()=>{
      const sequence=[
        ['tools_select',{names:['work.plan','tasks.create']}],
        ['work_plan',{steps:[{id:'one',title:'记录第一项',module:'tasks',action:'create',dependsOn:[]},{id:'two',title:'记录第二项',module:'tasks',action:'create',dependsOn:['one']}]}],
        ['work_step',{id:'one',state:'running'}],['tasks_create',{data:{title:'计划直接保存甲'}}],['work_step',{id:'one',state:'complete'}],
        ['work_step',{id:'two',state:'running'}],['tasks_create',{data:{title:'计划直接保存乙'}}],['work_step',{id:'two',state:'complete'}],
      ];
      f.setResponder((_req,res,body)=>{const index=body.messages.filter(m=>m.role==='tool').length,entry=sequence[index],message=entry?{role:'assistant',content:null,tool_calls:[{id:`plan_direct_${index}`,type:'function',function:{name:entry[0],arguments:JSON.stringify(entry[1])}}]}:{role:'assistant',content:'两项待办均已保存。'};res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message}]}));return true;});
      const c=service.createConversation(actor,{}),turn=service.submit(actor,c.id,{text:'新增两项待办并按步骤记录',profileId:f.second.id,modules:['tasks']},'test-direct:plan:001');
      const finished=await waitForTurn(service,actor,turn.id);assert.equal(finished.state,'complete');assert.ok(finished.plan.every(s=>s.state==='complete'));assert.equal(service.detail(actor,c.id).drafts.length,2);assert.ok(service.detail(actor,c.id).drafts.every(d=>d.state==='succeeded'));
    });
  }finally{await campus.shutdown();await voice.shutdown();await f.close();}
});

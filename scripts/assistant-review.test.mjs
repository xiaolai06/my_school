import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistantFixture,waitForTurn} from './fixtures/assistant-runtime.mjs';
import {visibleHistory,historyScope} from '../apps/server/src/modules/assistant/history.ts';

const message=(id,turnId,text,sourceRefs=[])=>({id,conversationId:'unused',turnId,role:'user',text,sourceRefs,createdAt:'2026-01-01T00:00:00.000Z'});
function seedTurn(f,conv,id,modules=['journal']){
 const dto={id,conversationId:conv.id,state:'complete',error:null,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z',lastSeq:0,requestedSensitiveModules:modules.filter(m=>['journal','ledger','devices'].includes(m)),usedModules:modules,activeModules:modules,profileId:'default',routingMode:'auto',selectedModules:null};
 f.database.execute('INSERT INTO assistant_turns VALUES (?,?,?,?,?,?,?,?,?)',id,conv.id,f.actors[0].userId,f.actors[0].sessionId,dto.state,JSON.stringify(dto),'seed:'+id,'synthetic',f.profile.version);return dto;
}
function seedMessage(f,conv,dto){f.database.execute('INSERT INTO assistant_messages VALUES (?,?,?,?,?)',dto.id,conv.id,f.actors[0].userId,JSON.stringify({...dto,conversationId:conv.id}),dto.createdAt);}

test('历史范围缺失时隔离，兼容旧模块与实际访问范围',()=>{
 const allowed=new Set(['summary','tasks']);
 assert.deepEqual(historyScope({selectedModules:['tasks'],usedModules:['journal'],requestedSensitiveModules:['ledger']}),['tasks','journal','ledger']);
 const scopes=new Map([['private',['journal']],['task',['tasks']],['empty',[]]]);
 const items=visibleHistory([message('unknown','missing','secret'),message('private','private','secret'),message('public','task','visible'),message('current','now','current')],scopes,'now',allowed);
 assert.deepEqual(items.map(m=>m.id),['public','current']);
 assert.equal(visibleHistory([message('not-started','empty','cancelled private message')],scopes,'now',allowed).length,0);
 assert.equal(visibleHistory([message('source','task','secret',[{module:'journal'}])],scopes,'now',allowed).length,0);
});

test('超过 30 轮的对话不会向普通问题发送旧日记用户消息',async()=>{
 const f=await assistantFixture();try{
  const a=f.actors[0],s=f.service,conv=s.createConversation(a,{});
  for(let i=0;i<42;i++){const t=seedTurn(f,conv,'turn_history_'+i);seedMessage(f,conv,message('message_history_'+i,t.id,'PRIVATE_OLD_MARKER_'+i));}
  assert.equal(s.detail(a,conv.id).turns.length,30);
  const start=f.requests.length,t=s.submit(a,conv.id,{text:'明天有哪些课',routingMode:'auto'},'review:longhistory:1'),done=await waitForTurn(s,a,t.id);
  assert.equal(done.state,'complete',done.error);
  assert.ok(f.requests.length>start);
  assert.equal(JSON.stringify(f.requests.slice(start)).includes('PRIVATE_OLD_MARKER'),false);
  const other=s.createConversation(a,{});
  assert.throws(()=>s.context(a,other.id,t.id),e=>e.code==='VALIDATION_FAILED');
 }finally{await f.close();}
});

test('同毫秒消息按写入顺序读取，归档不挤掉活跃对话',async()=>{
 const f=await assistantFixture();try{
  const s=f.service,a=f.actors[0],conv=s.createConversation(a,{});
  seedMessage(f,conv,message('message_z',null,'first'));seedMessage(f,conv,message('message_a',null,'second'));
  assert.deepEqual(s.detail(a,conv.id).messages.map(m=>m.text),['first','second']);
  for(let i=0;i<105;i++){const archived={...conv,id:'conversation_archived_'+i,archived:true,updatedAt:'2099-01-01T00:00:00.000Z'};f.database.execute('INSERT INTO assistant_conversations VALUES (?,?,?,?)',archived.id,a.userId,JSON.stringify(archived),archived.updatedAt);}
  assert.ok(s.conversations(a).items.some(c=>c.id===conv.id));
  assert.equal(s.conversations(a).items.length,1);
 }finally{await f.close();}
});

test('真实确认时间决定刚才保存的记录，私有线索不挤掉可见候选',async()=>{
 const f=await assistantFixture();try{
  const s=f.service,a=f.actors[0],conv=s.createConversation(a,{}),ctx=s.context(a,conv.id,null);
  const first=(await s.invoke(ctx,'tasks.create_draft',{data:{title:'较早创建但最后保存'}})).data;
  const second=(await s.invoke(ctx,'tasks.create_draft',{data:{title:'较晚创建但先保存'}})).data;
  const setDate=(draft,fields)=>{const value=s.draft(a,draft.id);f.database.execute('UPDATE assistant_drafts SET dto=? WHERE id=?',JSON.stringify({...value,...fields}),draft.id);};
  setDate(first,{createdAt:new Date(Date.now()-30000).toISOString()});setDate(second,{createdAt:new Date(Date.now()-20000).toISOString()});
  const savedSecond=await s.confirm(a,second.id,{expectedVersion:second.version,contentHash:second.contentHash});
  setDate(second,{committedAt:new Date(Date.now()-10000).toISOString()});
  const task=s.registry.academic.list('task',a.userId,{})[0];
  const ref={module:'tasks',resourceId:task.id,title:task.title,version:task.version,readTool:'tasks.get'};
  seedMessage(f,conv,{...message('message_recent_query',null,'查询结果',[ref]),role:'assistant',createdAt:new Date(Date.now()-5000).toISOString()});
  const savedFirst=await s.confirm(a,first.id,{expectedVersion:first.version,contentHash:first.contentHash});
  assert.equal(savedFirst.state,'succeeded');assert.ok(savedFirst.committedAt);
  assert.equal(s.detail(a,conv.id).drafts[0].id,first.id);
  const recent=(await s.invoke(ctx,'context.records',{})).data;
  assert.equal(recent.items[0].record.id,savedFirst.result.id);
  const other=s.createConversation(a,{}),otherCtx=s.context(a,other.id,null);otherCtx.memoryModules=new Set(['summary','tasks']);
  const privateRefs=Array.from({length:45},(_,i)=>({module:'journal',resourceId:'private_'+i,title:'Private',version:1,readTool:'journal.get'}));
  seedMessage(f,other,{...message('message_private_refs',null,'混合查询',[...privateRefs,ref]),role:'assistant'});
  const scoped=(await s.invoke(otherCtx,'context.records',{})).data;
  assert.equal(scoped.items.length,1);assert.equal(scoped.items[0].record.id,task.id);assert.equal(scoped.coverage.truncated,false);
  assert.equal(savedSecond.state,'succeeded');
 }finally{await f.close();}
});

test('事件序号按轮次隔离，断点读取保持连续且拒绝无效游标',async()=>{
 const f=await assistantFixture();try{
  const s=f.service,a=f.actors[0],conv=s.createConversation(a,{}),one=seedTurn(f,conv,'turn_events_one',[]),two=seedTurn(f,conv,'turn_events_two',[]);
  for(let i=0;i<151;i++){s.emit(one.id,'review.event',{index:i});if(i%3===0)s.emit(two.id,'review.event',{index:i});}
  assert.equal(s.turn(a,one.id).lastSeq,151);assert.equal(s.turn(a,two.id).lastSeq,51);
  const first=s.events(a,one.id,0).items,next=s.events(a,one.id,100).items;
  assert.equal(first.length,100);assert.deepEqual(next.map(e=>e.seq),Array.from({length:51},(_,i)=>101+i));assert.equal(next[0].data.index,100);
  assert.equal(s.events(a,one.id,151).items.length,0);assert.throws(()=>s.events(a,one.id,Number.MAX_SAFE_INTEGER+1),e=>e.code==='VALIDATION_FAILED');
 }finally{await f.close();}
});

test('已确认周期提醒独立于旧模型模块偏好，触发和取消均有效',async()=>{
 const f=await assistantFixture();try{
  const ext=f.service.registry.extensions,a=f.actors[0];
  assert.equal(f.service.gateway.profile(a.userId).enabledModules.includes('reminders'),false);
  const schedule=ext.schedule(a.userId,{title:'隔离回归提醒',startDate:f.today,untilDate:f.tomorrow,time:'08:00',weekdays:[1,2,3,4,5,6,7]});
  const due=new Date(Date.now()-1000).toISOString();f.database.execute('UPDATE assistant_recurring_reminders SET next_at=? WHERE id=?',due,schedule.id);
  ext.tick();const notices=ext.notices(a.userId);
  assert.ok(notices.some(n=>n.scheduleId===schedule.id));assert.ok(ext.schedules(a.userId).find(r=>r.id===schedule.id).nextAt>due);
  ext.tick();assert.equal(ext.notices(a.userId).filter(n=>n.scheduleId===schedule.id).length,1);
  ext.cancelSchedule(a.userId,schedule.id,1);assert.equal(ext.schedules(a.userId).find(r=>r.id===schedule.id).state,'cancelled');
 }finally{await f.close();}
});


test('账本分页只计算可见流水的预算归属，摘要和分页总数保持准确',async()=>{
 const f=await assistantFixture();try{
  const l=f.service.registry.ledger,a=f.actors[0];
  const budget=l.createBudget(a.userId,{name:'分页预算',amountMinor:100000,startDate:f.today,endDate:f.tomorrow,rule:'all'});
  for(let i=0;i<60;i++)l.createEntry(a.userId,{type:'expense',amountMinor:100,occurredAt:f.today+'T04:00:00Z',category:'餐饮'});
  let matches=0;const original=l.matches.bind(l);l.matches=(...args)=>{matches++;return original(...args);};
  const filter={startDate:f.today,endDate:f.tomorrow,type:'all',scope:'all',search:'',page:2,limit:10};
  const page=l.list(a.userId,filter);assert.equal(page.total,60);assert.equal(page.items.length,10);assert.equal(page.hasMore,true);assert.ok(page.items.every(e=>e.budgetIds.includes(budget.id)));assert.equal(matches,10);
  matches=0;const summary=l.summary(a.userId,filter);assert.equal(summary.count,60);assert.equal(summary.expenseMinor,6000);assert.equal(matches,0);
 }finally{await f.close();}
});

test('校园来源查询真实标明截断和范围，不冒充全站搜索',async()=>{
 const f=await assistantFixture();try{
  const s=f.service,a=f.actors[0];await s.saveProfile(a,'default',{...f.config,expectedVersion:f.profile.version,enabledModules:['summary','campus','organizations']});
  for(let i=0;i<12;i++)s.registry.extensions.addInformation(a.userId,{title:'Campus match '+i,content:'Registered source',sourceUrl:'https://example.test/source/'+i,category:'来源',date:f.today});
  const conv=s.createConversation(a,{}),ctx=s.context(a,conv.id,null),result=await s.invoke(ctx,'campus.information.search',{query:'campus MATCH',limit:5});
  assert.equal(result.data.items.length,5);assert.equal(result.data.totalMatches,12);assert.equal(result.data.hasMore,true);assert.equal(result.coverage.truncated,true);assert.equal(result.coverage.complete,false);assert.ok(ctx.accessedModules.has('organizations'));
 }finally{await f.close();}
});


test('旧设置接口保留已保存模型名称，显式清空仍有效',async()=>{
 const f=await assistantFixture();try{
  const s=f.service,a=f.actors[0],named=await s.saveProfile(a,'default',{...f.config,expectedVersion:f.profile.version,modelIds:['fixture-campus','fixture-light'],modelNames:{'fixture-campus':'日常模型','fixture-light':'轻量模型'}});
  const {name,agentName,instructions,...legacy}=f.config;
  const saved=await s.saveSettings(a,{...legacy,expectedVersion:named.version,apiKey:undefined});
  assert.deepEqual(saved.modelNames,named.modelNames);assert.deepEqual(saved.modelIds,named.modelIds);assert.equal(saved.hasApiKey,true);
  const cleared=await s.saveSettings(a,{...legacy,expectedVersion:saved.version,modelNames:{},apiKey:undefined});assert.deepEqual(cleared.modelNames,{});
 }finally{await f.close();}
});

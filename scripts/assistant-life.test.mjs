/** Life routing and real SDK regression with synthetic credentials and an isolated DB. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistantModelDirectory,assistantModelIdentity,ASSISTANT_MODULES} from '@orulink/shared';
import {lifeModules,lifeMemoryModules,isLifeFollowUp,lifeGuidance} from '../apps/server/src/modules/assistant/life.ts';
import {assistantFixture,waitForTurn} from './fixtures/assistant-runtime.mjs';

test('生活场景初选、短句追问、话题切换与模型身份',()=>{
 let checks=0;const check=(name,value)=>{assert.ok(value,name);checks++;};
 for(const [text,module] of [['明天有哪些课','courses'],['今天的待办','tasks'],['查本月支出','ledger'],['午餐花了 25 元，记一下','ledger'],['看看昨天的日记','journal'],['记录今天的心情','journal'],['查英语资料','resources'],['查一下小组项目','projects'],['提醒我交报告','reminders'],['开始专注','focus'],['调低设备音量','devices']])check(text,lifeModules(text).includes(module));
 for(const text of ['A','选B','把第二条改一下','把刚才那个改到明天','补充截止日期'])check('follow-up '+text,isLifeFollowUp(text));
 check('short answer keeps last topic',lifeModules('A',['summary','journal']).includes('journal'));
 check('date-only follow-up keeps last topic',lifeModules('把刚才那个改到明天',['summary','tasks']).includes('tasks'));
 check('explicit new topic replaces private subject',!lifeModules('另外查英语资料',['summary','journal']).includes('journal'));
 check('a new generic chat does not carry previous journal subject',!lifeModules('你能帮我做什么',['journal']).includes('journal'));
 check('mood support alone does not read a diary',!lifeModules('我心情不好，陪我聊聊').includes('journal'));
 const ordinary=lifeMemoryModules('明天有哪些课',['journal','ledger','devices']);
 check('ordinary question omits private memory',['journal','ledger','devices'].every(m=>!ordinary.has(m)));
 check('explicit private question admits only that topic',lifeMemoryModules('查本月支出').has('ledger')&&!lifeMemoryModules('查本月支出').has('journal'));
 check('private follow-up retains the relevant memory',lifeMemoryModules('第二条',['journal']).has('journal'));
 check('trusted Shanghai dates are computed by code',lifeGuidance('明天','2026-10-07T16:30:00Z').includes('可信本地日期 2026-10-08')&&lifeGuidance('明天','2026-10-07T16:30:00Z').includes('明天 2026-10-09'));
 const profiles=[{id:'p1',name:'服务一',model:'same',modelIds:['same','other'],configured:true},{id:'p2',name:'服务二',model:'same',modelIds:['same'],configured:true}],directory=assistantModelDirectory(profiles);
 check('all saved models appear once per provider',directory.length===3);
 check('same model ID is bound to its own profile',assistantModelIdentity('p1','same')!==assistantModelIdentity('p2','same')&&directory[2].profileId==='p2');
 check('provider groups distinguish identical model IDs',directory[0].group!==directory[2].group);
 check('directory does not contain credentials',directory.every(m=>!('apiKey' in m)&&!('apiBaseUrl' in m)));
 console.log(`PASS life routing: ${checks} assertions.`);
});

test('自动访问生活工具、单查询直答、隐私上下文与真实候选',async()=>{
 const f=await assistantFixture();let checks=0;const check=(name,value)=>{assert.ok(value,name);checks++;};
 try{
  const s=f.service,a=f.actors[0],conv=s.createConversation(a,{});
  const send=async(text,key,profileId='default')=>{const t=s.submit(a,conv.id,{text,profileId,routingMode:'auto'},key),done=await waitForTurn(s,a,t.id);assert.notEqual(done.state,'failed',done.error);return done;};
  const query=await send('明天有哪些课和待办？','life:ordinary:00001');
  check('new web turn uses automatic routing without selected modules',query.routingMode==='auto'&&query.selectedModules===null);
  check('simple multi-source query does not create a work plan',!query.plan?.length);
  check('actual modules are recorded independently of initial routing',query.usedModules.includes('courses')&&query.usedModules.includes('tasks'));
  const ordinaryContext=s.context(a,conv.id,query.id);
  check('automatic tool pool covers every life module',ASSISTANT_MODULES.every(m=>ordinaryContext.enabledModules.has(m)));
  check('ordinary memory excludes private modules',['journal','ledger','devices'].every(m=>!ordinaryContext.memoryModules.has(m)));
  const recent=await s.invoke(ordinaryContext,'context.records',{});
  check('real query candidates retain order and source',recent.data.items[0].position===1&&recent.data.items[0].ref.module==='courses');
  const chosen=recent.data.items[1];check('second candidate has real accessible identity',chosen.position===2&&chosen.record.id&&chosen.record.version);
  const other=s.createConversation(f.actors[1],{});assert.throws(()=>s.context(f.actors[1],conv.id,query.id));checks++;
  check('other account conversation is separate',other.id!==conv.id);
  await s.invoke(ordinaryContext,'summary.day.read',{date:f.today,modules:['ledger']});check('nested aggregate reads audit the private module',s.turn(a,query.id).usedModules.includes('ledger')&&s.turn(a,query.id).requestedSensitiveModules.includes('ledger'));
  const journal=s.registry.journal.create(a.userId,{journalDate:f.today,title:'private-life-marker',content:'private-body-marker',format:'markdown'});
  const profile=await s.saveProfile(a,null,{...f.config,name:'自动生活服务',model:'fixture-life',enabledModules:['summary','tasks'],strictTools:false,streaming:false});
  let seq=0;
  f.setResponder(async(req,res,body)=>{
   if(body.model!=='fixture-life')return false;
   const messages=body.messages,last=[...messages].reverse().find(m=>m.role==='user'),input=typeof last?.content==='string'?last.content:Array.isArray(last?.content)?last.content.map(part=>part.text??'').join(''):'',calls=messages.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls??[]);
   const followUp=/^A$/.test(input),privateQuery=input.includes('日记'),wanted=followUp?'context_records':privateQuery?'journal_list':null;
   let next=wanted&&!calls.some(c=>c.function.name===wanted)?{name:wanted,args:followUp?{}:{date:f.today}}:null;
   if(next&&!body.tools.some(t=>t.function.name===wanted))next={name:'tools_select',args:{names:[wanted.replace('_','.')]}};
   const payload={id:`chatcmpl_life_${++seq}`,object:'chat.completion',created:1,model:body.model,choices:[{index:0,message:{role:'assistant',content:next?null:privateQuery?'日记记录已查询。':followUp?'已读取最近的实际对象。':'日常问题已处理。',...(next?{tool_calls:[{id:`call_life_${seq}`,type:'function',function:{name:next.name,arguments:JSON.stringify(next.args)}}]}:{})},finish_reason:next?'tool_calls':'stop'}],usage:{prompt_tokens:30,completion_tokens:10,total_tokens:40}};
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(payload));return true;
  });
  const privateTurn=await send('看看今天的日记','life:private:00001',profile.id);
  check('private query works without module checkbox or legacy profile subset',privateTurn.usedModules.includes('journal')&&privateTurn.requestedSensitiveModules.includes('journal'));
  check('private query has real record sources',s.detail(a,conv.id).messages.at(-1).sourceRefs.some(ref=>ref.resourceId===journal.id));
  const follow=await send('A','life:followup:00001',profile.id);
  check('one-letter follow-up loads context tool at entry',follow.toolActivity.some(t=>t.name==='context.records'));
  check('follow-up private scope survives a summary tool call',follow.requestedSensitiveModules.includes('journal'));
  const again=await send('第二条','life:followup:00002',profile.id);check('repeated short follow-up keeps the private topic',again.requestedSensitiveModules.includes('journal'));
  const day=await send('另外查明天的安排','life:topicchange:01',profile.id);
  const lastRequest=JSON.stringify(f.requests.at(-1).body);
  check('topic change drops private message history and record hints',!lastRequest.includes('private-life-marker')&&!lastRequest.includes('private-body-marker')&&!lastRequest.includes('看看今天的日记'));
  check('topic change removes private scope',!day.requestedSensitiveModules.length);
  const ctx=s.context(a,conv.id,day.id),memory=await s.invoke(ctx,'context.records',{});
  check('recent object lookup respects current purpose',memory.data.items.every(i=>i.ref.module!=='journal'));
  await assert.rejects(()=>s.invoke(ctx,'tasks.get',{id:s.registry.academic.list('task',f.actors[1].userId,{})[0].id}),error=>error.code==='NOT_FOUND'||error.code==='FORBIDDEN');checks++;
  const privateAgain=await send('记录今天的日记','life:batch:0000001',profile.id),batchCtx=s.context(a,conv.id,privateAgain.id);
  const jd=(await s.invoke(batchCtx,'journal.create_draft',{data:{journalDate:f.today,content:'private-batch-marker',format:'markdown'}})).data;
  const td=(await s.invoke(batchCtx,'tasks.create_draft',{data:{title:'public-batch-task'}})).data;
  const group=(await s.invoke(batchCtx,'actions.batch_draft',{draftIds:[jd.id,td.id]})).data;
  const pendingDay=await send('另外查明天的课程','life:batch:0000002',profile.id),pendingCtx=s.context(a,conv.id,pendingDay.id);
  const pendingMemory=(await s.invoke(pendingCtx,'context.records',{})).data;
  check('mixed pending batch does not leak a private draft through summary',!pendingMemory.drafts.some(d=>d.id===group.id||d.id===jd.id)&&!JSON.stringify(f.requests.at(-1).body).includes('private-batch-marker'));
  const committed=await s.confirm(a,group.id,{expectedVersion:group.version,contentHash:group.contentHash});check('automatic mixed batch still commits authorized real records',committed.state==='succeeded');
  await send('查明天的课','life:batch:0000003',profile.id);check('mixed saved receipts do not leak private child content',!JSON.stringify(f.requests.at(-1).body).includes('private-batch-marker'));
  console.log(`PASS automatic life tools: ${checks} assertions; isolated provider, no paid calls.`);
 }finally{await f.close();}
});

/** Real SDK + isolated business services; no saved credentials or paid provider calls. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistantFixture,waitForTurn} from './fixtures/assistant-runtime.mjs';
import {compatibleFetch} from '../apps/server/src/modules/assistant/provider.ts';

import {protocolResponder} from './fixtures/assistant-loop.mjs';

for(const protocol of ['chat_completions','responses'])test(`连续 CRUD、草稿修订、多事项计划和模型选择：${protocol}`,async()=>{
 const f=await assistantFixture();let checks=0;const check=(name,value)=>{assert.ok(value,name);checks++;};
 try{
  f.setResponder(protocolResponder());const a=f.actors[0],s=f.service;
  const p=await s.saveProfile(a,null,{...f.config,name:`Loop ${protocol}`,model:'fixture-loop-a',modelIds:['fixture-loop-a','fixture-loop-b'],protocol,strictTools:false,streaming:false});
  const copy=await s.duplicateProfile(a,p.id);check('copy has independent identity and retains encrypted key',copy.id!==p.id&&copy.hasApiKey&&copy.modelIds.length===2);
  const keys=f.db.prepare('SELECT id,encrypted_key FROM assistant_profiles WHERE owner_id=?').all(a.userId);check('copy ciphertext is re-bound, never plaintext',keys.find(k=>k.id===copy.id).encrypted_key!==keys.find(k=>k.id===p.id).encrypted_key&&!JSON.stringify(keys).includes('synthetic-test-key-only'));
  await assert.rejects(()=>s.duplicateProfile(f.actors[1],p.id));checks++;
  const conv=s.createConversation(a,{});assert.throws(()=>s.submit(a,conv.id,{text:'测试',profileId:p.id,model:'unlisted-model'},'loop:unlisted:001'));checks++;
  const send=async(text,key)=>{const t=s.submit(a,conv.id,{text,profileId:p.id,model:'fixture-loop-b',routingMode:'auto'},key);const result=await waitForTurn(s,a,t.id);assert.notEqual(result.state,'failed',result.error);return result;};
  const first=await send('创建连续联调任务','loop:create:00001');check('chosen model is used by SDK',first.model==='fixture-loop-b'&&f.requests.at(-1).body.model==='fixture-loop-b');
  const original=s.detail(a,conv.id).drafts.find(d=>d.turnId===first.id);check('create is only a draft',first.state==='awaiting_confirmation'&&!s.registry.academic.list('task',a.userId,{}).some(t=>t.title==='联调连续任务'));
  const revised=await send('补充未确认草稿的截止时间','loop:revise:00001'),newDraft=s.detail(a,conv.id).drafts.find(d=>d.turnId===revised.id);
  check('follow-up revises existing draft and moves confirmation to latest turn',newDraft.id===original.id&&newDraft.version===2&&s.turn(a,first.id).state==='complete');
  check('explicit timezone converted to UTC',newDraft.proposed.dueAt==='2026-10-08T10:00:00.000Z');
  await assert.rejects(()=>s.confirm(a,original.id,{expectedVersion:original.version,contentHash:original.contentHash}));checks++;
  const receipt=await s.confirm(a,newDraft.id,{expectedVersion:newDraft.version,contentHash:newDraft.contentHash});const saved=s.registry.academic.get('task',receipt.result.id,a.userId);
  check('confirm creates a real record',receipt.state==='succeeded'&&saved.dueAt==='2026-10-08T10:00:00.000Z');
  const ctx=s.context(a,conv.id,null,p.id),resolved=await s.invoke(ctx,'entities.resolve',{module:'tasks',query:'alpha 高等数学'});
  check('search matches description and course alias without user ID',resolved.data.items.some(t=>t.id===saved.id));
  const recent=await s.invoke(ctx,'context.records',{query:'联调连续任务'});check('saved record is refreshed with real ID and version',recent.data.items[0].record.id===saved.id&&recent.data.items[0].record.version===1&&recent.data.drafts.length===0);
  const aliasRecent=await s.invoke(ctx,'context.records',{query:'ALPHA 高等数学'});check('recent record search matches names and content aliases',aliasRecent.data.items[0].record.id===saved.id);
  assert.throws(()=>s.context(f.actors[1],conv.id,null,p.id));checks++;
  const multiple=await send('多事项联调：查询刚保存的任务，修改截止和优先级，再查询其他任务','loop:multiple:001');
  check('plan records all three outcomes',multiple.plan.length===3&&multiple.plan[0].state==='complete'&&multiple.plan[1].state==='awaiting_confirmation'&&multiple.plan[2].state==='complete');
  check('plan does not claim an unconfirmed write is complete',s.registry.academic.get('task',saved.id,a.userId).version===1);
  check('only real records appear as query sources',s.detail(a,conv.id).messages.at(-1).sourceRefs.every(ref=>ref.module==='tasks'&&!['read','edit','other'].includes(ref.resourceId)));
  if(protocol==='chat_completions')check('reasoning replay is present on SDK follow-up',f.requests.some(r=>r.body.messages?.some(m=>m.reasoning_content?.startsWith('isolated reasoning for '))));
  const update=s.detail(a,conv.id).drafts.find(d=>d.turnId===multiple.id);check('update retains the selected field preview',update.proposed.dueAt==='2026-10-09T10:00:00.000Z'&&update.proposed.priority==='high');
  const updated=await s.confirm(a,update.id,{expectedVersion:update.version,contentHash:update.contentHash}),latest=s.registry.academic.get('task',saved.id,a.userId);
  check('saved update is queryable and does not change unrelated fields',updated.state==='succeeded'&&latest.version===2&&latest.dueAt==='2026-10-09T10:00:00.000Z'&&latest.priorityMode==='manual'&&latest.source.kind===saved.source.kind&&latest.description===saved.description);
  check('write preview identifies the real target',update.target.resourceId===saved.id&&update.target.title==='联调连续任务');
  check('confirmation completes write step',s.turn(a,multiple.id).plan.every(step=>step.state==='complete'));
  await assert.rejects(()=>s.invoke(s.context(a,conv.id,multiple.id,p.id),'work.plan',{steps:[{id:'a',title:'环',module:'tasks',action:'read',dependsOn:['a']}]}),error=>error.code==='VALIDATION_FAILED'&&error.message.includes('成环'));checks++;
  const failed=s.submit(a,conv.id,{text:'失败事项联调',profileId:p.id,model:'fixture-loop-b',routingMode:'auto'},'loop:failed:00001'),failure=await waitForTurn(s,a,failed.id);
  check('provider failure ends running and pending plan steps',failure.state==='failed'&&failure.plan.every(step=>step.state==='failed')&&failure.plan.every(step=>step.error));
  const conflicting=await send('多事项联调：查询后修改，核对版本冲突','loop:conflict:0001'),stale=s.detail(a,conv.id).drafts.find(d=>d.turnId===conflicting.id);
  s.registry.academic.update('task',saved.id,a.userId,{expectedVersion:latest.version,description:'网页另行更新过的内容'});
  const rejectedSave=await s.confirm(a,stale.id,{expectedVersion:stale.version,contentHash:stale.contentHash});check('failed confirmation closes its plan step without overwriting a newer record',rejectedSave.state==='failed'&&s.turn(a,conflicting.id).plan[1].state==='failed'&&s.turn(a,conflicting.id).plan[1].error&&s.registry.academic.get('task',saved.id,a.userId).description==='网页另行更新过的内容');
  const {name,agentName,instructions,...legacy}=f.config;
  const storedSettings=await s.saveSettings(a,{...legacy,expectedVersion:f.profile.version,modelIds:['fixture-campus','fixture-light'],reasoningEffort:'low'}),olderClient=await s.saveSettings(a,{...legacy,expectedVersion:storedSettings.version});
  check('legacy settings keeps the model list and new-account defaults are compatible',olderClient.modelIds.length===2&&olderClient.reasoningEffort==='low'&&s.settings(f.actors[1].userId).strictTools===false&&s.settings(f.actors[1].userId).reasoningEffort==='auto');
  console.log(`PASS ${protocol}: ${checks} assertions; isolated protocol fixture, no paid API.`);
 }finally{await f.close();}
});

test('兼容服务流式思考回放与默认参数隔离',async()=>{
 const requests=[],encoder=new TextEncoder();let round=0;
 const fakeFetch=async(_url,init)=>{requests.push(JSON.parse(init.body));round++;if(round>1)return new Response('{"choices":[]}',{headers:{'content-type':'application/json'}});
  const content=['data: {"choices":[{"index":0,"delta":{"reasoning_content":"fixture-only "}}]}\n\n','data: {"choices":[{"index":0,"delta":{"reasoning_content":"reasoning","tool_calls":[{"index":0,"id":"call_"}]}}]}\n\n','data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"fixture"}]},"finish_reason":"tool_calls"}]}\n\n','data: [DONE]\n\n'].join('');
  return new Response(new ReadableStream({start(controller){const bytes=encoder.encode(content);for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7));controller.close();}}),{headers:{'content-type':'text/event-stream'}});
 };
 const request=compatibleFetch(new URL('https://compatible.example.test/v1'),fakeFetch,{reasoningEffort:'auto'});
 const first=await request('https://compatible.example.test/v1/chat/completions',{body:'{"messages":[],"parallel_tool_calls":false}'});assert.ok((await first.text()).includes('fixture-only'));
 await request('https://compatible.example.test/v1/chat/completions',{body:JSON.stringify({messages:[{role:'assistant',content:null,tool_calls:[{id:'call_fixture'}]}]})});
 assert.equal(requests[1].messages[0].reasoning_content,'fixture-only reasoning');assert.equal(requests[0].reasoning_effort,undefined);assert.equal(requests[0].parallel_tool_calls,undefined);
 const responses=[];const reasoning=compatibleFetch(new URL('https://compatible.example.test/v1'),async(_u,i)=>{responses.push(JSON.parse(i.body));return new Response('{}',{headers:{'content-type':'application/json'}});},{reasoningEffort:'low'});
 await reasoning('https://compatible.example.test/v1/responses',{body:'{"input":[]}'});assert.deepEqual(responses[0].reasoning,{effort:'low'});
 console.log('PASS protocol reasoning: 5 assertions; synthetic responses only.');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantFixture,waitForTurn } from './fixtures/assistant-runtime.mjs';
test('Assistant gateway, dynamic tools and confirmation use real services with an isolated protocol fixture',async()=>{
 const f=await assistantFixture(),actor=f.actors[0],service=f.service;let checks=0;
 const check=(name,condition)=>{assert.ok(condition,name);checks++;console.log('PASS '+name);};
 try{
  const conv=service.createConversation(actor,{}),first=service.submit(actor,conv.id,{text:'明天有哪些课和待办？',modules:['courses','tasks']},'fixture:first:00001');
  let result=await waitForTurn(service,actor,first.id);check('streaming read completes',result.state==='complete');
  let detail=service.detail(actor,conv.id);check('Markdown answer uses seeded real course data',detail.messages.at(-1).text.includes('高等数学'));
  check('initial schemas bounded to nine',f.requests[0].body.tools.length<=9&&result.loadedToolCount<=9);
  check('tool evidence and provider usage persist',result.toolActivity.length===2&&result.usage.totalTokens===450&&detail.messages.at(-1).sourceRefs.length>0);
  const same=service.submit(actor,conv.id,{text:'明天有哪些课和待办？',modules:['courses','tasks']},'fixture:first:00001');check('stable request prevents duplicate messages',same.id===first.id&&service.detail(actor,conv.id).messages.length===2);
  assert.throws(()=>service.submit(actor,conv.id,{text:'其他输入'},'fixture:first:00001'));checks++;
  const create=service.submit(actor,conv.id,{text:'新增待办：预习高数',profileId:f.second.id,modules:['tasks']},'fixture:create:0001');
  result=await waitForTurn(service,actor,create.id);check('same conversation switches model and module',result.state==='awaiting_confirmation'&&result.profileId===f.second.id&&result.activeModules.every(m=>['summary','tasks'].includes(m)));
  detail=service.detail(actor,conv.id);const draft=detail.drafts.find(d=>d.turnId===create.id);check('draft does not write business data',!service.registry.academic.list('task',actor.userId,{}).some(t=>t.title==='预习高数'));
  const confirmation={expectedVersion:draft.version,contentHash:draft.contentHash};const saved=await service.confirm(actor,draft.id,confirmation);check('confirmation writes actual native task',saved.state==='succeeded'&&service.registry.academic.list('task',actor.userId,{}).some(t=>t.title==='预习高数'));
  check('repeat confirmation returns same receipt',(await service.confirm(actor,draft.id,confirmation)).result.id===saved.result.id);
  const before=f.requests.length,select=service.submit(actor,conv.id,{text:'任务工具选择测试',modules:['tasks']},'fixture:select:0001');result=await waitForTurn(service,actor,select.id);
  check('tool selection works on next SDK round',result.state==='complete'&&f.requests.slice(before).some(r=>r.body.tools.some(t=>t.function.name==='summary_day_read')));
  check('explicit scope filters earlier course context',!f.requests[before].body.messages.some(m=>String(m.content).includes('高等数学')));
  const ctx=service.context(actor,conv.id,select.id);await assert.rejects(()=>service.invoke(ctx,'courses.list',{}));checks++;
  await assert.rejects(()=>service.invoke(ctx,'journal.list',{}));checks++;
  assert.throws(()=>service.detail(f.actors[1],conv.id));checks++;
  check('no API key is returned by profile endpoints',!JSON.stringify(service.profiles(actor)).includes('synthetic-test-key-only'));
  check('credentials encrypted at rest',!f.db.prepare('SELECT encrypted_key FROM assistant_settings').get().encrypted_key.includes('synthetic-test-key-only'));
  await assert.rejects(()=>service.saveProfile(actor,null,{...f.config,apiBaseUrl:'http://169.254.169.254/latest'}));checks++;
  await assert.rejects(()=>service.saveProfile(actor,null,{...f.config,apiBaseUrl:'https://user:password@example.test/v1'}));checks++;
  assert.throws(()=>service.submit(actor,conv.id,{text:'查看账本',modules:['ledger']},'fixture:forbidden:1'));checks++;
  // Version and profile identity remain bound to drafts even when the conversation chooses another model.
  const staleTurn=service.submit(actor,conv.id,{text:'新增待办：预习高数',profileId:f.second.id,modules:['tasks']},'fixture:stale:00001');await waitForTurn(service,actor,staleTurn.id);const staleDraft=service.detail(actor,conv.id).drafts.find(d=>d.turnId===staleTurn.id);
  await assert.rejects(()=>service.confirm(actor,staleDraft.id,{expectedVersion:staleDraft.version,contentHash:'0'.repeat(64)}));checks++;
  await service.saveProfile(actor,f.second.id,{...f.config,expectedVersion:f.second.version,name:'轻量助手',model:'fixture-light',streaming:false,apiKey:undefined});
  await assert.rejects(()=>service.confirm(actor,staleDraft.id,{expectedVersion:staleDraft.version,contentHash:staleDraft.contentHash}));checks++;
  service.reject(actor,staleDraft.id,{expectedVersion:staleDraft.version,contentHash:staleDraft.contentHash});check('stale draft can be rejected to resume the conversation',service.turn(actor,staleTurn.id).state==='complete');
  // A failed SDK run preserves a pending preview, but a batch cannot mix profile identities.
  const manual=service.context(actor,conv.id,null,f.second.id),one=await service.invoke(manual,'tasks.create_draft',{data:{title:'批量一'}}),two=await service.invoke(manual,'tasks.create_draft',{data:{title:'批量二'}});
  const batch=await service.invoke(manual,'actions.batch_draft',{draftIds:[one.data.id,two.data.id]});const batchDraft=batch.data;
  const countBefore=service.registry.academic.list('task',actor.userId,{}).length;const batchReceipt=await service.confirm(actor,batchDraft.id,{expectedVersion:batchDraft.version,contentHash:batchDraft.contentHash});check('profile scoped batch commits both native records atomically',batchReceipt.state==='succeeded'&&service.registry.academic.list('task',actor.userId,{}).length===countBefore+2);
  const foreign=await service.invoke(service.context(actor,conv.id,null,'default'),'tasks.create_draft',{data:{title:'默认模型草稿'}}),sameProfile=await service.invoke(manual,'tasks.create_draft',{data:{title:'另一模型草稿'}});await assert.rejects(()=>service.invoke(manual,'actions.batch_draft',{draftIds:[foreign.data.id,sameProfile.data.id]}));checks++;
  service.reject(actor,foreign.data.id,{expectedVersion:foreign.data.version,contentHash:foreign.data.contentHash});service.reject(actor,sameProfile.data.id,{expectedVersion:sameProfile.data.version,contentHash:sameProfile.data.contentHash});
  const responses=await service.saveProfile(actor,null,{...f.config,name:'Responses 测试',model:'fixture-responses',protocol:'responses',streaming:false});const responseTurn=service.submit(actor,conv.id,{text:'测试连接',profileId:responses.id,modules:['tasks']},'fixture:responses:1');result=await waitForTurn(service,actor,responseTurn.id);check('Responses protocol adapter completes',result.state==='complete'&&result.usage.totalTokens===60);
  const bad=await service.saveProfile(actor,null,{...f.config,name:'异常测试',model:'fixture-error'});const failure=service.submit(actor,conv.id,{text:'测试连接',profileId:bad.id,modules:['tasks']},'fixture:failure:001');result=await waitForTurn(service,actor,failure.id);check('provider 401 has a safe error',result.state==='failed'&&result.error.includes('拒绝访问')&&!result.error.includes('fixture-only-secret'));
  const slow=await service.saveProfile(actor,null,{...f.config,name:'停止测试',model:'fixture-slow'});const stopped=service.submit(actor,conv.id,{text:'测试连接',profileId:slow.id,modules:['tasks']},'fixture:stop:000001');await new Promise(r=>setTimeout(r,50));service.cancel(actor,stopped.id);await new Promise(r=>setTimeout(r,60));check('cancel stops active generation',service.turn(actor,stopped.id).state==='cancelled');
  const edit=service.submit(actor,conv.id,{text:'测试配置变更',profileId:slow.id,modules:['tasks']},'fixture:change:0001');await new Promise(r=>setTimeout(r,50));await service.saveProfile(actor,slow.id,{...f.config,expectedVersion:slow.version,name:'停止测试',model:'fixture-slow',apiKey:undefined});check('changing a profile cancels its active turn',service.turn(actor,edit.id).state==='cancelled');
  await service.shutdown();assert.throws(()=>service.submit(actor,conv.id,{text:'关闭后不能再提交'},'fixture:shutdown:01'));checks++;check('shutdown drains outstanding runs before database closes',service.turn(actor,edit.id).state==='cancelled');
  console.log(`Completed ${checks} assertions. Fixture provider only; no live credentials, database or paid API.`);
 }finally{await f.close();}
});

/** Agent protocol fixture is local only; no microphone, hardware or external model calls. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistantFixture,waitForTurn} from './fixtures/assistant-runtime.mjs';
test('计时场景：短句路由专注，但音乐/监听暂停不被误选为计时',async()=>{
 const [{focusSceneIntent},{chooseModules}]=await Promise.all([import('../apps/server/src/modules/assistant/life.ts'),import('../apps/server/src/modules/assistant/routing.ts')]);
 const allowed=new Set(['summary','focus','devices','tasks','calendar']);
 assert.deepEqual(chooseModules('我累了，暂停一下',allowed,null,[],true),['summary','focus']);
 assert.equal(focusSceneIntent('我累了',true),'feeling');assert.equal(focusSceneIntent('继续专注',true),'resume');
 assert.equal(focusSceneIntent('暂停音乐',true),null);assert.equal(focusSceneIntent('关闭监听',true),null);assert.equal(focusSceneIntent('暂停一下',false),null);
 assert.deepEqual(chooseModules('我累了，暂停一下',allowed,['tasks'],[],true),['summary','tasks']);
});
test('真实 Agent 调用：我累了暂停一下/继续专注，只有感受时不修改计时',async()=>{
 const f=await assistantFixture(),s=f.service,a=f.actors[0];
 try{
  const profile=await s.saveProfile(a,null,{...f.config,name:'专注倾听测试',model:'fixture-focus',streaming:false,enabledModules:['summary','focus']}),conv=s.createConversation(a,{});
  const focus=s.registry.extensions.focusWrite(a.userId,'start',{title:'复习数学',durationMinutes:25});
  let intent='pause',sequence=0;
  f.setResponder((_req,res,body)=>{
   const instructions=body.messages?.filter(m=>m.role==='system'||m.role==='developer').map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n')??'';
   assert.match(instructions,/仅说.*我累了/);assert.match(instructions,/不能为了暂停计时关闭麦克风/);
   const names=(body.tools??[]).map(t=>t.function?.name),calls=(body.messages??[]).filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls??[]).map(t=>t.function.name);
   let next=null,reply='听起来你有点累了，要暂停专注休息一下吗？';
   if(intent!=='feeling'){
    if(!calls.includes('focus_get_active'))next={name:'focus_get_active',args:{}};
    else if(!calls.includes('focus_'+intent)){
     const current=s.registry.extensions.focus(a.userId);next={name:'focus_'+intent,args:{id:current.id,expectedVersion:current.version}};
    }else reply=intent==='pause'?'计时已暂停，休息一下吧。':'已继续专注计时。';
   }
   if(next)assert.ok(names.includes(next.name),`tool must already be available: ${next.name}`);
   const message=next?{role:'assistant',content:null,tool_calls:[{id:'focus_call_'+(++sequence),type:'function',function:{name:next.name,arguments:JSON.stringify(next.args)}}]}:{role:'assistant',content:reply};
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message}]}));return true;
  });
  const send=async text=>{const submitted=s.submit(a,conv.id,{text,profileId:profile.id,routingMode:'auto'},'focus_voice_'+crypto.randomUUID(),'robot_voice'),done=await waitForTurn(s,a,submitted.id);assert.equal(done.state,'complete',done.error);return done;};
  const paused=await send('我累了，暂停一下');assert.equal(s.registry.extensions.focus(a.userId).state,'paused');assert.ok(paused.toolActivity.some(t=>t.name==='focus.pause'&&t.status==='succeeded'));
  intent='resume';await send('继续专注');assert.equal(s.registry.extensions.focus(a.userId).state,'running');
  intent='feeling';const version=s.registry.extensions.focus(a.userId).version,feeling=await send('我有点累了');assert.equal(s.registry.extensions.focus(a.userId).version,version);assert.ok(!feeling.toolActivity.some(t=>t.name==='focus.pause'));
  assert.equal(s.registry.extensions.focus(a.userId).id,focus.id);
 }finally{await f.close();}
});

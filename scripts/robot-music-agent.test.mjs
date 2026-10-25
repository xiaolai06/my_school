/** Real Agent SDK with a loopback fixture model, synthetic account and local catalog. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistantFixture,waitForTurn} from './fixtures/assistant-runtime.mjs';
for(const protocol of ['chat_completions','responses'])test(`Agent实际调用选歌工具并返回真实曲名：${protocol}`,async()=>{
 const f=await assistantFixture();
 try{
  const {MusicCatalog,RobotMusicService}=await import('../apps/server/src/modules/devices/music.ts');
  const s=f.service,a=f.actors[0],actor={...a,expiresAt:new Date(Date.now()+3600000).toISOString()};let plays=0,seq=0;
  const music=new RobotMusicService({session:()=>actor,authorize:async()=>{}},{standalone:async()=>{plays++;},stopVoice:async()=>music.voiceProgress(actor,'stopped')},new MusicCatalog());
  const mode=ctx=>s.turn(ctx.actor,ctx.turnId).interactionMode==='robot_voice'?ctx.turnId:undefined;
  s.registry.music={catalog:(ctx,args)=>{ctx.assertActive();return {tracks:music.catalog.list(args)};},status:ctx=>music.state(actor),play:(ctx,args)=>music.play(actor,{deviceSessionId:'ds',...args},mode(ctx)),next:ctx=>music.next(actor,'ds',mode(ctx)),stop:ctx=>music.stop(actor)};
  f.setResponder(async(req,res,body)=>{
   if(body.model!=='fixture-music')return false;
   const messages=body.messages??body.input,last=[...messages].reverse().find(m=>m.role==='user'),input=typeof last.content==='string'?last.content:last.content.map(p=>p.text??'').join('');
   const called=messages.flatMap(m=>m.type==='function_call'?[m.name]:(m.tool_calls??[]).map(t=>t.function.name)),names=body.tools.map(t=>t.function?.name??t.name);
   const wanted=/停止|不想听/.test(input)?'music_stop':/换一首/.test(input)?'music_next':/有哪些/.test(input)?'music_list':/状态/.test(input)?'music_status':'music_play';
   let next=!called.includes(wanted)?{name:wanted,args:/放松/.test(input)?{category:'relaxing'}:{}}:null;
   if(next&&!names.includes(wanted))next={name:'tools_select',args:{names:[wanted.replace('_','.')]}};
   const outputs=messages.filter(m=>m.role==='tool'||m.type==='function_call_output').map(m=>JSON.parse(m.content??m.output));
   const result=outputs.at(-1)?.data,reply=result?.track?`好呀，给你放一首《${result.track.title}》。`:result?.tracks?'已读取当前内置曲库。':`音乐状态：${result?.state??'未知'}。`;
   const callId='call_music_'+(++seq);
   let payload;
   if(protocol==='responses')payload={id:'resp_'+seq,object:'response',created_at:1,status:'completed',model:body.model,output:next?[{id:'fc_'+seq,type:'function_call',call_id:callId,name:next.name,arguments:JSON.stringify(next.args),status:'completed'}]:[{id:'msg_'+seq,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:reply,annotations:[]}]}],usage:{input_tokens:30,output_tokens:10,total_tokens:40,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
   else payload={id:'chatcmpl_'+seq,object:'chat.completion',created:1,model:body.model,choices:[{index:0,message:{role:'assistant',content:next?null:reply,...(next?{tool_calls:[{id:callId,type:'function',function:{name:next.name,arguments:JSON.stringify(next.args)}}]}:{})},finish_reason:next?'tool_calls':'stop'}],usage:{prompt_tokens:30,completion_tokens:10,total_tokens:40}};
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(payload));return true;
  });
  const profile=await s.saveProfile(a,null,{...f.config,name:'音乐测试',model:'fixture-music',protocol,strictTools:true,streaming:false}),conv=s.createConversation(a,{});
  const send=async(text,mode='web')=>{const t=s.submit(a,conv.id,{text,profileId:profile.id,routingMode:'auto'},'music_agent_'+crypto.randomUUID(),mode);const done=await waitForTurn(s,a,t.id);assert.equal(done.state,'complete',done.error);return done;};
  const first=await send('帮我放首歌');assert.ok(first.toolActivity.some(t=>t.name==='music.play'&&t.status==='succeeded'));assert.equal(plays,1);assert.ok(music.state(actor).track.durationMs>=10000);assert.ok(s.detail(a,conv.id).messages.at(-1).text.includes(music.state(actor).track.title));assert.equal(s.detail(a,conv.id).drafts.length,0);
  const listing=await send('有哪些音乐');assert.ok(listing.toolActivity.some(t=>t.name==='music.list'));assert.equal(plays,1);
  await send('来首放松的音乐');assert.equal(music.state(actor).track.category,'relaxing');assert.ok(music.state(actor).track.durationMs>=10000);
  await send('换一首');assert.equal(plays,3);await send('不想听歌了');assert.equal(plays,3);
  const voice=await send('帮我放首歌','robot_voice');assert.equal(plays,3);assert.equal(music.state(actor).state,'queued');assert.ok(music.takeVoice(actor,voice.id));assert.equal(music.takeVoice(actor,voice.id),null);music.voiceProgress(actor,'completed',undefined,voice.id);
 }finally{await f.close();}
});

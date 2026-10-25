/** Offline real-asset, lifecycle and voice-playlist checks. Never invokes hardware/providers. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.NODE_ENV='test';
const {MusicCatalog,RobotMusicService}=await import('../apps/server/src/modules/devices/music.ts');
const {StreamingVoiceTurn}=await import('../apps/server/src/modules/devices/voice-stream.ts');
const {RobotError}=await import('../apps/server/src/integrations/robot/RobotClient.ts');
const catalog=new MusicCatalog();
const actor={userId:'u_music',sessionId:'s_music',version:1,expiresAt:new Date(Date.now()+3600000).toISOString()};
const input={deviceSessionId:'ds_music'};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function fixture(hook=async()=>{},authorize=async()=>{}){
 const calls=[];const robot={session:(userId,sessionId)=>({...actor,userId,sessionId}),authorize:async(...args)=>{calls.push(args);await authorize(...args);},command:()=>({state:'unknown',execution:{state:'unknown'}})};
 const service=new RobotMusicService(robot,{standalone:hook,stopVoice:async()=>service.voiceProgress(actor,'stopped')},catalog);
 return {service,calls,robot};
}
test('真实曲库39段：哈希、格式、大小和时长一致，普通随机歌曲优先长片段',async()=>{
 assert.equal(catalog.tracks.length,39);assert.equal(catalog.list({kind:'effect'}).length,10);
 const songs=catalog.list({kind:'music'}).filter(t=>t.durationMs>=10000);assert.equal(songs.length,9);
 assert.ok(songs.every(t=>t.durationMs>=20000&&t.durationMs<60000));
 for(const t of catalog.tracks){const audio=catalog.audio(t.id);assert.ok(audio.length<=4194304);assert.equal(audio.readUInt32LE(24),24000);assert.equal(audio.readUInt16LE(22),1);assert.equal(audio.readUInt16LE(34),16);assert.match(t.license,/^CC0(?:-1\.0)?$/);}
 const {service}=fixture();const ids=[];
 for(let i=0;i<18;i++){const turn='shuffle_'+i,result=await service.play(actor,input,turn);assert.ok(result.track.durationMs>=10000);ids.push(result.track.id);service.voiceProgress(actor,'completed',undefined,turn);}
 assert.equal(new Set(ids.slice(0,9)).size,9);assert.equal(new Set(ids.slice(9)).size,9);assert.ok(ids.every((id,i)=>i===0||id!==ids[i-1]));
});
test('曲库损坏或路径越界直接拒绝，不把任意URL传给机器人',()=>{
 const root=mkdtempSync(join(tmpdir(),'orulink-music-'));
 try{const source=JSON.parse(readFileSync(new URL('../apps/server/src/assets/robot-music/catalog.json',import.meta.url),'utf8'));const track={...source.tracks[0]};mkdirSync(join(root,'tracks'));writeFileSync(join(root,track.file),catalog.audio(track.id));
  writeFileSync(join(root,'catalog.json'),JSON.stringify({version:1,tracks:[{...track,sha256:'0'.repeat(64)}]}));assert.throws(()=>new MusicCatalog(root),/checksum/);
  writeFileSync(join(root,'catalog.json'),JSON.stringify({version:1,tracks:[{...track,file:'../outside.wav'}]}));assert.throws(()=>new MusicCatalog(root));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('语音选曲每轮一次；未播放可撤销；过期轮次回执不能修改新曲',async()=>{
 const {service,calls}=fixture();const first=await service.play(actor,input,'turn_a');
 assert.equal(first.state,'queued');assert.equal(calls.length,1);assert.equal((await service.play(actor,input,'turn_a')).id,first.id);
 assert.ok(service.takeVoice(actor,'turn_a'));assert.equal(service.takeVoice(actor,'turn_a'),null);
 service.voiceProgress(actor,'completed',undefined,'turn_a');const second=await service.play(actor,input,'turn_b');
 service.voiceProgress(actor,'completed',undefined,'turn_a');assert.equal(service.state(actor).state,'queued');assert.notEqual(second.id,first.id);
 const stopped=await service.stop(actor);assert.equal(stopped.state,'stopped');assert.equal(service.takeVoice(actor,'turn_b'),null);
});
test('受理不当作完成；停止等待实际释放，换曲也等前一段停止',async()=>{
 const releases=[];let starts=0;
 const {service}=fixture(async(_actor,_device,_track,control)=>{starts++;control.update('playing','cmd_'+starts);const release=deferred();releases.push(release);await release.promise;});
 const first=await service.play(actor,input);await tick();assert.ok(['preparing','playing'].includes(first.state));assert.equal(service.state(actor).state,'playing');
 const next=service.next(actor,input.deviceSessionId);await tick();assert.equal(service.state(actor).state,'stopping');assert.equal(starts,1);
 releases[0].resolve();await next;await tick();assert.equal(starts,2);const stop=service.stop(actor);await tick();assert.equal(service.state(actor).state,'stopping');releases[1].resolve();assert.equal((await stop).state,'stopped');
});
test('幂等重试只有一次选曲与播放，参数冲突和其他用户抢占被拒绝',async()=>{
 const release=deferred();let starts=0;const {service}=fixture(async()=>{starts++;await release.promise;});
 const a=service.execute(actor,'play',input,'request_123456789'),b=service.execute(actor,'play',input,'request_123456789');assert.equal(a,b);await a;await tick();assert.equal(starts,1);
 assert.throws(()=>service.execute(actor,'play',{...input,category:'happy'},'request_123456789'),e=>e.code==='IDEMPOTENCY_CONFLICT');
 await assert.rejects(service.play({...actor,userId:'other'},input),e=>e.code==='RESOURCE_BUSY');assert.equal(service.state({...actor,userId:'other'}).state,'idle');
 release.resolve();await tick();assert.equal(service.state(actor).state,'completed');
});
test('授权失败没有选曲执行；同时到达的两次请求仅有一次获准',async()=>{
 const denied=fixture(async()=>assert.fail('unauthorized playback'),async()=>{throw new RobotError('DEVICE_NOT_AUTHORIZED','no',403);});
 await assert.rejects(denied.service.play(actor,input),e=>e.code==='DEVICE_NOT_AUTHORIZED');assert.equal(denied.service.state(actor).state,'idle');
 const barrier=deferred();const {service}=fixture(async()=>{},async()=>barrier.promise);
 const a=service.play(actor,input,'a'),b=service.play(actor,input,'b');barrier.resolve();const results=await Promise.allSettled([a,b]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'RESOURCE_BUSY');
});
test('结果未知不重复播放；只有准确设备终态能解除未知状态',async()=>{
 const {service,robot}=fixture(async(_a,_d,_t,c)=>{c.update('queued','cmd_unknown');throw new RobotError('COMMAND_RESULT_UNKNOWN','lost');});await service.play(actor,input);await tick();assert.equal(service.state(actor).state,'unknown');
 await assert.rejects(service.play(actor,input),e=>e.code==='COMMAND_RESULT_UNKNOWN');assert.equal((await service.stop(actor)).state,'unknown');
 robot.command=()=>({state:'succeeded',execution:{state:'succeeded'}});assert.equal(service.state(actor).state,'completed');
});
test('语音停止确认失败显示未知，不能伪报已停止',async()=>{
 const {service}=fixture();await service.play(actor,input,'a');service.takeVoice(actor,'a');service.hooks.stopVoice=async()=>{throw new RobotError('COMMAND_RESULT_UNKNOWN','stop lost');};
 await assert.rejects(service.stop(actor),e=>e.code==='COMMAND_RESULT_UNKNOWN');assert.equal(service.state(actor).state,'unknown');service.voiceProgress(actor,'stopped',undefined,'a');assert.equal(service.state(actor).state,'stopped');
});
test('正式短句与本地音乐全准备好后一次公布，音乐只在自身回执后标记播放与完成',async()=>{
 const synthesis=deferred(),progress=[],imports=[];
 const stream=new StreamingVoiceTurn('utterance',3,'ds', {spokenReply:true,speechSpeed:1}, {fullAudio:async()=>synthesis.promise},'voice',new AbortController(),async()=>{},()=>{},()=>{},()=>{},async(bytes)=>{const assetId='asset_'+imports.length;imports.push(bytes);return {assetId};});
 const ready=stream.complete('好呀，给你放一首短音乐。',[catalog.audio(catalog.tracks[0].id)],state=>progress.push(state));
 await tick();assert.equal(stream.output,null);synthesis.resolve(Buffer.alloc(48000));
 for(let i=0;i<50&&!stream.output;i++)await tick();assert.equal(stream.output.assets.length,2);assert.equal(imports.length,2);assert.deepEqual(progress,[]);
 const ack=(sequence,state)=>stream.playback({generation:3,sequence,assetId:'asset_'+sequence,state});
 await ack(0,'started');await ack(0,'finished');assert.deepEqual(progress,[]);
 await assert.rejects(ack(1,'finished'),e=>e.code==='MEDIA_INVALID');
 await ack(1,'started');await ack(1,'started');assert.deepEqual(progress,['started']);await ack(1,'finished');await ack(1,'finished');await ready;
 assert.deepEqual(progress,['started','finished']);assert.equal(stream.output.done,true);await stream.cleanup();
});

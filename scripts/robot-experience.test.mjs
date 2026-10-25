import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareRobotHandoff,handoffCommandDone} from '../apps/web/src/features/devices/robotHandoff.ts';
import {readInteractionPreference,writeInteractionPreference} from '../apps/web/src/features/devices/interactionPreference.ts';
import {inMusicSection,pickMusicTrack} from '../apps/web/src/features/devices/musicSelection.ts';
import {operationFeedback} from '../apps/server/src/modules/assistant/operation-feedback.ts';
import {voicePhaseLabel} from '../apps/web/src/features/devices/voicePresentation.ts';

const device={deviceSessionId:'device_qa',stale:false,robot:{state:'connected',stale:false,connectionEpoch:'epoch_qa'},application:{state:'ready',stale:false,workerGeneration:'worker_qa'},grant:{grantId:'grant_qa',grantRevision:1}};
const command=(extra={})=>({id:'command_qa',version:1,type:'camera.run',state:'running',deviceSessionId:'device_qa',connectionEpoch:'epoch_qa',delivery:{state:'not_applicable'},...extra});
function fixture({session=null,commands=[],nextDevice=device,music='idle',releaseAfter=1,restart=false}={}){
 const calls=[],notices=[],receipts=[];let voiceReads=0,commandReads=0,stopping=false,stopped=false,musicState=music;
 const read=async(path,options={})=>{options.signal?.throwIfAborted();calls.push({path,...options});
  if(path==='/api/v1/devices/status')return nextDevice;
  if(path==='/api/v1/robot/voice'){
   voiceReads++;if(restart&&voiceReads>1)return {session:{id:'new_qa',ownedByClient:'client_qa',phase:'listening',cleanupConfirmed:false}};
   if(stopping){stopped=voiceReads>releaseAfter;return {session:{...session,phase:stopped?'off':'stopping',cleanupConfirmed:stopped}};}
   return {session};
  }
  if(path==='/api/v1/robot/voice/stop'){stopping=true;return {};}
  if(path==='/api/v1/robot/music')return {state:{state:musicState}};
  if(path==='/api/v1/robot/music/stop'){musicState='stopped';return {};}
  if(path==='/api/v1/device-commands')return {items:commands};
  if(path.endsWith('/cancel'))return command({state:'cancel_requested'});
  if(path.startsWith('/api/v1/device-commands/')){commandReads++;return commandReads>1?command({state:'cancelled',version:2}):commands[0];}
  throw new Error('Unexpected fixture request '+path);
 };
 const run=(signal=AbortSignal.timeout(4000))=>prepareRobotHandoff({read,initial:device,clientId:'client_qa',signal,notice:v=>notices.push(v),onCommand:v=>receipts.push(v),target:'摄像头'});
 return {run,calls,notices,receipts,get stopped(){return stopped;}};
}
test('switch waits for owned microphone cleanup, then command stop receipt, then rechecks device',async()=>{
 const f=fixture({session:{id:'voice_qa',ownedByClient:'client_qa',phase:'listening',cleanupConfirmed:false},commands:[command()],releaseAfter:2});await f.run();
 assert.equal(f.stopped,true);assert.equal(f.receipts.at(-1).state,'cancelled');assert.equal(f.calls.filter(v=>v.path==='/api/v1/devices/status').length,2);
 assert.ok(f.calls.findIndex(v=>v.path.endsWith('/voice/stop'))<f.calls.findIndex(v=>v.path.endsWith('/cancel')));assert.match(f.notices.at(-1),/已释放/);
});
test('does not stop another client listener',async()=>{const f=fixture({session:{id:'voice_other',ownedByClient:'other',phase:'listening',cleanupConfirmed:false}});await assert.rejects(f.run(),/另一页面/);assert.equal(f.calls.some(v=>v.method==='POST'),false);});
test('voice music is stopped with its receipt before its owning session closes',async()=>{const f=fixture({music:'playing',session:{id:'voice_qa',ownedByClient:'client_qa',phase:'speaking',cleanupConfirmed:false}});await f.run();assert.ok(f.calls.findIndex(v=>v.path==='/api/v1/robot/music/stop')<f.calls.findIndex(v=>v.path==='/api/v1/robot/voice/stop'));});
test('unknown command blocks a new feature without replay or cancellation',async()=>{const f=fixture({commands:[command({state:'unknown'})]});await assert.rejects(f.run(),/结果未知/);assert.equal(f.calls.some(v=>v.method==='POST'),false);});
test('a stop already requested by leaving preview is awaited without a second cancel',async()=>{const f=fixture({commands:[command({state:'cancel_requested'})]});await f.run();assert.equal(f.calls.some(v=>v.path.endsWith('/cancel')),false);assert.equal(f.receipts.at(-1).state,'cancelled');});
test('recording is preserved until explicitly saved',async()=>{const f=fixture({commands:[command({delivery:{state:'pending'}})]});await assert.rejects(f.run(),/保存录像/);assert.equal(f.calls.some(v=>v.path.endsWith('/cancel')),false);});
test('device epoch changes block all mutations',async()=>{const f=fixture({nextDevice:{...device,robot:{...device.robot,connectionEpoch:'new_epoch'}}});await assert.rejects(f.run(),/发生变化/);assert.equal(f.calls.some(v=>v.method==='POST'),false);});
test('late listener restart is detected before handing off',async()=>{const f=fixture({restart:true});await assert.rejects(f.run(),/重新开启/);});
test('timeout during voice cleanup does not start or stop other commands',async()=>{const f=fixture({session:{id:'voice_qa',ownedByClient:'client_qa',phase:'listening',cleanupConfirmed:false},releaseAfter:100});await assert.rejects(f.run(AbortSignal.timeout(40)));assert.equal(f.calls.some(v=>v.path==='/api/v1/device-commands'),false);});
test('only matching release proof settles an unknown command',()=>{const c=command({state:'unknown',resourceRelease:{state:'released',commandId:'command_qa',connectionEpoch:'wrong'}});assert.equal(handoffCommandDone(c),false);assert.equal(handoffCommandDone({...c,resourceRelease:{...c.resourceRelease,connectionEpoch:'epoch_qa'}}),true);});
test('unknown music state blocks handoff without replay',async()=>{const f=fixture({music:'unknown'});await assert.rejects(f.run(),/音乐播放结果/);assert.equal(f.calls.some(v=>v.method==='POST'),false);});
test('preference updates preserve existing instructions and replace their own block once',()=>{const first=writeInteractionPreference('原有助手说明',{alias:'小明',replyLength:'brief'});const second=writeInteractionPreference(first,{alias:'小\n王',replyLength:'detailed'});assert.ok(second.startsWith('原有助手说明'));assert.equal(second.match(/\[ORULINK_INTERACTION_PREFERENCES\]/g).length,1);assert.deepEqual(readInteractionPreference(second),{alias:'小 王',replyLength:'detailed'});assert.deepEqual(readInteractionPreference('未知格式'),{alias:'',replyLength:'natural'});});
test('game music and cues have their own section; random selection avoids repeats until exhausted',()=>{const tracks=[{id:'a',kind:'music',category:'happy'},{id:'b',kind:'music',category:'happy'},{id:'c',kind:'music',category:'game'},{id:'d',kind:'effect',category:'game'}];assert.deepEqual(tracks.filter(v=>inMusicSection(v,'game')).map(v=>v.id),['c','d']);assert.equal(inMusicSection(tracks[2],'music'),false);assert.equal(pickMusicTrack(tracks.slice(0,2),['a'],'a').id,'b');assert.equal(pickMusicTrack(tracks.slice(0,2),['a','b'],'b').id,'a');});
test('device result feedback never turns preparing into completed and ignores arbitrary tool results',()=>{const result=operationFeedback('music.play',{state:'preparing',track:{title:'小曲'},privateToken:'secret'});assert.equal(result.label,'准备播放');assert.equal(JSON.stringify(result).includes('secret'),false);assert.equal(operationFeedback('tasks.update',{state:'completed'}),undefined);assert.equal(operationFeedback('music.play',{state:'invented'}),undefined);});
test('voice labels report a closed or unconfirmed microphone honestly',()=>{assert.equal(voicePhaseLabel({phase:'listening',stateFresh:true,cleanupConfirmed:false,microphoneOpen:false}),'正在准备麦克风');assert.equal(voicePhaseLabel({phase:'listening',stateFresh:false,cleanupConfirmed:false,microphoneOpen:true}),'正在确认机器人状态');assert.equal(voicePhaseLabel({phase:'thinking',stateFresh:true,microphoneOpen:false,activity:'正在查询专注计时'}),'正在查询专注计时');});

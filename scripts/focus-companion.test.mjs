/** Offline scheduler integration: in-memory DB and simulated device/TTS receipts. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
const temp=mkdtempSync(join(tmpdir(),'orulink-focus-test-'));
Object.assign(process.env,{NODE_ENV:'test',DATABASE_FILE:':memory:',JWT_ACCESS_SECRET:'focus-fixture-access-secret-only',JWT_REFRESH_SECRET:'focus-fixture-refresh-secret-only',ASSISTANT_KEY_FILE:join(temp,'assistant.key')});
const [{openDatabase,createDatabaseAccess},{createAuthRepository},{issueTokens},{AssistantService},{CampusService},{RobotError},shared]=await Promise.all([
 import('../apps/server/src/db/index.ts'),import('../apps/server/src/modules/auth/auth.repository.ts'),import('../apps/server/src/lib/jwt.ts'),import('../apps/server/src/modules/assistant/service.ts'),import('../apps/server/src/modules/campus/service.ts'),import('../apps/server/src/integrations/robot/RobotClient.ts'),import('@orulink/shared'),
]);
function wav(){const value=Buffer.alloc(48044);value.write('RIFF');value.writeUInt32LE(value.length-8,4);value.write('WAVEfmt ',8);value.writeUInt32LE(16,16);value.writeUInt16LE(1,20);value.writeUInt16LE(1,22);value.writeUInt32LE(24000,24);value.writeUInt32LE(48000,28);value.writeUInt16LE(2,32);value.writeUInt16LE(16,34);value.write('data',36);value.writeUInt32LE(48000,40);return value;}
function fixture(){
 const db=openDatabase(':memory:'),database=createDatabaseAccess(db),auth=createAuthRepository(database),assistant=new AssistantService(database,{startSchedulers:false});
 const user=auth.insertUser({name:'专注测试',studentNo:'202688990',email:'focus@example.test',phone:'13999991200',passwordHash:'synthetic-test-only'}),tokens=issueTokens({id:user.id,studentNo:user.student_no,email:user.email});
 auth.insertRefreshToken({userId:user.id,sessionId:tokens.sessionId,jti:tokens.refreshJti,token:tokens.refreshToken,expiresAt:new Date(tokens.refreshExpiresAt),ipAddress:null,userAgent:null});
 const robot=assistant.registry.robot,actor=robot.actor(`Bearer ${tokens.accessToken}`),spoken=[],commands=new Map(),submitted=[];
 const binding={deviceSessionId:'ds_focus_test',robot:{connectionEpoch:'epoch_focus_test'},grant:{grantId:'grant_focus_test',grantRevision:1}};
 let nextCommandState='succeeded';
 robot.authorize=async()=>binding;robot.submit=async(_actor,input,key)=>{const cmd={id:'cmd_'+commands.size,state:nextCommandState,expiresAt:new Date(Date.now()+60000).toISOString(),execution:{state:nextCommandState,completedAt:new Date().toISOString()}};commands.set(cmd.id,cmd);submitted.push({input,key});return cmd;};
 robot.command=(_actor,id)=>commands.get(id);robot.repo.command=id=>commands.get(id);robot.repo.dto=value=>value;
 let busy=false,synthHook=null;
 const voice={assertAnnouncementAvailable(){if(busy)throw new RobotError('RESOURCE_BUSY','正在对话');},async withAnnouncement(_actor,work){this.assertAnnouncementAvailable();return work();},async synthesizeAnnouncement(_actor,text){spoken.push(text);if(synthHook)await synthHook();return {wav:wav(),assertSettingsCurrent(){}};}};
 let campus=new CampusService(assistant,robot,voice);
 const record=id=>JSON.parse(database.queryOne('SELECT dto FROM assistant_focus WHERE id=?',id).dto);
 const elapsed=(id,seconds)=>{const current=record(id);current.elapsedSeconds=seconds;current.resumedAt=new Date().toISOString();database.execute('UPDATE assistant_focus SET dto=? WHERE id=?',JSON.stringify(current),id);return current;};
 const control=(id,action)=>assistant.registry.extensions.focusWrite(actor.userId,action,{id,expectedVersion:record(id).version});
 const settle=async()=>{await campus.tick();for(let n=0;n<100&&campus.work.size;n++)await turn();assert.equal(campus.work.size,0);};
 const start=(overrides={})=>campus.companion.start(actor,{title:'整理实验报告',durationMinutes:25,remindBeforeMinutes:5,robotCompanion:true,robotSpeech:true,deviceSessionId:binding.deviceSessionId,...overrides},'focus-start:'+crypto.randomUUID());
 return {get campus(){return campus;},assistant,actor,spoken,submitted,start,record,elapsed,control,settle,busy(value){busy=value;},commandState(value){nextCommandState=value;},confirmCommands(){for(const command of commands.values()){command.state='succeeded';command.execution.state='succeeded';}},synthHook(value){synthHook=value;},async restart(){await campus.shutdown();campus=new CampusService(assistant,robot,voice);},async close(){await campus.shutdown();await assistant.shutdown();db.close();}};
}
test('阶段计划、合并与暂停时间计算',()=>{
 assert.deepEqual(shared.focusFeedbackPlan(25,5).map(v=>[v.stage,v.elapsedSeconds]),[['midpoint',750],['soon',1200]]);
 assert.deepEqual(shared.focusFeedbackPlan(2,1),[{stage:'midpoint',elapsedSeconds:60,merged:true}]);
 assert.deepEqual(shared.focusFeedbackPlan(25,20).map(v=>v.stage),['soon','midpoint']);
 assert.equal(shared.focusFeedbackPlan(25,0).length,1);
 const focus={title:'读书',durationMinutes:25,state:'paused',elapsedSeconds:300,resumedAt:new Date(Date.now()-900000).toISOString()};
 assert.equal(shared.focusElapsedSeconds(focus),300);assert.match(shared.focusFeedbackText('paused',focus),/20 分钟/);
});
test('普通提醒延后5分钟保留新轮次，计时阶段提醒拒绝独立延后',async()=>{
 const f=fixture();try{
  const reminder=await f.campus.createReminder(f.actor,{title:'喝水',triggerAt:new Date(Date.now()+60000).toISOString()},'ux-reminder-create');
  const before=Date.now(),next=await f.campus.changeReminder(f.actor,reminder.id,{expectedVersion:reminder.version,action:'snooze',minutes:5},'ux-reminder-snooze');
  assert.ok(Date.parse(next.triggerAt)>=before+300000);assert.equal(next.occurrence,reminder.occurrence+1);assert.equal(next.webDeliveredAt,null);
  assert.deepEqual(await f.campus.changeReminder(f.actor,reminder.id,{expectedVersion:reminder.version,action:'snooze',minutes:5},'ux-reminder-snooze'),next);
  await f.start();await f.settle();const stage=f.campus.reminders(f.actor.userId).find(v=>v.source==='focus');assert.ok(stage);
  await assert.rejects(f.campus.changeReminder(f.actor,stage.id,{expectedVersion:stage.version,action:'snooze',minutes:5},'ux-focus-snooze-validation'),/计时阶段提醒/);
 }finally{await f.close();}
});
test('真实调度：开始、半程、临近结束、完成各一次，公开记录不泄露授权',async()=>{
 const f=fixture();try{
  const focus=await f.start();await f.settle();assert.match(f.spoken[0],/开始啦.*25 分钟/);
  f.elapsed(focus.id,750);await f.settle();assert.match(f.spoken.at(-1),/到一半啦.*12 分/);
  await f.settle();assert.equal(f.spoken.length,2);
  f.elapsed(focus.id,1200);await f.settle();assert.match(f.spoken.at(-1),/还剩 5 分钟/);
  f.elapsed(focus.id,1500);await f.settle();assert.match(f.spoken.at(-1),/25 分钟.*完成啦/);assert.equal(f.record(focus.id).state,'finished');
  await f.settle();assert.equal(f.spoken.length,4);
  const notices=f.campus.reminders(f.actor.userId);assert.ok(notices.every(v=>v.robotState==='delivered'));assert.ok(notices.every(v=>!('focusFeedback' in v)&&!('authority' in v)&&!('grantRevision' in v)));
 }finally{await f.close();}
});
test('暂停不累计，继续报剩余时间，提前结束不声称正常完成',async()=>{
 const f=fixture();try{
  const focus=await f.start();await f.settle();f.elapsed(focus.id,300);f.control(focus.id,'pause');await f.settle();assert.match(f.spoken.at(-1),/暂停.*20 分钟/);
  await f.settle();assert.equal(f.spoken.length,2);f.control(focus.id,'resume');await f.settle();assert.match(f.spoken.at(-1),/继续计时.*20 分钟/);
  f.control(focus.id,'finish');f.campus.overview(f.actor);await f.settle();assert.match(f.spoken.at(-1),/提前结束.*累计 5 分钟/);assert.ok(!f.spoken.some(v=>/完成啦/.test(v)));
  assert.ok(!f.campus.reminders(f.actor.userId).some(v=>v.id.startsWith('focus_notice_')));
 }finally{await f.close();}
});
test('忙碌时不过时补播半程；近邻提醒合并；关闭阶段声音后计时继续',async()=>{
 const f=fixture();try{
  const focus=await f.start({durationMinutes:2,remindBeforeMinutes:1});await f.settle();f.busy(true);f.elapsed(focus.id,60);await f.settle();assert.equal(f.spoken.length,1);
  f.elapsed(focus.id,120);f.busy(false);await f.settle();assert.equal(f.spoken.length,2);assert.match(f.spoken.at(-1),/完成啦/);assert.ok(!f.campus.reminders(f.actor.userId).some(v=>v.id.startsWith('focus_soon_')));
  const second=await f.start();await f.settle();await f.campus.companion.configure(f.actor,second.id,{expectedVersion:1,robotCompanion:false},'focus-disable:'+crypto.randomUUID());f.elapsed(second.id,750);await f.settle();assert.equal(f.spoken.length,3);assert.equal(f.record(second.id).state,'running');
 }finally{await f.close();}
});
test('中途开启只说明剩余时间，不追补过去半程；重建服务不重播已送达事件',async()=>{
 const f=fixture();try{
  const focus=await f.start({robotCompanion:false,robotSpeech:false});f.elapsed(focus.id,770);
  await f.campus.companion.configure(f.actor,focus.id,{expectedVersion:1,robotCompanion:true,robotSpeech:true,deviceSessionId:'ds_focus_test'},'focus-enable:'+crypto.randomUUID());await f.settle();assert.match(f.spoken[0],/我来陪你.*还剩/);assert.equal(f.spoken.length,1);
  await f.restart();await f.settle();assert.equal(f.spoken.length,1);
  f.elapsed(focus.id,1200);await f.settle();assert.equal(f.spoken.length,2);
 }finally{await f.close();}
});
test('TTS期间暂停会阻止旧阶段下发，暂停提示随后正常播报',async()=>{
 const f=fixture();try{
  const focus=await f.start();await f.settle();f.elapsed(focus.id,750);
  let release;const blocked=new Promise(r=>release=r);f.synthHook(()=>blocked);await f.campus.tick();await turn();const before=f.submitted.filter(v=>v.input.type==='audio.play').length;
  f.control(focus.id,'pause');release();for(let n=0;n<100&&f.campus.work.size;n++)await turn();
  assert.equal(f.submitted.filter(v=>v.input.type==='audio.play').length,before);f.synthHook(null);await f.settle();assert.match(f.spoken.at(-1),/已暂停/);
 }finally{await f.close();}
});
test('未知播放回执跨暂停和重启保留，不重复下发，后续成功回执仍可核对',async()=>{
 const f=fixture();try{
  const focus=await f.start();await f.settle();f.commandState('unknown');f.elapsed(focus.id,750);await f.settle();
  const id=`focus_midpoint_${focus.id}`;assert.equal(f.campus.reminder(f.actor.userId,id).robotState,'unknown');
  f.busy(true);f.control(focus.id,'pause');await f.restart();await f.settle();assert.equal(f.campus.reminder(f.actor.userId,id).robotState,'unknown');assert.equal(f.submitted.filter(v=>v.input.type==='audio.play').length,2);
  f.commandState('succeeded');f.confirmCommands();f.busy(false);await f.settle();assert.equal(f.campus.reminder(f.actor.userId,id).robotState,'delivered');assert.equal(f.campus.reminder(f.actor.userId,id).state,'active');
  assert.equal(f.submitted.filter(v=>v.key.includes(id)).length,1);
 }finally{await f.close();}
});
test('完成声音等待超过5分钟后跳过，不在设备恢复时补播旧结束提示',async()=>{
 const f=fixture();try{
  const focus=await f.start();await f.settle();f.busy(true);f.elapsed(focus.id,1500);await f.settle();
  const id=`focus_notice_${focus.id}`,stored=f.campus.get('reminder',f.actor.userId,id);stored.triggerAt=new Date(Date.now()-6*60000).toISOString();stored.nextAttemptAt=0;
  f.campus.db.execute('UPDATE campus_records SET dto=? WHERE id=?',JSON.stringify(stored),id);f.busy(false);await f.settle();
  assert.equal(f.campus.reminder(f.actor.userId,id).robotState,'skipped');assert.equal(f.spoken.length,1);assert.ok(f.campus.reminder(f.actor.userId,id).webDeliveredAt);
 }finally{await f.close();}
});
test.after(()=>{if(dirname(resolve(temp))!==resolve(tmpdir())||!basename(temp).startsWith('orulink-focus-test-'))throw new Error('Unexpected test cleanup path');rmSync(temp,{recursive:true,force:true});});

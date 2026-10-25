import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WaitingCueCache, WAITING_CUE_MAX_BYTES, WAITING_PHASE_DELAY_MS } from './waiting-cues.js';
import { bundledWaitingResources } from './waiting-resources.js';
import { RobotVoiceService } from './voice.js';
import {commandInputSchema} from '@orulink/shared';

describe('角色等待反馈',()=>{
  it('试用阈值与SDK摄像头上限生效',()=>{
    assert.deepEqual(WAITING_PHASE_DELAY_MS,{transcribing:750,thinking:1500,synthesizing:2000});
    const command={deviceSessionId:'ds_test',type:'camera.run',payload:{durationSeconds:30,fps:24,record:false}};
    const parsed=commandInputSchema.parse(command);
    assert.equal(parsed.type,'camera.run');
    if(parsed.type==='camera.run')assert.equal(parsed.payload.fps,24);
    assert.equal(commandInputSchema.safeParse({...command,payload:{...command.payload,fps:25}}).success,false);
  });
  it('135条资源摘要、PCM格式、时长和15组角色语速均完整',()=>{
    const root=new URL('../../assets/waiting-voices-review/',import.meta.url);
    const catalog=JSON.parse(readFileSync(new URL('catalog.json',root),'utf8'));
    assert.equal(catalog.status,'active');assert.equal(catalog.clips.length,135);
    for(const clip of catalog.clips){
      const wav=readFileSync(new URL(clip.file,root));
      assert.equal(createHash('sha256').update(wav).digest('hex'),clip.sha256);
      assert.equal(wav.readUInt32LE(4)+8,wav.length);
      assert.equal(wav.readUInt16LE(20),1);assert.equal(wav.readUInt16LE(22),1);
      assert.equal(wav.readUInt32LE(24),24000);assert.equal(wav.readUInt16LE(34),16);
      assert.equal(wav.readUInt32LE(40)+44,wav.length);
      assert.ok(wav.length<=WAITING_CUE_MAX_BYTES);
      assert.ok(Math.abs((wav.length-44)/48-clip.durationMs)<.01);
    }
    for(const role of ['march7','kafka','paimon','klee','nailong'])for(const speed of [1,1.1,1.2]){
      const bank=bundledWaitingResources(role,speed)!;
      assert.ok(bank);assert.equal(bank.clips.length,9);
      for(const phase of Object.keys(WAITING_PHASE_DELAY_MS))assert.equal(bank.clips.filter(clip=>clip.phase===phase).length,3);
    }
    assert.equal(bundledWaitingResources('unknown',1),undefined);
    assert.equal(bundledWaitingResources('kafka',1.3),undefined);
  });
  it('按实际角色和阶段轮换，不混用阶段，不调用生成服务',()=>{
    const cache=new WaitingCueCache();const bank=bundledWaitingResources('klee',1)!;
    cache.seed('klee',bank.clips);
    assert.equal(cache.status('klee').readyClips,9);
    const seen=new Set();
    for(let i=0;i<3;i++){
      const cue=cache.get('klee','transcribing')!;seen.add(cue.text);
      assert.ok(bank.clips.some(clip=>clip.phase==='transcribing'&&clip.text===cue.text));
      cache.used('klee','transcribing',cue.text);
    }
    assert.equal(seen.size,3);
    assert.equal(cache.get('klee','transcribing',[...seen] as string[]),undefined);
    let calls=0;cache.prepare('klee',async()=>{calls++;throw new Error('must not generate');},()=>true);
    assert.equal(calls,0);
  });
  it('每轮只发一条等待提示，重试复用，阶段切换与长等待不重复',async()=>{
    const service=Object.create(RobotVoiceService.prototype) as any;
    const run={settings:{waitingSpeech:true,spokenReply:true},activeUtterance:'utterance_test',
      view:{phase:'thinking',phaseStartedAt:new Date().toISOString(),microphoneOpen:false,stateFresh:true,awaitingConfirmation:false},
      processing:true,output:null,stream:null,workerGeneration:'worker_test',feedbackAssets:new Map(),feedbackLastAt:0};
    service.internal=()=>run;service.valid=async()=>{};service.cueKey=()=> 'fixture';
    const cache=new WaitingCueCache();cache.seed('fixture',bundledWaitingResources('kafka',1)!.clips);
    service.cues=cache;service.cueAssets=new Map();let uploads=0;
    service.robot={client:{playback:async()=>({assetId:`asset_${++uploads}`})}};
    const input={generation:1,utteranceId:'utterance_test',phase:'thinking'};
    assert.equal((await service.feedback('session_test',input)).assetId,null);
    run.view.phaseStartedAt=new Date(Date.now()-3000).toISOString();
    assert.equal((await service.feedback('session_test',{...input,phase:'transcribing'})).assetId,null);
    assert.equal((await service.feedback('session_test',input)).assetId,'asset_1');
    assert.equal((await service.feedback('session_test',input)).assetId,'asset_1');assert.equal(uploads,1);
    run.view.microphoneOpen=true;assert.equal((await service.feedback('session_test',input)).assetId,null);
    run.view.microphoneOpen=false;run.output={} as any;assert.equal((await service.feedback('session_test',input)).assetId,null);
    run.output=null;(run as any).feedbackLastAt=Date.now()-11000;
    assert.equal((await service.feedback('session_test',input)).assetId,null);
    run.view.phase='synthesizing';run.view.phaseStartedAt=new Date(Date.now()-3000).toISOString();
    assert.equal((await service.feedback('session_test',{...input,phase:'synthesizing'})).assetId,null);assert.equal(uploads,1);
    run.activeUtterance='next_utterance';run.feedbackAssets=new Map();run.feedbackLastAt=0;
    assert.equal((await service.feedback('session_test',{...input,utteranceId:'next_utterance',phase:'synthesizing'})).assetId,'asset_2');assert.equal(uploads,2);
  });
});

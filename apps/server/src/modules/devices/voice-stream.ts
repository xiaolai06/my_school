import { createHash } from 'node:crypto';
import { voiceStreamEndSchema, voicePlaybackSchema, type VoiceSettings } from '@orulink/shared';
import { RobotError } from '../../integrations/robot/RobotClient.js';
import { VoiceGatewayClient, type GatewayAsrTurn } from '../../integrations/robot/VoiceGatewayClient.js';
import { normalizeTtsWav } from '../../integrations/robot/audio.js';

type Output = { utteranceId: string; generation: number; sequence: number; assetId: string|null; done: boolean; assets?: {sequence:number;assetId:string}[] };
type Audio = { sequence: number; assetId: string; state: 'ready'|'started'; extra?:boolean };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const abort = () => { clearTimeout(timer); reject(new Error('Streaming voice cancelled')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  signal.addEventListener('abort', abort, {once:true});
});
function wav(pcm: Buffer) {
  const head = Buffer.alloc(44); head.write('RIFF'); head.writeUInt32LE(pcm.length+36,4); head.write('WAVEfmt ',8);
  head.writeUInt32LE(16,16); head.writeUInt16LE(1,20); head.writeUInt16LE(1,22); head.writeUInt32LE(24000,24);
  head.writeUInt32LE(48000,28); head.writeUInt16LE(2,32); head.writeUInt16LE(16,34); head.write('data',36); head.writeUInt32LE(pcm.length,40);
  return Buffer.concat([head,pcm]);
}

/** Live ASR input, final-only Agent input, all audio prepared before physical playback. */
export class StreamingVoiceTurn {
  output: Output|null = null;
  readonly born: number;
  finished = false;
  private asr: GatewayAsrTurn|null = null;
  private openTask: Promise<void>|null = null;
  private asrSession = '';
  private remoteTurn = '';
  private finalAt = 0;
  private ending = false;
  private ended: Promise<{text:string;turnId:string}>|null = null;
  private nextChunk = 0;
  private byteCount = 0;
  private receiving = false;
  private previous: {sequence:number;digest:string}|null = null;
  private completed = 0;
  private audio: Audio[] = [];
  private manifest: {sequence:number;assetId:string}[] = [];
  private acknowledgements = new Map<number,string>();
  private playbackTail: Promise<void> = Promise.resolve();
  private sealed = false;
  private preparing = false;
  private failure: Error|null = null;
  private cleanupTask: Promise<void>|null = null;
  private extraPlayback: ((state:'started'|'finished')=>void)|undefined;
  constructor(readonly utteranceId:string, readonly generation:number, private readonly deviceId:string,
    private readonly settings:VoiceSettings, private readonly client:VoiceGatewayClient, private readonly voiceId:string,
    private readonly controller:AbortController, private readonly guard:()=>Promise<void>,
    private readonly partial:(text:string)=>void, private readonly phase:(value:'listening'|'thinking'|'synthesizing'|'speaking')=>void,
    private readonly timing:(key:string,value:number)=>void, private readonly importAudio:(bytes:Buffer,digest:string)=>Promise<{assetId:string}>, inputStartedAt=performance.now()) {
    this.born=inputStartedAt;
    controller.signal.addEventListener('abort',()=>{this.asr?.cancel();void this.cleanup();},{once:true});
  }
  private async check() { this.controller.signal.throwIfAborted(); if(this.failure)throw this.failure; await this.guard(); this.controller.signal.throwIfAborted(); }
  open() {
    if(!this.openTask){
      const signal=this.controller.signal;
      let aborted:()=>void;
      const cancelled=new Promise<never>((_,reject)=>{
        aborted=()=>reject(signal.reason??new RobotError('SESSION_REVOKED','识别启动已取消',401));
        if(signal.aborted)aborted();else signal.addEventListener('abort',aborted,{once:true});
      });
      // Local authority checks may still be waiting on their own HTTP timeout.
      // Surface cancellation immediately; their continuation stays fenced.
      this.openTask=Promise.race([this.openInput(),cancelled]).finally(()=>signal.removeEventListener('abort',aborted));
    }
    return this.openTask;
  }
  private async openInput() {
    // Bound the complete create-session + WS-ready sequence. The connector
    // and worker use longer outer deadlines, and buffer startup separately.
    const deadline=setTimeout(()=>this.controller.abort(new RobotError('VOICE_GATEWAY_UNAVAILABLE','实时识别启动超过 10 秒，本句不会提交助手',503)),Math.max(0,10_000-(performance.now()-this.born)));
    try {
      await this.check();
      const session = await this.client.createSession(this.deviceId,this.voiceId,this.controller.signal);
      if(this.controller.signal.aborted||this.cleanupTask){
        // An abort can run cleanup while createSession is still resolving.
        // Release this late result explicitly instead of adding it afterwards.
        void this.release(session.session_id);this.controller.signal.throwIfAborted();
        throw new RobotError('SESSION_REVOKED','识别启动已取消',401);
      }
      this.asrSession = session.session_id;
      await this.check();
      this.asr = this.client.openAsr(this.asrSession,this.controller.signal,text=>{
        if(!this.controller.signal.aborted&&!this.ending){this.partial(text);this.timing('firstPartialMs',performance.now()-this.born);}
      });
      let timer: NodeJS.Timeout|undefined;
      try { this.remoteTurn = await Promise.race([this.asr.ready,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new RobotError('VOICE_GATEWAY_UNAVAILABLE','实时识别准备超时',503)),6000);})]); }
      finally { clearTimeout(timer); }
      await this.check(); this.timing('asrStartupMs',performance.now()-this.born);this.phase('listening');
    } catch(error) { this.asr?.cancel();void this.cleanup();throw error; }
    finally {clearTimeout(deadline);}
  }
  async chunk(sequence:number,pcm:Buffer) {
    await this.check();
    if(!this.asr||this.ending||!Number.isSafeInteger(sequence)||sequence<0||sequence>1999||!pcm.length||pcm.length>1920||pcm.length%2)
      throw new RobotError('MEDIA_INVALID','实时音频须按序上传不超过 60ms 的 PCM16 块',422);
    const digest=hash(pcm);
    if(this.previous?.sequence===sequence) {
      if(this.previous.digest!==digest)throw new RobotError('IDEMPOTENCY_CONFLICT','重复音频编号内容不同');
      return {accepted:true,sequence,duplicate:true};
    }
    if(this.receiving||sequence!==this.nextChunk||this.byteCount+pcm.length>960000
        ||(this.byteCount+pcm.length)/32000>(performance.now()-this.born)/1000+3)
      throw new RobotError('MEDIA_INVALID','实时音频丢帧、并发、过快或超过 30 秒；本轮不得提交助手',422);
    this.receiving=true;
    try {await this.asr.send(pcm);await this.check();this.previous={sequence,digest};this.nextChunk++;this.byteCount+=pcm.length;return {accepted:true,sequence,duplicate:false};}
    finally {this.receiving=false;}
  }
  end(raw:unknown) {
    const input=voiceStreamEndSchema.parse(raw);
    if(input.generation!==this.generation||input.chunks!==this.nextChunk||input.silenceMs<this.settings.silenceMs||this.byteCount<8000||this.receiving)
      throw new RobotError('MEDIA_INVALID','录音或静音确认不完整；不会提交半句',422);
    if(this.ended)return this.ended;
    this.ending=true;
    this.timing('recordingMs',this.byteCount/32);this.timing('silenceMs',input.silenceMs);
    const started=performance.now();
    this.ended=(async()=>{await this.check();if(!this.asr)throw new Error('ASR absent');const result=await this.asr.finish();await this.check();
      this.finalAt=performance.now();this.timing('asrMs',performance.now()-started);this.timing('streamInputMs',performance.now()-this.born);this.phase('thinking');
      // Wait for remote WS cleanup before releasing its half-duplex session.
      void this.release(this.asrSession);this.asrSession='';return result;
    })();
    void this.ended.catch(()=>{});return this.ended;
  }
  assertHealthy(){this.controller.signal.throwIfAborted();if(this.failure)throw this.failure;}
  private publish() {
    if(this.failure||this.controller.signal.aborted||this.preparing)return;
    const head=this.audio[0];
    if(head)this.output={utteranceId:this.utteranceId,generation:this.generation,sequence:head.sequence,assetId:head.assetId,done:false,assets:this.manifest};
    else if(this.sealed){this.finished=true;this.output={utteranceId:this.utteranceId,generation:this.generation,sequence:this.completed,assetId:null,done:true};}
  }
  playback(raw:unknown) {
    const input=voicePlaybackSchema.parse(raw);
    const result=this.playbackTail.then(()=>this.acknowledge(input));
    this.playbackTail=result.then(()=>undefined,()=>undefined);return result;
  }
  private async acknowledge(input:ReturnType<typeof voicePlaybackSchema.parse>) {
    await this.check();
    if(input.generation!==this.generation)throw new RobotError('SESSION_REVOKED','旧播放回执',401);
    if(input.state==='finished'&&this.acknowledgements.get(input.sequence)===input.assetId)return {accepted:true,duplicate:true};
    const head=this.audio[0];
    if(!head||head.sequence!==input.sequence||head.assetId!==input.assetId)throw new RobotError('MEDIA_INVALID','播放回执不属于当前完整回答',422);
    if(input.state==='started'){
      if(head.state==='started')return {accepted:true,duplicate:true};
      head.state='started';this.phase('speaking');
      if(head.extra)this.extraPlayback?.('started');
      if(!this.completed){this.timing('firstPlaybackRequestMs',performance.now()-this.born);this.timing('firstFinalToPlaybackMs',performance.now()-this.finalAt);}
    }else{
      if(input.state==='finished'&&head.state!=='started')throw new RobotError('MEDIA_INVALID','声音尚未开始，不能确认完成',422);
      if(input.state!=='finished'){
        this.failure=new RobotError('MEDIA_INVALID','机器人播放未完成，本轮后续声音已取消',503);void this.cleanup();throw this.failure;
      }
      // Exact SDK terminal receipts determine completion. Remote generation sessions were released after download.
      this.audio.shift();this.completed++;this.acknowledgements.set(head.sequence,head.assetId);
      if(head.extra)this.extraPlayback?.('finished');
      this.timing('playedSegments',this.completed);this.publish();
    }
    return {accepted:true,duplicate:false};
  }
  async complete(finalText:string,extraAudio:Buffer[]=[],onExtraPlayback?:(state:'started'|'finished')=>void) {
    if(this.sealed)throw new RobotError('RESOURCE_BUSY','完整回答已提交');
    this.sealed=true;this.preparing=true;
    this.extraPlayback=onExtraPlayback;
    let deadline=performance.now()+840000;
    try {
      if(this.settings.spokenReply&&/[\p{L}\p{N}]/u.test(finalText)){
        this.phase('synthesizing');const started=performance.now();
        const pcm=await this.client.fullAudio(this.deviceId,this.voiceId,finalText,this.controller.signal,this.settings.speechSpeed,
          ()=>this.check(),(jobs,bytes,metrics)=>{this.timing('ttsSourceJobs',jobs);this.timing('preparedAudioBytes',bytes);this.timing('remoteTtsQueueMs',metrics.queueMs);this.timing('remoteTtsSynthesisMs',metrics.synthesisMs);});
        await this.check();this.timing('ttsGenerateMs',performance.now()-started);this.timing('audioDurationMs',pcm.length/48);
        // A long prepared answer gets its own playback budget; generation time must not consume it.
        deadline=performance.now()+Math.max(180000,pcm.length/48+120000);
        const transfer=performance.now();
        // Both the connector WAV and SDK PCM remain within their actual limits.
        const maxPcm=4*1024*1024-44;
        for(let offset=0;offset<pcm.length;offset+=maxPcm){
          const bytes=wav(pcm.subarray(offset,Math.min(pcm.length,offset+maxPcm)));
          const asset=await this.importAudio(bytes,hash(bytes));await this.check();
          const sequence=this.audio.length;this.audio.push({sequence,assetId:asset.assetId,state:'ready'});
        }
        this.timing('audioTransferMs',performance.now()-transfer);this.timing('ttsSegments',this.audio.length);
        this.timing('allAudioReadyMs',performance.now()-this.born);this.timing('firstPlayableMs',performance.now()-this.born);
        this.timing('firstFinalToPlayableMs',performance.now()-this.finalAt);
      }
      for(const source of extraAudio){
        await this.check();
        if(this.audio.length>=16)throw new RobotError('MEDIA_INVALID','声音片段数量超出本轮限制',422);
        const bytes=normalizeTtsWav(source),asset=await this.importAudio(bytes,hash(bytes));await this.check();
        this.audio.push({sequence:this.audio.length,assetId:asset.assetId,state:'ready',extra:true});
        deadline+=Math.ceil((bytes.length-44)/48);
      }
      this.manifest=this.audio.map(({sequence,assetId})=>({sequence,assetId}));
      this.preparing=false;this.publish();
      while(!this.finished){await this.check();if(performance.now()>deadline)throw new RobotError('MODEL_UNAVAILABLE','完整回答播放确认超时',503);await wait(50,this.controller.signal);}
      await this.check();
    }catch(error){this.failure=error instanceof Error?error:new Error('Full audio preparation failed');void this.cleanup();throw error;}
    finally{this.preparing=false;}
  }
  private async release(sessionId:string) {
    if(!sessionId)return;
    for(let attempt=0;attempt<4;attempt++){
      try{await this.client.releaseSession(sessionId);return;}catch{await new Promise(resolve=>setTimeout(resolve,100*(attempt+1)));}
    }
    // Remote sessions also expire; never re-use one whose release was unconfirmed.
  }
  cleanup():Promise<void> {
    if(this.cleanupTask)return this.cleanupTask;
    this.asr?.cancel();
    const input=this.asrSession;this.asrSession='';this.audio=[];this.manifest=[];this.output=null;
    this.cleanupTask=this.release(input);
    return this.cleanupTask;
  }
}

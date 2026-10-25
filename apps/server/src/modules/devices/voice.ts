import { createHash } from 'node:crypto';
import { voiceSettingsInput, voicePrepareInput, voiceStartInput, voiceControlInput, voiceSettingsSchema, voiceBridgeStatusSchema, voiceReportSchema, voiceStreamStartSchema, voiceStreamEndSchema, voiceFeedbackInput, type VoiceSettings, type VoiceStatus, type VoiceSessionView } from '@orulink/shared';
import { AssistantService } from '../assistant/service.js';
import { RobotService, type Actor } from './service.js';
import { RobotError } from '../../integrations/robot/RobotClient.js';
import { validateRecordingWav, recordingDurationMs, joinTtsWavs, splitPlaybackWav } from '../../integrations/robot/audio.js';
import { RobotSpeechService } from './speech.js';
import { RobotVoiceGatewayService } from './voice-gateway.js';
import { StreamingVoiceTurn } from './voice-stream.js';
import { id, now } from './repository.js';
import { logger } from '../../lib/logger.js';
import { spokenText, spokenChunks } from './spoken-answer.js';
import { WaitingCueCache, WAITING_PHASE_DELAY_MS, type WaitingPhase } from './waiting-cues.js';
import { bundledWaitingResources } from './waiting-resources.js';
import { RobotMusicService, type MusicTrack, type MusicPlaybackControl } from './music.js';
import type { ToolContext } from '../assistant/tools.js';

const defaults: VoiceSettings = { version: 0, mode:'conversation',transport:'http',wakeWord: '小光小光', profileId: 'default', silenceMs: 700, idleToWakeSeconds: null, followupSeconds: 12, spokenReply: true, speechSpeed: 1, expressionStyle: 'varied', interaction: 'expressions', motionAmplitude:'normal',waitingSpeech:true,automaticInterruption:false };
const AUTHORITY_WINDOW_MS = 15 * 60_000;
const PAGE_LEASE_MS = 30_000;
const MAX_UTTERANCE_RECEIPTS = 4096;
const CONNECTION_PENDING_ACTIVITY = '正在确认语音连接，暂时不要提问';
function migrateListeningTiming(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const value = raw as Record<string, unknown>;
  // Preserve an explicitly saved legacy timeout, including 0. New settings
  // without either field default to continuous listening; null never means 0.
  return !Object.hasOwn(value, 'idleToWakeSeconds') && Object.hasOwn(value, 'followupSeconds')
    ? { ...value, idleToWakeSeconds: value.followupSeconds } : value;
}
const voiceTypes=(settings:VoiceSettings)=>['microphone.record','presentation.set',...(settings.mode==='conversation'&&settings.spokenReply?['audio.play']:[]),...(settings.interaction==='natural'?['motion.play']:[])];
const voiceScopes=(settings:VoiceSettings)=>['robot.microphone','robot.presentation',...(settings.mode==='conversation'&&settings.spokenReply?['robot.audio']:[]),...(settings.interaction==='natural'?['robot.behavior']:[])];
interface Run {
  actor: Actor; view: VoiceSessionView; settings: VoiceSettings; profileVersion: number; speechVersion: number;
  deviceSessionId: string; epoch: string; workerGeneration: string; grantId: string; grantVersion: number;
  stopped: boolean; output: { utteranceId: string; generation: number; assetId: string|null; sequence?:number; done?:boolean; assets?:{sequence:number;assetId:string}[] }|null;
  utterances: Map<string,string>; controller: AbortController|null; processing: boolean;
  stream: StreamingVoiceTurn|null; gatewayVersion: number;
  resumeListening: boolean;
  conversationCreated?:boolean;
  activeUtterance?:string;feedbackStarted?:number;feedbackLastAt?:number;
  feedbackAssets?:Map<string,{assetId:string;text:string}>;feedbackPending?:boolean;
  musicTurnId?:string;
}
function digest(bytes: Buffer) { return createHash('sha256').update(bytes).digest('hex'); }

/** One volatile listener, delegating every accepted utterance to the existing account Agent. */
export class RobotVoiceService {
  readonly music:RobotMusicService;
  readonly speech: RobotSpeechService;
  readonly gateway: RobotVoiceGatewayService;
  private run: Run|null = null;
  private starting = false;
  private announcementRun:Run|null=null;
  private announcing=false;
  private closing = false;
  private cues: WaitingCueCache;
  private preparation: {actor:Actor;key:string;until:number}|null=null;
  private cueAssets=new Map<string,{assetId:string;expires:number;worker:string}>();
  private cuePrefetches=new Set<string>();
  private cuePrefetchTasks=new Set<Promise<void>>();
  private announcementPreparations=0;
  private processingTasks = new Set<Promise<void>>();
  private replays = new Map<string, { hash: string; expires: number; result: Promise<unknown> }>();
  private timer: NodeJS.Timeout;
  constructor(readonly robot: RobotService, readonly assistant: AssistantService) {
    assistant.setConversationGuard(conversationId=>!!this.run&&!this.run.stopped&&this.run.view.conversationId===conversationId);
    robot.db.getDb().exec('CREATE TABLE IF NOT EXISTS robot_waiting_cue_cache(cache_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, dto TEXT NOT NULL)');
    this.cues=new WaitingCueCache({
      load:key=>{const row=robot.db.queryOne<{expires_at:number;dto:string}>('SELECT expires_at,dto FROM robot_waiting_cue_cache WHERE cache_key=? AND expires_at>?',key,Date.now());return row?{expires:row.expires_at,clips:JSON.parse(row.dto)}:undefined;},
      save:(key,value)=>{robot.db.execute('DELETE FROM robot_waiting_cue_cache WHERE expires_at<=?',Date.now());robot.db.execute('INSERT INTO robot_waiting_cue_cache VALUES (?,?,?) ON CONFLICT(cache_key) DO UPDATE SET expires_at=excluded.expires_at,dto=excluded.dto',key,value.expires,JSON.stringify(value.clips));robot.db.execute('DELETE FROM robot_waiting_cue_cache WHERE cache_key NOT IN (SELECT cache_key FROM robot_waiting_cue_cache ORDER BY expires_at DESC,cache_key LIMIT 16)');},
    });
    robot.db.getDb().exec('CREATE TABLE IF NOT EXISTS robot_voice_settings(owner_id TEXT PRIMARY KEY, dto TEXT NOT NULL)');
    robot.db.getDb().exec('CREATE TABLE IF NOT EXISTS robot_voice_diagnostics(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, occurred_at TEXT NOT NULL, dto TEXT NOT NULL); CREATE INDEX IF NOT EXISTS robot_voice_diagnostics_owner ON robot_voice_diagnostics(owner_id, occurred_at)');
    const assertEditable = () => {
      this.cues.pauseAll();this.preparation=null;
      if (this.announcing || this.starting || (this.run && (!this.run.stopped || !this.run.view.cleanupConfirmed))) throw new RobotError('RESOURCE_BUSY', '请先等待播报结束或关闭监听并等待设备释放，再修改声音服务配置');
    };
    this.speech = new RobotSpeechService(robot, assertEditable);
    this.gateway = new RobotVoiceGatewayService(robot, assertEditable);
    this.music=new RobotMusicService(robot,{
      standalone:(actor,deviceId,track,control)=>this.playMusic(actor,deviceId,track,control),
      stopVoice:actor=>this.stopVoiceMusic(actor),
    });
    const actorFor=(ctx:ToolContext)=>{ctx.assertActive();return robot.session(ctx.actor.userId,ctx.actor.sessionId);};
    const musicRequest=async(ctx:ToolContext,args:import('../assistant/music-tools.js').MusicPlayArgs,next=false)=>{
      const actor=actorFor(ctx);
      if(!ctx.turnId)throw new RobotError('VALIDATION_FAILED','请通过当前对话明确请求播放音乐',422);
      const turn=this.assistant.turn(ctx.actor,ctx.turnId),question=this.assistant.detail(ctx.actor,ctx.conversationId).messages.find(m=>m.turnId===ctx.turnId&&m.role==='user')?.text??'';
      if(!/(?:放|播|听|来|换|下一|庆祝|出场|音效)/.test(question)||/(?:别|不要|不想|不需要|不用|禁止).{0,4}(?:放|播|听)/.test(question))throw new RobotError('VALIDATION_FAILED','本轮没有明确请求播放音乐或音效',422);
      const run=turn.interactionMode==='robot_voice'?this.run:null;
      if(turn.interactionMode==='robot_voice'&&(!run||run.stopped||run.view.conversationId!==ctx.conversationId||run.view.turnId!==ctx.turnId))throw new RobotError('SESSION_REVOKED','选歌请求已不属于当前语音回合',401);
      if(run&&!run.settings.spokenReply)throw new RobotError('VALIDATION_FAILED','请先开启机器人声音回答并授权声音播放，再使用语音点歌',422);
      if(run)await this.valid(run);else this.assertAnnouncementAvailable(actor);
      const status=await robot.status(actor),deviceId=run?.deviceSessionId??status.deviceSessionId;
      if(!deviceId)throw new RobotError('DEVICE_NOT_CONNECTED','请先连接机器人',409);
      const result=next?await this.music.next(actor,deviceId,run?ctx.turnId:undefined):await this.music.play(actor,{deviceSessionId:deviceId,...args},run?ctx.turnId:undefined);
      try{ctx.assertActive();}catch(error){if(this.music.state(actor).id===result.id)await this.music.stop(actor);throw error;}
      return result;
    };
    this.assistant.registry.music={
      catalog:(ctx,args)=>({tracks:this.music.catalog.list(args),categories:this.music.view(actorFor(ctx)).categories}),
      status:ctx=>this.music.state(actorFor(ctx)),play:(ctx,args)=>musicRequest(ctx,args),next:ctx=>musicRequest(ctx,{},true),
      stop:ctx=>this.music.stop(actorFor(ctx)),
    };
    this.timer = setInterval(() => { void this.audit().catch(() => {}); }, 3000); this.timer.unref();
  }
  settings(actor: Actor): VoiceSettings {
    this.robot.session(actor.userId, actor.sessionId);
    const row = this.robot.db.queryOne<{dto:string}>('SELECT dto FROM robot_voice_settings WHERE owner_id=?', actor.userId);
    // Normalize old saved opt-ins without changing any provider credentials.
    return row ? voiceSettingsSchema.parse(migrateListeningTiming({...JSON.parse(row.dto),automaticInterruption:false})) : {...defaults};
  }
  diagnostics(actor: Actor) {
    this.robot.session(actor.userId, actor.sessionId);
    const rows=this.robot.db.getDb().prepare('SELECT dto FROM robot_voice_diagnostics WHERE owner_id=? ORDER BY occurred_at DESC, rowid DESC LIMIT 10').all(actor.userId) as {dto:string}[];
    return {items:rows.map(row=>JSON.parse(row.dto))};
  }
  private recordFailure(run: Run, message: string) {
    // Record technical state only: no transcript, reply, audio, API key or URL.
    const safe=message.replace(/Bearer\s+\S+/gi,'Bearer [hidden]').replace(/https?:\/\/\S+/g,'[服务地址]').replace(/[\r\n]/g,' ').slice(0,300);
    const entry={id:id('voice_error'),occurredAt:now(),phase:run.view.phase,message:safe,
      automaticInterruption:run.settings.automaticInterruption,transport:run.settings.transport,timings:{...run.view.timings}};
    try {
      this.robot.db.withTransaction(()=>{
        this.robot.db.execute('INSERT INTO robot_voice_diagnostics VALUES (?,?,?,?)',entry.id,run.actor.userId,entry.occurredAt,JSON.stringify(entry));
        this.robot.db.execute('DELETE FROM robot_voice_diagnostics WHERE owner_id=? AND id NOT IN (SELECT id FROM robot_voice_diagnostics WHERE owner_id=? ORDER BY occurred_at DESC, rowid DESC LIMIT 10)',run.actor.userId,run.actor.userId);
      });
    } catch { logger.error('Voice diagnostic persistence failed',{phase:entry.phase}); }
    logger.error('Robot voice failed',entry);
  }
  /** Replays include requests whose HTTP response was lost after the mutation. */
  execute(actor: Actor, action: 'settings'|'prepare'|'start'|'heartbeat'|'interrupt'|'stop', raw: unknown, key: string): Promise<unknown> {
    this.robot.session(actor.userId, actor.sessionId);
    if (this.closing && action !== 'stop') throw new RobotError('SESSION_REVOKED', '语音服务正在关闭', 503);
    const input = (action === 'settings' ? voiceSettingsInput : action === 'prepare' ? voicePrepareInput : action === 'start' ? voiceStartInput : voiceControlInput).parse(action === 'settings' ? migrateListeningTiming(raw) : raw);
    const name = `${actor.userId}:${actor.sessionId}:${action}:${key}`, hash = digest(Buffer.from(JSON.stringify(input)));
    const previous = this.replays.get(name);
    if (previous && previous.expires > Date.now()) {
      if (previous.hash !== hash) throw new RobotError('IDEMPOTENCY_CONFLICT', '同一请求编号的语音操作内容不一致');
      return previous.result;
    }
    for (const [name, value] of this.replays) if (value.expires <= Date.now()) this.replays.delete(name);
    if (this.replays.size >= 2048) throw new RobotError('RATE_LIMITED', '语音操作过于频繁，请稍后再试', 429);
    // The settings operation writes through save(); settings() only reads persisted values.
    const result = (async ():Promise<unknown> => structuredClone(await (action === 'settings' ? this.save(actor, input) : this[action](actor, input))))();
    this.replays.set(name, { hash, expires: Date.now() + 20 * 60_000, result });
    return result;
  }
  save(actor: Actor, raw: unknown) {
    const input = voiceSettingsInput.parse(migrateListeningTiming(raw)), current = this.settings(actor);
    if (this.announcing || this.starting || (this.run && this.run.actor.userId === actor.userId && (!this.run.stopped || !this.run.view.cleanupConfirmed))) throw new RobotError('RESOURCE_BUSY', '请先等待播报结束或关闭监听并等待设备释放，再修改语音设置');
    if (input.expectedVersion !== current.version) throw new RobotError('VERSION_CONFLICT', '语音设置已更新，请重新打开');
    if(input.mode==='conversation')this.assistant.gateway.profile(actor.userId, input.profileId);
    const {expectedVersion, ...fields} = input, settings = {...fields, version: current.version + 1};
    this.cues.pauseAll();this.preparation=null;
    this.robot.db.execute('INSERT INTO robot_voice_settings VALUES (?,?) ON CONFLICT(owner_id) DO UPDATE SET dto=excluded.dto', actor.userId, JSON.stringify(settings));
    return settings;
  }
  async status(actor: Actor): Promise<VoiceStatus> {
    const settings = this.settings(actor);
    const [device, remote] = await Promise.all([
      this.robot.status(actor),
      this.robot.client.request('/internal/voice/status').then(value => voiceBridgeStatusSchema.parse(value)).catch(() => null),
    ]);
    const wake = remote?.readiness ?? {ready:false,message:'本机连接服务未就绪'};
    const run = this.run;
    if (run && run.actor.userId === actor.userId && !run.stopped && (device.stale || device.robot.connectionEpoch !== run.epoch || device.grant.grantRevision !== run.grantVersion)) {
      const reason=device.robot.connectionEpoch!==run.epoch?'机器人连接已变化或已退出 Python SDK 模式，请确认连接、重新授权并开启监听'
        :device.grant.grantRevision!==run.grantVersion?'设备授权已变化，请在设备管理中重新授权后开启监听'
        :device.runtime.stale?'本机 SDK 状态暂时无法确认，已停止监听；连接恢复后重新开启，同一设备身份无需重新绑定'
        :'机器人或校园应用状态已过期，请检查本机连接服务与应用窗口';
      await this.end(run,reason);
    }
    if (run) {
      const matching = !!remote && remote.sessionId === run.view.id && remote.generation === run.view.generation
        && remote.reportedGeneration === run.view.generation && remote.workerGeneration === run.workerGeneration && remote.connectionEpoch === run.epoch;
      run.view.stateFresh = !!(matching && remote.stateFresh);
      if(matching&&!remote.stateFresh&&!run.stopped)run.view.activity=CONNECTION_PENDING_ACTIVITY;
      if (matching && remote.stateFresh) {
        if(run.view.activity===CONNECTION_PENDING_ACTIVITY)run.view.activity='';
        run.view.microphoneOpen = remote.microphoneOpen;
        run.view.cleanupConfirmed = remote.resourceState === 'idle' && !remote.microphoneOpen;
        if (!run.stopped && this.announcementRun!==run && ['off','error'].includes(remote.phase)) {
          await this.end(run, remote.error ?? (remote.phase === 'error' ? '本机语音处理已停止，请检查模型或设备' : undefined));
        } else if (run.stopped && run.view.cleanupConfirmed) {
          run.view.phase = run.view.error ? 'error' : 'off';
          if(run.musicTurnId){this.music.voiceProgress(run.actor,'stopped');run.musicTurnId=undefined;}
        } else if (remote.resourceState === 'uncertain') {
          run.view.phase = 'error'; run.view.error = remote.error ?? '设备资源释放未确认，请检查受管应用';
        }
      }
    }
    let agent = {ready:false,message:'请先在 AI 助手中配置模型'};
    try { const p = this.assistant.gateway.profile(actor.userId, settings.profileId); agent = {ready:p.configured,message:p.configured?`沿用 ${p.name} · ${p.model}`:'所选助手模型尚未配置或未同意数据处理'}; } catch { /* Missing profiles remain unavailable. */ }
    const wakeOnly=settings.mode==='wake_only';
    if(wakeOnly)agent={ready:true,message:'仅唤醒体验，不调用 AI 助手'};
    let speech = !wakeOnly && settings.transport==='http' ? await this.speech.readiness(actor) : null;
    if(!wakeOnly&&settings.transport==='gateway') {
      const configured=this.gateway.settings(actor);
      const ready=configured.hasApiKey&&configured.transferConsent;
      speech={asr:{ready,message:ready?'模型电脑流式识别：开启时检查隧道与服务':'请保存模型电脑地址、密钥并同意语音处理'},tts:{ready,message:ready?'模型电脑声音回答：完整声音准备好后播放':'请保存模型电脑声音配置'}};
    }
    const missingScopes=voiceScopes(settings).filter(s=>!device.grant.scopes.includes(s));
    const missingTypes=voiceTypes(settings).filter(name=>!device.capabilities.some(c=>c.name===name&&['advertised','verified'].includes(c.state)));
    const labels:Record<string,string>={'robot.microphone':'麦克风','robot.presentation':'屏幕表情','robot.audio':'声音播放','robot.behavior':'机身动作',
      'microphone.record':'麦克风录音','presentation.set':'屏幕表情','audio.play':'声音播放','motion.play':'机身转动'};
    const deviceReady=!device.stale&&missingScopes.length===0&&missingTypes.length===0;
    const deviceMessage=deviceReady?'机器人已就绪，本次使用的能力已授权'
      :device.runtime.stale||device.runtime.state!=='ready'?'本机 SDK 服务未就绪，请先启动或检查 Runtime'
      :device.robot.stale||device.robot.state!=='connected'?'机器人未连接，请在设备管理中确认配对'
      :device.application.state==='not_running'?'机器人已连接，但校园应用未启动；请启动校园应用'
      :device.application.state==='starting'?'校园应用正在启动，等待语音通道就绪'
      :device.application.state==='failed'?'校园应用启动失败，请查看应用终端中的错误并重新启动'
      :device.application.stale||device.application.state!=='ready'||device.stale?'校园应用连接尚未确认，请检查应用运行窗口和本机连接服务'
      :missingScopes.length?'尚未授权：'+missingScopes.map(s=>labels[s]??s).join('、')+'。请在设备管理中授权给本账号；重新配对后需重新授权'
      :missingTypes.includes('motion.play')&&device.motion?.supported&& !device.motion.configured?'已选择表情与轻动作，但机器人中心角尚未确认。请在设备管理中设置中心角，或先将陪伴互动改为「表情互动」并保存'
      :missingTypes.length?'尚未就绪的设备能力：'+missingTypes.map(s=>labels[s]??s).join('、')+'。请在设备管理中检查能力状态'
      :'机器人状态尚未确认，请刷新连接';
    const bargeIn={ready:false,message:'当前采用轮次对话：回答时暂停收音，回答后继续倾听；可手动停止本轮'};
    if(run?.actor.userId===actor.userId)run.view.waitingFeedback=run.settings.waitingSpeech&&run.settings.spokenReply&&run.settings.mode==='conversation'?this.cues.status(this.cueKey(run)):{state:'disabled',readyClips:0,message:'当前未开启等待语音提示；表情反馈仍随对话阶段变化。'};
    return { settings, session: run?.actor.userId === actor.userId ? structuredClone(run.view) : null,
      readiness: { device: {ready:deviceReady,message:deviceMessage}, wake, asr:wakeOnly?{ready:true,message:'仅在本机检测唤醒词，不转写录音'}:speech!.asr, agent, tts: !wakeOnly&&settings.spokenReply?speech!.tts:{ready:true,message:wakeOnly?'以网页与机器人表情反馈唤醒':'本次只显示文字'} },
      halfDuplex:true,bargeIn,waitingFeedback:this.waitingStatus(actor,settings) };
  }
  async start(actor: Actor, raw: unknown) {
    const input = voiceStartInput.parse(raw);
    if (this.closing) throw new RobotError('SESSION_REVOKED','语音服务正在关闭',503);
    if (this.starting||this.announcing) throw new RobotError('RESOURCE_BUSY', '正在开启监听或播报校园提醒，请稍候');
    if (this.run && !this.run.stopped) { if (this.run.actor.userId===actor.userId && this.run.actor.sessionId===actor.sessionId && this.run.deviceSessionId===input.deviceSessionId && this.run.view.ownedByClient===input.clientId) { await this.valid(this.run); return this.run.view; } throw new RobotError('RESOURCE_BUSY','机器人已由另一个页面开启监听，请先关闭'); }
    this.starting = true;
    try {
      const status = await this.status(actor);
      const speechVersion = this.speech.settings(actor).version;
      if (this.run && !this.run.view.cleanupConfirmed) throw new RobotError('RESOURCE_BUSY','上一次设备资源释放未确认，请等待状态恢复或重启受管应用');
      const missing = Object.values(status.readiness).find(v=>!v.ready); if (missing) throw new RobotError('MODEL_UNAVAILABLE', missing.message, 503);
      const gatewayVersion=this.gateway.settings(actor).version;
      if(status.settings.mode==='conversation'&&status.settings.transport==='gateway') {
        const remote=await this.gateway.client(actor,gatewayVersion).inspect();
        const voiceId=this.gateway.settings(actor).voiceId;
        if(status.settings.spokenReply&&(!remote.capabilities.tts.upstream_connected||!remote.voices.voices.some(v=>v.voice_id===voiceId&&v.available)))throw new RobotError('MODEL_UNAVAILABLE','模型电脑的声音服务或音色尚未就绪',503);
        const speed=remote.capabilities.tts.speed;
        if(status.settings.spokenReply&&status.settings.speechSpeed!==1&&(!speed?.supported||status.settings.speechSpeed<speed.minimum||status.settings.speechSpeed>speed.maximum))throw new RobotError('MODEL_UNAVAILABLE','远端尚未支持所选语速，请检查语速接口或先选正常语速',503);
      }
      const device = await this.robot.authorize(actor,input.deviceSessionId,'microphone.record');
      if(status.settings.mode==='conversation'&&status.settings.spokenReply)await this.robot.authorize(actor,input.deviceSessionId,'audio.play'); await this.robot.authorize(actor,input.deviceSessionId,'presentation.set');
      if(status.settings.interaction==='natural')await this.robot.authorize(actor,input.deviceSessionId,'motion.play');
      if (this.closing) throw new RobotError('SESSION_REVOKED','语音服务正在关闭',503);
      if (this.settings(actor).version !== status.settings.version) throw new RobotError('VERSION_CONFLICT','语音设置发生变化，请重新开启');
      const profile = status.settings.mode==='conversation'?this.assistant.gateway.profile(actor.userId,status.settings.profileId):null;
      const expiresAt = new Date(Math.min(Date.now()+AUTHORITY_WINDOW_MS, Date.parse(actor.expiresAt))).toISOString();
      // Reserve identity now; persist only after the first valid recognized utterance.
      const conversation = {id:id(status.settings.mode==='conversation'?'conversation':'wake')};
      const run: Run = {actor,settings:status.settings,profileVersion:profile?.version??0,speechVersion,gatewayVersion,stream:null,resumeListening:false,deviceSessionId:input.deviceSessionId,epoch:device.robot.connectionEpoch!,workerGeneration:device.application.workerGeneration!,grantId:device.grant.grantId!,grantVersion:device.grant.grantRevision!,stopped:false,processing:false,controller:null,output:null,utterances:new Map(),
        view:{id:id('voice'),generation:1,phase:'starting',expiresAt,leaseUntil:new Date(Math.min(Date.now()+PAGE_LEASE_MS,Date.parse(expiresAt))).toISOString(),conversationId:conversation.id,turnId:null,transcript:'',answer:'',wakeSequence:0,microphoneOpen:false,stateFresh:false,cleanupConfirmed:false,awaitingConfirmation:false,error:null,timings:{},activity:'',ownedByClient:input.clientId}};
      this.run=run;
      try { await this.valid(run); await this.install(run); } catch (e) { await this.end(run,'监听开启未确认，请检查本机连接'); throw e; }
      this.warmFeedback(run);
      return run.view;
    } finally { this.starting=false; }
  }
  private owned(actor:Actor,raw:unknown) {
    const input=voiceControlInput.parse(raw),run=this.run;
    if(!run || run.view.id!==input.sessionId || run.actor.userId!==actor.userId || run.actor.sessionId!==actor.sessionId || run.view.ownedByClient!==input.clientId) throw new RobotError('NOT_FOUND','本次监听不属于当前页面',404);
    return run;
  }
  private async valid(run:Run) {
    if(this.run!==run || run.stopped)throw new RobotError('SESSION_REVOKED','监听已停止或已被替换',401);
    if(run.view.expiresAt<=now())throw new RobotError('SESSION_REVOKED','本次监听授权已到期，请重新开启监听',401);
    if(run.view.leaseUntil<=now())throw new RobotError('SESSION_REVOKED','网页续租已中断，请保持页面可见并重新开启监听',401);
    const actor=this.robot.session(run.actor.userId,run.actor.sessionId);
    if (run.settings.mode==='conversation' && this.speech.settings(actor).version!==run.speechVersion) throw new RobotError('SESSION_REVOKED','声音服务配置已经变化，请重新开启监听',401);
    if(run.settings.transport==='gateway'&&this.gateway.settings(actor).version!==run.gatewayVersion)throw new RobotError('SESSION_REVOKED','模型电脑配置已变化，请重新开启监听',401);
    if(actor.version!==run.actor.version || (run.settings.mode==='conversation'&&this.assistant.gateway.profile(actor.userId,run.settings.profileId).version!==run.profileVersion)) throw new RobotError('SESSION_REVOKED','账号或助手配置已经变化',401);
    const device=await this.robot.authorize(actor,run.deviceSessionId,'microphone.record');
    if(this.run!==run||run.stopped||run.view.expiresAt<=now()||run.view.leaseUntil<=now()||this.robot.session(run.actor.userId,run.actor.sessionId).version!==run.actor.version||(run.settings.mode==='conversation'&&this.assistant.gateway.profile(actor.userId,run.settings.profileId).version!==run.profileVersion))throw new RobotError('SESSION_REVOKED','监听资格已经变化',401);
    if(device.robot.connectionEpoch!==run.epoch || device.application.workerGeneration!==run.workerGeneration || device.grant.grantId!==run.grantId || device.grant.grantRevision!==run.grantVersion || !voiceScopes(run.settings).every(s=>device.grant.scopes.includes(s))) throw new RobotError('DEVICE_NOT_AUTHORIZED','设备或授权已经变化',403);
    if (!voiceTypes(run.settings).every(name=>device.capabilities.some(c=>c.name===name&&['advertised','verified'].includes(c.state)))) throw new RobotError('DEVICE_NOT_AUTHORIZED','设备能力已经变化',403);
  }
  private control(run:Run) {return {sessionId:run.view.id,generation:run.view.generation,workerGeneration:run.workerGeneration,connectionEpoch:run.epoch,leaseUntil:run.view.leaseUntil,expiresAt:run.view.expiresAt,settings:run.settings,enabled:!run.stopped&&this.announcementRun!==run,resumeListening:run.resumeListening};}
  private install(run:Run) { return this.robot.client.request('/internal/voice/control',this.control(run)); }
  async heartbeat(actor:Actor,raw:unknown) {
    const run=this.owned(actor,raw),generation=run.view.generation;
    await this.valid(run);this.internal(run.view.id,generation);
    const currentActor=this.robot.session(actor.userId,actor.sessionId);
    const renewedAt=Date.now();
    // Renewal is only available to the owning page after full account/device
    // validation. Keep both deadlines bounded; an expired run cannot revive.
    run.view.expiresAt=new Date(Math.min(renewedAt+AUTHORITY_WINDOW_MS,Date.parse(currentActor.expiresAt))).toISOString();
    run.view.leaseUntil=new Date(Math.min(renewedAt+PAGE_LEASE_MS,Date.parse(run.view.expiresAt))).toISOString();
    await this.install(run);return run.view;
  }
  async stop(actor:Actor,raw:unknown) { const run=this.owned(actor,raw);await this.end(run);return run.view; }
  async interrupt(actor:Actor,raw:unknown) {
    if(this.announcing)throw new RobotError('RESOURCE_BUSY','校园提醒正在播报，请等待播报完成；也可以关闭监听');
    const run=this.owned(actor,raw),generation=run.view.generation;await this.valid(run);this.internal(run.view.id,generation);if(run.view.awaitingConfirmation)throw new RobotError('RESOURCE_BUSY','请先核对或拒绝网页草稿，也可以关闭监听');
    this.cancelTurn(run);if(run.view.awaitingConfirmation)throw new RobotError('RESOURCE_BUSY','操作草稿已准备，请先在网页核对或拒绝');
    if(run.view.turnId&&!run.musicTurnId)this.music.voiceProgress(run.actor,'stopped',undefined,run.view.turnId);
    run.view.generation++;run.resumeListening=true;run.output=null;run.controller?.abort();run.stream=null;run.processing=false;
    run.view.phase='starting';run.view.stateFresh=false;run.view.cleanupConfirmed=false;run.view.error=null;run.view.turnId=null;run.view.transcript='';run.view.answer='';run.view.timings={};run.view.activity='';
    try {await this.install(run);} catch(error) {await this.end(run,'打断后的监听恢复未确认，请检查本机连接');throw error;} return run.view;
  }
  private cancelTurn(run:Run) {
    if (!run.view.turnId) return;
    try {
      const turn=this.assistant.turn(run.actor,run.view.turnId);
      // Consult the real turn: confirmation may have been offered just before
      // the voice poll observed it. Keep that draft available in the web page.
      if(turn.state==='awaiting_confirmation')run.view.awaitingConfirmation=true;
      else if(!['complete','failed','cancelled'].includes(turn.state))this.assistant.cancel(run.actor,run.view.turnId);
    }catch{}
  }
  private async end(run:Run,error?:string) {
    if(run.stopped)return;
    this.cues.pause(this.cueKey(run));
    if(!run.stopped&&run.view.turnId)this.music.voiceProgress(run.actor,run.musicTurnId?'unknown':'stopped',run.musicTurnId?'正在确认音乐和监听资源释放':undefined,run.view.turnId);
    if(run.stopped)return;if(error)this.recordFailure(run,error);run.stopped=true;run.view.generation++;run.view.phase='stopping';run.view.stateFresh=false;run.view.cleanupConfirmed=false;run.view.error=error??null;run.output=null;run.controller?.abort();
    // Keep already offered drafts for review in the original assistant page.
    this.cancelTurn(run);
    try {await this.install(run);}catch{/* Local lease expires even when connector is unreachable. */}
  }
  private auditing=false;
  private async audit() {
    if(this.auditing||this.closing)return;
    this.auditing=true;
    try{
      this.warmPreparation();
      const run=this.run;
      if(run&&!run.stopped){try{await this.valid(run);}catch(error){await this.end(run,error instanceof RobotError?error.message:'监听权限、设备连接或前台租约已失效');}}
      // A lost stop delivery is retried as the same disabled generation. It
      // cannot reopen hardware, and lets the worker acknowledge cleanup later.
      else if(run&&!run.view.cleanupConfirmed){try{await this.install(run);}catch{}}
    }finally{this.auditing=false;}
  }
  private internal(sessionId:string,generation:number) {
    const run=this.run;if(!run || run.view.id!==sessionId || run.view.generation!==generation || run.stopped)throw new RobotError('SESSION_REVOKED','旧语音回合已经失效',401);return run;
  }
  async report(sessionId:string,raw:unknown) {
    const body=voiceReportSchema.parse(raw),run=this.internal(sessionId,body.generation);await this.valid(run);this.internal(sessionId,body.generation);
    if(body.workerGeneration!==run.workerGeneration || body.connectionEpoch!==run.epoch || (body.resourceState==='idle'&&body.microphoneOpen))throw new RobotError('SESSION_REVOKED','语音设备身份或资源状态不一致',401);
    if(body.phase==='error' || body.phase==='off'){await this.end(run,body.error??undefined);return {stopped:true};}
    const woke=body.wakeSequence>run.view.wakeSequence;
    if(woke&&!run.processing){run.view.transcript='';run.view.answer='';run.view.timings={};run.view.activity='';run.view.error=null;run.output=null;}
    if(woke&&run.settings.mode==='wake_only'){run.view.answer=`我在，听到了「${run.settings.wakeWord}」。`;run.view.timings={wakeAt:Date.now()};}
    run.view.wakeSequence=Math.max(run.view.wakeSequence,body.wakeSequence);run.view.microphoneOpen=body.microphoneOpen;run.view.stateFresh=true;run.view.cleanupConfirmed=body.resourceState==='idle'&&!body.microphoneOpen;
    if(run.view.awaitingConfirmation&&run.view.turnId&&this.assistant.turn(run.actor,run.view.turnId).state!=='awaiting_confirmation')run.view.awaitingConfirmation=false;
    if(!run.processing)this.setPhase(run,body.phase);
    if(!run.processing&&body.error)run.view.error=body.error;
    else if(!run.processing&&body.microphoneOpen&&['armed','followup'].includes(body.phase))run.view.error=null;
    if(!run.processing&&!run.view.awaitingConfirmation&&body.microphoneOpen&&['armed','followup'].includes(body.phase))this.warmFeedback(run);
    if(run.musicTurnId&&!run.stream){
      if(body.phase==='speaking')this.music.voiceProgress(run.actor,'playing');
      else if(body.microphoneOpen&&['armed','followup'].includes(body.phase)){this.music.voiceProgress(run.actor,'completed');run.musicTurnId=undefined;}
    }
    return {generation:run.view.generation,phase:run.view.phase,output:run.stream?.output??run.output,error:run.view.error,awaitingConfirmation:run.view.awaitingConfirmation};
  }
  async utterance(sessionId:string,utteranceId:string,generation:number,bytes:Buffer,wakeSequence:number) {
    if(!/^[A-Za-z0-9_-]{1,96}$/.test(utteranceId))throw new RobotError('VALIDATION_FAILED','语音编号无效',422);
    const run=this.internal(sessionId,generation);await this.valid(run);this.internal(sessionId,generation);const hash=digest(bytes),previous=run.utterances.get(utteranceId);
    if(run.settings.mode==='wake_only')throw new RobotError('FORBIDDEN','仅唤醒模式不接收或转写录音',403);
    if(run.settings.transport!=='http')throw new RobotError('MEDIA_INVALID','模型电脑模式须使用实时 PCM 输入',422);
    if(previous){if(previous!==hash)throw new RobotError('IDEMPOTENCY_CONFLICT','同一句语音编号被用于不同录音');return {accepted:true,duplicate:true};}
    if(run.processing)throw new RobotError('RESOURCE_BUSY','请等待这一轮完成');
    if(run.utterances.size>=MAX_UTTERANCE_RECEIPTS)throw new RobotError('RESOURCE_BUSY','本次监听的回合记录已满，请关闭后重新开启');
    if(run.view.awaitingConfirmation&&run.view.turnId){const previous=this.assistant.turn(run.actor,run.view.turnId);if(previous.state==='awaiting_confirmation')throw new RobotError('RESOURCE_BUSY','上一轮操作草稿仍待确认，请先在网页核对或拒绝');}
    validateRecordingWav(bytes);run.utterances.set(utteranceId,hash);run.processing=true;run.output=null;run.view.phase='transcribing';run.view.turnId=null;run.view.error=null;run.view.awaitingConfirmation=false;run.view.transcript='';run.view.answer='';run.view.timings={recordingMs:recordingDurationMs(bytes)};run.view.wakeSequence=Math.max(run.view.wakeSequence,wakeSequence);
    this.beginFeedbackRound(run,utteranceId);
    const controller=new AbortController();run.controller=controller;
    const task=this.process(run,generation,utteranceId,bytes,controller);this.processingTasks.add(task);
    void task.finally(()=>this.processingTasks.delete(task)).catch(()=>{});
    return {accepted:true,duplicate:false};
  }
  async streamStart(sessionId:string,utteranceId:string,raw:unknown) {
    const inputStartedAt=performance.now();
    const input=voiceStreamStartSchema.parse(raw),run=this.internal(sessionId,input.generation);
    if(!/^[A-Za-z0-9_-]{1,96}$/.test(utteranceId))throw new RobotError('VALIDATION_FAILED','语音编号无效',422);
    await this.valid(run);this.internal(sessionId,input.generation);
    if(run.settings.mode!=='conversation'||run.settings.transport!=='gateway')throw new RobotError('FORBIDDEN','当前模式不接受流式录音',403);
    if(run.stream?.utteranceId===utteranceId&&!run.stream.finished&&run.utterances.get(utteranceId)==='stream'){await run.stream.open();return {accepted:true,duplicate:true};}
    if(run.processing||run.utterances.has(utteranceId)||run.view.awaitingConfirmation)throw new RobotError('RESOURCE_BUSY','请完成上一轮或在网页核对草稿');
    if(run.utterances.size>=MAX_UTTERANCE_RECEIPTS)throw new RobotError('RESOURCE_BUSY','本次监听的回合记录已满，请关闭后重新开启');
    run.processing=true;run.output=null;run.view.error=null;run.view.turnId=null;run.view.transcript='';run.view.answer='';run.view.timings={};run.view.activity='';
    this.beginFeedbackRound(run,utteranceId);
    run.view.wakeSequence=Math.max(run.view.wakeSequence,input.wakeSequence);
    const controller=new AbortController();run.controller=controller;
    const version=run.gatewayVersion;let lastAuthority=0;
    const guard=async()=>{
      controller.signal.throwIfAborted();this.internal(sessionId,input.generation);
      if(this.robot.session(run.actor.userId,run.actor.sessionId).version!==run.actor.version||this.gateway.settings(run.actor).version!==version)
        throw new RobotError('SESSION_REVOKED','语音资格已变化',401);
      // Local generation/account checks on every frame; refresh full device authorization at most every 250ms.
      if(Date.now()-lastAuthority>=250){await this.valid(run);lastAuthority=Date.now();}
      this.internal(sessionId,input.generation);controller.signal.throwIfAborted();
    };
    try{
    const config=this.gateway.settings(run.actor);
    const stream=new StreamingVoiceTurn(utteranceId,input.generation,run.deviceSessionId,run.settings,this.gateway.client(run.actor,version),config.voiceId,controller,guard,
      text=>{if(!controller.signal.aborted&&run.view.generation===input.generation&&run.stream?.utteranceId===utteranceId)run.view.transcript=text;},
      phase=>{if(!controller.signal.aborted&&run.view.generation===input.generation&&run.stream?.utteranceId===utteranceId)this.setPhase(run,phase);},
      (key,value)=>{if(!controller.signal.aborted&&run.view.generation===input.generation&&run.stream?.utteranceId===utteranceId){if(key.startsWith('first'))run.view.timings[key]??=value;else run.view.timings[key]=value;}},
      (bytes,digest)=>this.robot.client.playback(bytes,digest),inputStartedAt);
    run.stream=stream;run.utterances.set(utteranceId,'stream');
    await stream.open();return {accepted:true,duplicate:false};}
    catch(error){
      const cancelled=run.utterances.get(utteranceId)==='cancelled';
      const own=run.view.generation===input.generation&&run.controller===controller;
      const explicitCancellation=controller.signal.aborted&&!(controller.signal.reason instanceof RobotError);
      if(own&&!cancelled&&!run.stopped&&(!controller.signal.aborted||controller.signal.reason instanceof RobotError))
        this.recordFailure(run,error instanceof RobotError?error.message:'实时识别启动失败，本句不会提交助手');
      controller.abort();
      if(own){
        // Failed startup never reached Agent input. A lost failure response
        // can safely receive the same cancellation receipt on a later retry.
        if(!explicitCancellation)run.utterances.set(utteranceId,'cancelled');
        run.processing=false;run.controller=null;run.stream=null;
      }
      throw error;
    }
  }
  private streaming(sessionId:string,utteranceId:string,generation:number) {
    const run=this.internal(sessionId,generation);
    if(!run.stream||run.stream.utteranceId!==utteranceId||run.stream.generation!==generation)throw new RobotError('SESSION_REVOKED','流式语音回合已失效',401);
    return {run,stream:run.stream};
  }
  streamChunk(sessionId:string,utteranceId:string,generation:number,sequence:number,bytes:Buffer) {
    return this.streaming(sessionId,utteranceId,generation).stream.chunk(sequence,bytes);
  }
  streamEnd(sessionId:string,utteranceId:string,raw:unknown) {
    const input=voiceStreamEndSchema.parse(raw),{run,stream}=this.streaming(sessionId,utteranceId,input.generation);
    const fingerprint='ending:'+digest(Buffer.from(JSON.stringify(input))),previous=run.utterances.get(utteranceId);
    if(previous?.startsWith('ending:')){if(previous!==fingerprint)throw new RobotError('IDEMPOTENCY_CONFLICT','同一结束请求的静音或音频块数量不同');return {accepted:true,duplicate:true};}
    const final=stream.end(input);run.utterances.set(utteranceId,fingerprint);this.setPhase(run,'transcribing');run.feedbackStarted=Date.now();run.view.roundStartedAt=now();
    const controller=run.controller!;
    const task=(async()=>{try{const result=await final;await this.process(run,input.generation,utteranceId,null,controller,result.text);}
      catch(error){if(!controller.signal.aborted&&run.view.generation===input.generation){
        const message=error instanceof RobotError?error.message:'实时识别未能最终确认，本轮不会发送助手';
        this.recordFailure(run,message);await stream.cleanup();
        // Cleanup may overlap an explicit stop/interrupt. Never overwrite the
        // successor generation with an old error or completion notification.
        if(!controller.signal.aborted&&run.view.generation===input.generation&&run.stream===stream){
          run.stream=null;run.processing=false;run.controller=null;run.view.error=message;
          run.output={utteranceId,generation:input.generation,assetId:null,done:true};
        }
      }}})();
    this.processingTasks.add(task);void task.finally(()=>this.processingTasks.delete(task)).catch(()=>{});
    return {accepted:true,duplicate:false};
  }
  async streamCancel(sessionId:string,utteranceId:string,generation:number) {
    const run=this.internal(sessionId,generation);
    if(!/^[A-Za-z0-9_-]{1,96}$/.test(utteranceId))throw new RobotError('VALIDATION_FAILED','语音编号无效',422);
    const previous=run.utterances.get(utteranceId),stream=run.stream;
    if(previous?.startsWith('ending:'))throw new RobotError('RESOURCE_BUSY','输入已确认结束，请通过打断操作取消整轮');
    if(previous==='cancelled')return {accepted:true,duplicate:true};
    if(!stream||stream.utteranceId!==utteranceId){
      if(previous)throw new RobotError('SESSION_REVOKED','此输入已结束，不能作为未提交录音取消',409);
      if(run.utterances.size>=MAX_UTTERANCE_RECEIPTS)throw new RobotError('RESOURCE_BUSY','本次监听的回合记录已满，请关闭后重新开启');
      // Fence a delayed /start too: cancellation can arrive before the start
      // request. It must never create an orphan ASR turn after this ACK.
      run.utterances.set(utteranceId,'cancelled');return {accepted:true,duplicate:false};
    }
    run.controller?.abort();await stream.cleanup();
    this.internal(sessionId,generation);
    if(run.stream===stream){run.stream=null;run.controller=null;run.processing=false;run.output=null;run.view.transcript='';run.view.phase='armed';}
    run.utterances.set(utteranceId,'cancelled');
    return {accepted:true,duplicate:false};
  }
  async streamPlayback(sessionId:string,utteranceId:string,raw:unknown) {
    const generation=(raw as {generation?:number})?.generation;
    const {run,stream}=this.streaming(sessionId,utteranceId,generation!);
    const accepted=await stream.playback(raw);this.internal(sessionId,generation!);
    return {...accepted,reply:{generation:run.view.generation,phase:run.view.phase,output:stream.output,error:run.view.error,awaitingConfirmation:run.view.awaitingConfirmation}};
  }
  private async process(run:Run,generation:number,utteranceId:string,bytes:Buffer|null,controller:AbortController,finalText?:string) {
    let agentFailed=false,musicTurnId:string|undefined;
    const started=performance.now(),assertCurrent=()=>{if(controller.signal.aborted||run.stopped||run.view.generation!==generation)throw new Error('Voice generation changed');};
    try {
      const value=finalText??await this.speech.transcribe(run.actor,run.speechVersion,bytes!,controller.signal,async()=>{assertCurrent();await this.valid(run);assertCurrent();});assertCurrent();
      let text=value.replace(/<\|[^|>\r\n]{1,64}\|>/g,'').trim();const pattern=new RegExp('^\\s*'+run.settings.wakeWord.split('').join('[\\s，,。.!！?？]*')+'[\\s，,。.!！?？]*');text=text.replace(pattern,'').trim();
      run.view.transcript=text;run.view.answer='';if(bytes)run.view.timings={recordingMs:recordingDurationMs(bytes),asrMs:performance.now()-started};
      if(!text||/^[\s，,。.!！?？、]+$/.test(text)){
        // A wake phrase alone is an invitation to listen, not a new spoken
        // answer that closes the microphone just as the question begins.
        run.view.transcript='';run.view.answer='我在，接着说吧。';
        if(run.stream)await run.stream.complete('');
        else run.output={utteranceId,generation,assetId:null,done:true};
        run.view.phase='followup';
        return;
      }
      await this.valid(run);assertCurrent();this.setPhase(run,'thinking');
      if(!run.conversationCreated){
        const title=`语音 · ${new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date())} · ${text.slice(0,24)}`;
        this.assistant.createConversation(run.actor,{title},{id:run.view.conversationId,source:'robot_voice',voiceSessionId:run.view.id});run.conversationCreated=true;
      }
      const turn=this.assistant.submit(run.actor,run.view.conversationId,{text,profileId:run.settings.profileId,sensitiveModules:[]},`${run.view.id}:${utteranceId}`,'robot_voice');run.view.turnId=turn.id;
      musicTurnId=turn.id;
      const agentStarted=performance.now();let after=0,streamText='';
      while(true){assertCurrent();run.stream?.assertHealthy();
        const events=this.assistant.events(run.actor,turn.id,after);for(const event of events.items){after=event.seq;
          if(event.type==='tool.started'){try{const tool=this.assistant.registry.get(String(event.data.name));const modules:Record<string,string>={courses:'课程',projects:'项目',tasks:'待办',calendar:'日程',resources:'资料',ledger:'账本',journal:'日记',devices:'设备',summary:'校园安排'};run.view.activity=tool.mode==='draft'?'正在准备操作草稿':modules[tool.module]?`正在获取${modules[tool.module]}信息`:'正在整理回答';}catch{}}
          if(event.type==='tool.completed'||event.type==='tool.failed')run.view.activity='正在整理回答';
          if(event.type==='message.delta'){const delta=String(event.data.text??'');streamText+=delta;}
        }if(streamText){run.view.answer=streamText;run.view.timings.firstTextMs??=performance.now()-started;}
        const current=this.assistant.turn(run.actor,turn.id);if(['failed','cancelled'].includes(current.state)){agentFailed=true;throw new RobotError('MODEL_UNAVAILABLE',current.error??'助手回答已停止',503);}
        if(['complete','awaiting_confirmation'].includes(current.state)&&after>=current.lastSeq){run.view.awaitingConfirmation=current.state==='awaiting_confirmation';break;}
        if(performance.now()-agentStarted>125000)throw new RobotError('MODEL_UNAVAILABLE','助手回答超时，请在网页重新发送',503);
        await new Promise<void>(resolve=>setTimeout(resolve,100));
      }
      assertCurrent();await this.valid(run);assertCurrent();const detail=this.assistant.detail(run.actor,run.view.conversationId);run.view.answer=detail.messages.find(m=>m.turnId===turn.id&&m.role==='assistant')?.text??'';run.view.timings.agentMs=performance.now()-agentStarted;
      const selected=this.music.takeVoice(run.actor,turn.id);
      if(selected){
        if(run.view.awaitingConfirmation)throw new RobotError('RESOURCE_BUSY','本轮还有待确认操作，音乐没有播放');
        run.musicTurnId=turn.id;
        // Keep the Agent's selected real title, with a bounded natural preface.
        // Never speak its recommendation essay over an explicit music request.
        run.view.answer=`好呀，给你放${selected.track.kind==='effect'?'一段音效':'一首短音乐'}《${selected.track.title}》。`;
      }
      if(run.stream){
        if(run.view.awaitingConfirmation)await run.stream.complete('操作草稿已经准备好，请在网页核对后确认。');
        else await run.stream.complete(spokenText(run.view.answer),selected?[selected.wav]:[],state=>{
          if(run.view.generation===generation)this.music.voiceProgress(run.actor,state==='started'?'playing':'completed');
        });
        if(selected)run.musicTurnId=undefined;
        assertCurrent();return;
      }
      const audio=await this.replyAudio(run,generation,run.view.awaitingConfirmation?'操作草稿已经准备好，请在网页核对后确认。':spokenText(run.view.answer),controller);assertCurrent();
      if(selected){
        const imported=await this.robot.client.playback(selected.wav,digest(selected.wav));assertCurrent();await this.valid(run);assertCurrent();
        audio.assets??=[];audio.assets.push({sequence:audio.assets.length,assetId:imported.assetId});audio.assetId??=imported.assetId;
      }
      run.output={utteranceId,generation,...audio};run.view.timings.prePlaybackMs=performance.now()-started;
    }catch(error){
      if(musicTurnId&&!controller.signal.aborted&&run.view.generation===generation)this.music.voiceProgress(run.actor,run.view.phase==='speaking'?'unknown':'failed',run.view.phase==='speaking'?'音乐播放或释放回执未确认，请查看语音状态':'音乐准备未完成，请查看语音状态',musicTurnId);
      if(!controller.signal.aborted&&!run.stopped&&run.view.generation===generation){
        const stage=run.view.phase==='transcribing'?'语音识别失败':run.view.phase==='synthesizing'?'声音生成或传送失败':run.view.phase==='thinking'?'助手回答失败':'语音处理失败';
        const message=`${stage}：${error instanceof RobotError?error.message:'请查看服务配置后再试'}`.slice(0,300);
        this.cancelTurn(run);
        if(run.stream&&agentFailed){
          // Complete-answer playback has not started while the Agent is running.
          // Keep the listener alive; never automatically retry business tools.
          const stream=run.stream;run.stream=null;this.recordFailure(run,message);
          run.view.error=message;run.output={utteranceId,generation,assetId:null,done:true};
          void stream.cleanup();
        }else if(run.stream){
          // Transport/playback/authority failures require confirmed cleanup.
          const stream=run.stream;run.stream=null;await this.end(run,message);void stream.cleanup();
        }else{this.recordFailure(run,message);run.view.error=message;run.output={utteranceId,generation,assetId:null,done:true};}
      }
    }
    finally{if(run.view.generation===generation){run.processing=false;run.controller=null;}}
  }
  private async replyAudio(run:Run,generation:number,text:string,controller:AbortController):Promise<{assetId:string|null;assets?:{sequence:number;assetId:string}[]}> {
    if(!run.settings.spokenReply||!text)return {assetId:null};
    const guard=async()=>{controller.signal.throwIfAborted();this.internal(run.view.id,generation);await this.valid(run);this.internal(run.view.id,generation);controller.signal.throwIfAborted();};
    await guard();this.setPhase(run,'synthesizing');const started=performance.now();
    const pieces:Buffer[]=[];
    for(const chunk of spokenChunks(text)){
      pieces.push(await this.speech.synthesize(run.actor,run.speechVersion,chunk,controller.signal,guard,run.settings.speechSpeed));
      await guard();
    }
    const wav=joinTtsWavs(pieces);run.view.timings.ttsGenerateMs=performance.now()-started;
    const transferStarted=performance.now(),assets:{sequence:number;assetId:string}[]=[];
    for(const piece of splitPlaybackWav(wav)){const imported=await this.robot.client.playback(piece,digest(piece));await guard();assets.push({sequence:assets.length,assetId:imported.assetId});}
    run.view.timings.audioDurationMs=(wav.length-44)/48;run.view.timings.ttsSegments=assets.length;run.view.timings.allAudioReadyMs=performance.now()-started;run.view.timings.audioTransferMs=performance.now()-transferStarted;run.view.timings.ttsMs=performance.now()-started;return {assetId:assets[0]?.assetId??null,assets};
  }
  private async stopVoiceMusic(actor:Actor){
    const run=this.run;
    if(!run||run.stopped||run.actor.userId!==actor.userId||!run.musicTurnId)throw new RobotError('COMMAND_RESULT_UNKNOWN','音乐语音回合已变化，请查看设备资源状态');
    await this.interrupt(actor,{sessionId:run.view.id,clientId:run.view.ownedByClient});
    const generation=run.view.generation,deadline=Date.now()+10000;
    while(Date.now()<deadline){
      const status=voiceBridgeStatusSchema.parse(await this.robot.client.request('/internal/voice/status'));
      if(status.stateFresh&&status.sessionId===run.view.id&&status.reportedGeneration===generation&&status.generation===generation&&status.workerGeneration===run.workerGeneration&&status.connectionEpoch===run.epoch&&
        (status.resourceState==='idle'||status.microphoneOpen&&['armed','followup'].includes(status.phase))){
        this.music.voiceProgress(actor,'stopped');run.musicTurnId=undefined;return;
      }
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    this.music.voiceProgress(actor,'unknown','音乐停止尚未确认，不能继续换歌');
    throw new RobotError('COMMAND_RESULT_UNKNOWN','音乐停止尚未确认，请检查机器人连接');
  }
  private async playMusic(actor:Actor,deviceId:string,track:MusicTrack,control:MusicPlaybackControl){
    this.assertAnnouncementAvailable(actor);
    const local=this.music.catalog.audio(track.id);
    let intro:Buffer|null=null;
    const introController=new AbortController(),cancelIntro=()=>introController.abort(control.signal.reason);
    control.signal.addEventListener('abort',cancelIntro,{once:true});
    if(control.signal.aborted)cancelIntro();
    const introTimeout=setTimeout(()=>introController.abort(new Error('Music preface timed out')),8000);
    try{
      const rendered=await this.synthesizeAnnouncement(actor,`好呀，给你放${track.kind==='effect'?'一段音效':'一首短音乐'}《${track.title}》。`,introController.signal);
      rendered.assertSettingsCurrent();if(rendered.wav.length<=720044)intro=rendered.wav;
    }catch(error){
      // A local song remains usable when synthesis is unavailable. Cancellation,
      // changed authority and settings must still fence this request.
      if(control.signal.aborted)return;
      control.assertCurrent();
      if(error instanceof RobotError&&['SESSION_REVOKED','VERSION_CONFLICT','DEVICE_NOT_AUTHORIZED'].includes(error.code))throw error;
    }finally{clearTimeout(introTimeout);control.signal.removeEventListener('abort',cancelIntro);}
    if(control.signal.aborted)return;
    const bytes=intro?joinTtsWavs([intro,local]):local;
    const mediaId=id('music_audio'),createdAt=now(),metadata={id:mediaId,version:1,ownerUserId:actor.userId,commandId:null,kind:'wav',mimeType:'audio/wav',sizeBytes:bytes.length,sha256:digest(bytes),createdAt,updatedAt:createdAt,retainedUntil:new Date(Date.now()+3600000).toISOString(),contentUrl:`/api/v1/device-media/${mediaId}`,quality:null};
    let released=false;
    this.robot.db.execute('INSERT INTO robot_media VALUES (?,?,?,?,?)',mediaId,actor.userId,id('music_media'),JSON.stringify(metadata),bytes);
    try{
      await this.withAnnouncement(actor,async()=>{
        if(control.signal.aborted){released=true;return;}
        control.assertCurrent();
        const command=await this.robot.submit(actor,{deviceSessionId:deviceId,type:'audio.play',payload:{mediaId}},`music_${mediaId}`);
        control.update(command.state==='running'?'playing':'queued',command.id);
        const deadline=Date.now()+95000;let cancelled=false,cancelDeadline=Infinity;
        while(Date.now()<Math.min(deadline,cancelDeadline)){
          let live=this.robot.command(actor,command.id);
          if(control.signal.aborted&&!cancelled){
            cancelled=true;cancelDeadline=Date.now()+10000;
            await this.robot.cancel(actor,command.id,live.version);
            live=this.robot.command(actor,command.id);
          }
          if(live.state==='succeeded'&&live.execution.state==='succeeded'){released=true;return;}
          if(live.state==='cancelled'&&live.execution.state==='cancelled'){released=true;if(cancelled)return;throw new RobotError('RESOURCE_BUSY','音乐已被取消');}
          if(live.state==='unknown')throw new RobotError('COMMAND_RESULT_UNKNOWN',live.error?.message??'音乐播放结果未确认');
          if(['failed','expired'].includes(live.state))throw new RobotError('MEDIA_INVALID',live.error?.message??'音乐没有完成播放');
          if(!cancelled&&live.state==='running')control.update('playing',command.id);
          if(!cancelled)control.assertCurrent();
          await new Promise(resolve=>setTimeout(resolve,150));
        }
        throw new RobotError('COMMAND_RESULT_UNKNOWN','音乐播放或停止完成回执超时，不会自动重播');
      },'音乐');
    }finally{if(released)this.robot.db.execute('DELETE FROM robot_media WHERE id=? AND user_id=?',mediaId,actor.userId);}
  }
  assertAnnouncementAvailable(actor:Actor){
    const run=this.run;
    if(this.closing||this.announcing||this.starting||(run&&!run.stopped&&(run.actor.userId!==actor.userId||run.processing||run.view.awaitingConfirmation||!['armed','followup'].includes(run.view.phase))))throw new RobotError('RESOURCE_BUSY','等待当前语音回合结束后播报');
  }
  async synthesizeAnnouncement(actor:Actor,text:string,signal:AbortSignal,purpose:'announcement'|'waiting'='announcement'){
    if(purpose==='announcement'){this.cues.pauseAll();this.announcementPreparations++;}
    try{return await this.renderAnnouncement(actor,text,signal,purpose);}
    finally{if(purpose==='announcement')this.announcementPreparations--;}
  }
  private async renderAnnouncement(actor:Actor,text:string,signal:AbortSignal,purpose:'announcement'|'waiting'){
    const settings=this.settings(actor);
    // Announcements inherit the normal conversation configuration at delivery time.
    // Do not persist a separate voice, speed, provider or language on the reminder.
    const speechVersion=settings.transport==='gateway'?null:this.speech.settings(actor).version;
    const gatewaySettings=settings.transport==='gateway'?this.gateway.settings(actor):null;
    const assertSettingsCurrent=()=>{
      signal.throwIfAborted();
      if(this.robot.session(actor.userId,actor.sessionId).version!==actor.version)throw new RobotError('SESSION_REVOKED','登录会话已变化',401);
      if(this.settings(actor).version!==settings.version||
        (speechVersion!==null&&this.speech.settings(actor).version!==speechVersion)||
        (gatewaySettings&&this.gateway.settings(actor).version!==gatewaySettings.version))throw new RobotError('VERSION_CONFLICT','机器人声音设置已变化，请使用当前设置重试播报');
    };
    assertSettingsCurrent();
    if(speechVersion!==null){
      const pieces:Buffer[]=[];
      for(const chunk of spokenChunks(text)){pieces.push(await this.speech.synthesize(actor,speechVersion,chunk,signal,assertSettingsCurrent,settings.speechSpeed));assertSettingsCurrent();}
      return {wav:joinTtsWavs(pieces),assertSettingsCurrent};
    }
    const client=this.gateway.client(actor,gatewaySettings!.version);
    const pcm=await client.fullAudio(purpose==='waiting'?'waiting_cue':'campus_notice',gatewaySettings!.voiceId,text,signal,settings.speechSpeed,assertSettingsCurrent,undefined,purpose==='waiting'?'waiting':'reminder');
    assertSettingsCurrent();
    const wav=Buffer.alloc(44+pcm.length);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(pcm.length,40);pcm.copy(wav,44);return {wav,assertSettingsCurrent};
  }

  /** Pause only between turns. Resume the same conversation while its owning page lease is valid. */
  async withAnnouncement<T>(actor:Actor,action:()=>Promise<T>,purpose='提醒'):Promise<T>{
    this.assertAnnouncementAvailable(actor);this.cues.pauseAll();this.announcing=true;
    const run=this.run&&!this.run.stopped?this.run:null;
    if(run)this.cues.pause(this.cueKey(run));
    let released=!run,completed=false,paused=false;
    try{
      if(run){const current=voiceBridgeStatusSchema.parse(await this.robot.client.request('/internal/voice/status'));if(!current.stateFresh||current.sessionId!==run.view.id||current.generation!==run.view.generation||current.reportedGeneration!==run.view.generation||current.workerGeneration!==run.workerGeneration||current.connectionEpoch!==run.epoch||!['armed','followup'].includes(current.phase)||run.processing)throw new RobotError('RESOURCE_BUSY','等待当前说话或回答结束后播报');paused=true;}
      if(run){this.announcementRun=run;run.view.generation++;run.view.phase='starting';run.view.activity=`正在播放${purpose}`;run.view.stateFresh=false;run.output=null;run.controller?.abort();const stream=run.stream;run.stream=null;if(stream)await stream.cleanup();await this.install(run);
        const deadline=Date.now()+6500;
        while(Date.now()<deadline){const state=voiceBridgeStatusSchema.parse(await this.robot.client.request('/internal/voice/status'));
          if(state.sessionId===run.view.id&&state.generation===run.view.generation&&state.reportedGeneration===run.view.generation&&state.stateFresh&&state.resourceState==='idle'&&!state.microphoneOpen){released=true;break;}
          await new Promise<void>(resolve=>setTimeout(resolve,150));
        }
        if(!released)throw new RobotError('RESOURCE_BUSY',`监听资源尚未确认释放，本次${purpose}没有播放`);
      }
      const result=await action();completed=true;return result;
    }finally{
      this.announcementRun=null;this.announcing=false;
      if(run&&paused&&this.run===run&&!run.stopped){
        if(completed&&released){try{await this.valid(run);run.view.generation++;run.resumeListening=true;run.view.phase='starting';run.view.activity=`${purpose}播放结束，重新打开麦克风`;run.view.stateFresh=false;await this.install(run);}catch(cause){const reason=cause instanceof RobotError?cause.message:'无法确认设备连接或恢复监听';await this.end(run,`${purpose}结束后未能恢复监听：${reason}。请重新开启监听`);}}
        else await this.end(run,`${purpose}播放或资源释放结果未确认，监听已安全停止，请核对操作记录`);
      }
    }
  }
  private currentCueKey(actor:Actor,settings:VoiceSettings){
    const gateway=settings.transport==='gateway'?this.gateway.settings(actor):undefined;
    const tts=gateway?undefined:this.speech.settings(actor).tts;
    const bundled=gateway?bundledWaitingResources(gateway.voiceId,settings.speechSpeed):undefined;
    // A key or ASR-only configuration change does not change the saved voice.
    const identity=gateway?[gateway.origin,gateway.voiceId]:[tts!.provider,tts!.apiBaseUrl,tts!.model,tts!.voice];
    const key=digest(Buffer.from(JSON.stringify(['waiting_v4',actor.userId,settings.transport,identity,settings.speechSpeed,bundled?.signature??null])));
    if(bundled)this.cues.seed(key,bundled.clips);
    return key;
  }
  private cueKey(run:Run){return this.currentCueKey(run.actor,run.settings);}
  private waitingStatus(actor:Actor,settings:VoiceSettings){return settings.waitingSpeech&&settings.spokenReply&&settings.mode==='conversation'?this.cues.status(this.currentCueKey(actor,settings)):{state:'disabled' as const,readyClips:0,message:'等待语音提示已关闭；表情反馈仍随对话阶段变化。'};}
  async prepare(actor:Actor,raw:unknown){
    const input=voicePrepareInput.parse(raw),settings=this.settings(actor);
    if(input.expectedVersion!==settings.version)throw new RobotError('VERSION_CONFLICT','声音设置已更新，请刷新后准备提示音');
    if(!settings.waitingSpeech||!settings.spokenReply||settings.mode!=='conversation')return this.waitingStatus(actor,settings);
    if(this.run&&!this.run.stopped&&this.run.actor.userId!==actor.userId)throw new RobotError('RESOURCE_BUSY','机器人正在由另一个账号使用');
    if(settings.transport==='gateway')this.gateway.client(actor,this.gateway.settings(actor).version);
    else if(!(await this.speech.readiness(actor)).tts.ready)throw new RobotError('MODEL_UNAVAILABLE','请先保存可用的声音服务配置',503);
    const key=this.currentCueKey(actor,settings);if(this.preparation?.key!==key)this.cues.pauseAll();this.preparation={actor,key,until:Date.now()+45000};this.warmPreparation();
    return this.waitingStatus(actor,settings);
  }
  private warmPreparation(){
    const prepared=this.preparation;if(!prepared)return;
    const idle=()=>!this.closing&&!this.announcing&&!this.announcementPreparations&&!this.starting&&this.preparation===prepared&&prepared.until>Date.now()&&(!this.run||this.run.stopped||!this.run.processing&&!this.run.view.awaitingConfirmation&&this.run.actor.userId===prepared.actor.userId);
    try{
      const settings=this.settings(prepared.actor);if(this.currentCueKey(prepared.actor,settings)!==prepared.key||prepared.until<Date.now()){this.cues.pause(prepared.key);this.preparation=null;return;}
      this.cues.prepare(prepared.key,async(text,signal)=>{const result=await this.synthesizeAnnouncement(prepared.actor,text,signal,'waiting');result.assertSettingsCurrent();return result.wav;},idle);
      this.queueCuePrefetch(prepared.actor,prepared.key,idle);
    }catch{this.cues.pause(prepared.key);this.preparation=null;}
  }
  private warmFeedback(run:Run){
    if(!run.settings.waitingSpeech||!run.settings.spokenReply||run.settings.mode!=='conversation')return;
    const key=this.cueKey(run),idle=()=>!this.closing&&!this.announcing&&!this.announcementPreparations&&this.run===run&&!run.stopped&&!run.processing&&!run.view.awaitingConfirmation;
    this.cues.prepare(key,async(text,signal)=>{const result=await this.synthesizeAnnouncement(run.actor,text,signal,'waiting');result.assertSettingsCurrent();return result.wav;},idle);
    this.queueCuePrefetch(run.actor,key,idle,run.workerGeneration);
  }
  private queueCuePrefetch(actor:Actor,key:string,idle:()=>boolean,worker?:string){
    if(this.cuePrefetches.has(key)||!idle())return;
    const task=this.prefetchCues(actor,key,idle,worker);this.cuePrefetchTasks.add(task);
    void task.catch(()=>{}).finally(()=>this.cuePrefetchTasks.delete(task));
  }
  private async prefetchCues(actor:Actor,key:string,idle:()=>boolean,worker?:string){
    if(this.cuePrefetches.has(key)||!idle()||!this.cues.clips(key).length)return;
    this.cuePrefetches.add(key);
    try{
      const generation=worker??(await this.robot.status(actor)).application.workerGeneration;
      if(!generation)return;
      for(const cue of this.cues.clips(key)){
        if(!idle())return;
        const name=key+':'+digest(cue.wav),cached=this.cueAssets.get(name);
        if(cached&&cached.expires>Date.now()&&cached.worker===generation)continue;
        const result=await this.robot.client.playback(cue.wav,digest(cue.wav));
        this.cueAssets.set(name,{assetId:result.assetId,worker:generation,expires:Date.now()+50*60000});
        if(this.cueAssets.size>256)this.cueAssets.delete(this.cueAssets.keys().next().value!);
      }
    }finally{this.cuePrefetches.delete(key);}
  }
  private setPhase(run:Run,phase:VoiceSessionView['phase']){
    if(run.view.phase!==phase||!run.view.phaseStartedAt){
      if(run.view.phaseStartedAt)run.view.timings[run.view.phase+'StageMs']=Math.max(0,Date.now()-Date.parse(run.view.phaseStartedAt));
      run.view.phase=phase;run.view.phaseStartedAt=now();
    }
  }
  private beginFeedbackRound(run:Run,utteranceId:string){this.cues.pauseAll();run.activeUtterance=utteranceId;run.feedbackAssets=new Map();run.feedbackStarted=Date.now();run.feedbackLastAt=0;run.view.roundStartedAt=now();run.view.phaseStartedAt=now();}
  async feedback(sessionId:string,raw:unknown){
    const input=voiceFeedbackInput.parse(raw),run=this.internal(sessionId,input.generation);
    await this.valid(run);this.internal(sessionId,input.generation);
    const empty={generation:input.generation,utteranceId:input.utteranceId,assetId:null,text:null};
    if(!run.settings.waitingSpeech||!run.settings.spokenReply||run.activeUtterance!==input.utteranceId||run.view.microphoneOpen||!run.view.stateFresh||run.view.awaitingConfirmation||run.output||run.stream?.output||(!run.processing&&(!run.stream||run.stream.finished)))return empty;
    const phase=run.view.phase;if(!['transcribing','thinking','synthesizing'].includes(phase)||input.phase!==phase)return empty;
    const clips=run.feedbackAssets??new Map<string,{assetId:string;text:string}>();
    const previous=[...clips.entries()].filter(([key])=>key.startsWith(`${phase}:`)).at(-1)?.[1];
    // Reuse the single issued asset for short download retries. A later phase
    // or a long wait never issues a second cue in the same utterance.
    if(previous&&Date.now()-(run.feedbackLastAt??0)<10_000)return {...empty,...previous};
    const phaseAge=run.view.phaseStartedAt?Date.now()-Date.parse(run.view.phaseStartedAt):0;
    if(run.feedbackPending||clips.size>=1||phaseAge<WAITING_PHASE_DELAY_MS[phase as WaitingPhase]||run.feedbackLastAt&&Date.now()-run.feedbackLastAt<10_000)return empty;
    const cueKey=this.cueKey(run),cue=this.cues.get(cueKey,phase as WaitingPhase,[...clips.values()].map(asset=>asset.text));if(!cue)return empty;
    run.feedbackPending=true;
    try{
      const cached=this.cueAssets.get(cueKey+':'+digest(cue.wav));
      const result=cached&&cached.expires>Date.now()&&cached.worker===run.workerGeneration?cached:await this.robot.client.playback(cue.wav,digest(cue.wav));
      await this.valid(run);this.internal(sessionId,input.generation);
      if(run.activeUtterance!==input.utteranceId||run.view.microphoneOpen||run.view.phase!==phase||run.view.awaitingConfirmation||run.output||run.stream?.output)return empty;
      const asset={assetId:result.assetId,text:cue.text};clips.set(`${phase}:${clips.size}`,asset);run.feedbackAssets=clips;run.feedbackLastAt=Date.now();
      this.cues.used(cueKey,phase as WaitingPhase,cue.text);
      return {...empty,...asset};
    }finally{run.feedbackPending=false;}
  }
  async shutdown(){this.closing=true;clearInterval(this.timer);const feedbackStopped=this.cues.close();try{await this.music.shutdown();if(this.run)await this.end(this.run);}finally{this.speech.shutdown();await Promise.allSettled([...this.processingTasks,...this.cuePrefetchTasks,feedbackStopped]);}}
}

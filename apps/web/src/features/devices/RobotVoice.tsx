import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { VoiceSettings, VoiceStatus, VoiceSessionView } from '@orulink/shared';
import { voiceStatusSchema, voiceSessionSchema, voiceSettingsSchema, voiceSettingsInput, voiceDiagnosticsSchema } from '@orulink/shared';
import { Choice } from '@/components/Choice';
import { IconMic } from '@/components/Icons';
import { apiRequest, ApiRequestError } from '@/lib/http';
import { useAuth } from '@/features/auth/auth-context';
import styles from './RobotVoice.module.css';
import { RobotSpeechSettings } from './RobotSpeechSettings';
import { RobotGatewaySettings } from './RobotGatewaySettings';
import {InteractionPreferences} from './InteractionPreferences';
import {voicePhaseLabel,voicePhaseLabels} from './voicePresentation';


const labels=voicePhaseLabels,phaseLabel=voicePhaseLabel;
const idleTimeoutLabel=(seconds:number|null)=>seconds===null?'一直听，无需反复唤醒':seconds===0?'每次回答后都需要唤醒':`${seconds%60===0?seconds/60+' 分钟':seconds+' 秒'}没说话后需要唤醒`;
function listeningHint(session:VoiceSessionView,wakeWord:string,idleToWakeSeconds:number|null) {
 if(!session.stateFresh)return '设备状态待确认，暂时不要提问。';
 if(session.awaitingConfirmation)return '请先在网页确认或拒绝操作草稿，再继续对话。';
 if(['off','error','stopping'].includes(session.phase))return '监听已停止或正在关闭，请查看提示并重新开启。';
 if(['transcribing','thinking','synthesizing','speaking'].includes(session.phase))return '正在处理或播报这一轮，麦克风暂停；等显示「可以继续说」后再提问。';
 if(!session.microphoneOpen||session.phase==='starting')return '正在重新打开麦克风，显示就绪后再说话。';
 if(session.phase==='followup')return `可以直接说话，也可以叫「${wakeWord}」。${idleToWakeSeconds===null?'会一直等你说下一句话，不会因为安静而要求重新唤醒。':idleToWakeSeconds===0?'5 秒内开始说话；没有说话就进入等待唤醒。':`${idleToWakeSeconds} 秒没说话后需要再次说唤醒词。`}`;
 if(session.phase==='armed')return `正在等待「${wakeWord}」。叫名字后可以稍停，再说出问题。`;
 return '我在听，说完后自然停一下。';
}
function PhaseFeedback({session}:{session:VoiceSessionView}) {
 const [elapsed,setElapsed]=useState({stage:0,round:0});
 const seconds=elapsed.stage;
 const waiting=['transcribing','thinking','synthesizing'].includes(session.phase);
 useEffect(()=>{if(!waiting){setElapsed({stage:0,round:0});return;}const stage=Date.parse(session.phaseStartedAt??new Date().toISOString()),round=Date.parse(session.roundStartedAt??new Date(stage).toISOString());const update=()=>setElapsed({stage:Math.max(0,Math.floor((Date.now()-stage)/1000)),round:Math.max(0,Math.floor((Date.now()-round)/1000))});update();const timer=window.setInterval(update,1000);return()=>window.clearInterval(timer);},[session.id,session.generation,session.phase,session.phaseStartedAt,session.roundStartedAt,waiting]);
 const segments=session.timings.ttsSegments??0,played=session.timings.playedSegments??0;
 return <div className={styles.phaseFeedback} data-phase={session.phase}><strong role="status">{phaseLabel(session)}</strong><span>{!session.stateFresh?'连接状态待确认，暂时不要说话；恢复或停止会显示在这里。':waiting?(seconds>=10?`我还在，给我一点时间 · 当前阶段 ${seconds} 秒，本轮 ${elapsed.round} 秒`:`我在，等我理一理 · 本轮 ${elapsed.round} 秒。`):session.phase==='speaking'?`${segments>1?`正在播报第 ${Math.min(played+1,segments)} / ${segments} 段 · `:''}麦克风暂停，播报结束后继续倾听`:session.microphoneOpen&&session.phase==='followup'?'麦克风已开启，可以直接说下一句话':session.microphoneOpen&&session.phase==='armed'?'麦克风已开启，请说唤醒词':'正在确认麦克风状态'}</span></div>;
}
type ContextValue={status:VoiceStatus|null;busy:boolean;error:string;notice:string;clientId:string;act:(action:string,body?:unknown)=>Promise<boolean>;refresh:(signal?:AbortSignal)=>Promise<void>};
const VoiceContext=createContext<ContextValue|null>(null);
const message=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请稍后重试';
const keyHeader=()=>({'Idempotency-Key':`voice_${crypto.randomUUID()}`});
export function useRobotVoice(){const value=useContext(VoiceContext);if(!value)throw new Error('Voice provider is missing');return value;}

export function RobotVoiceProvider({children}:{children:ReactNode}) {
 const {user}=useAuth();
 const [clientId]=useState(()=>crypto.randomUUID());
 const [status,setStatus]=useState<VoiceStatus|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[expanded,setExpanded]=useState(false),[notice,setNotice]=useState('');
 const [connectionError,setConnectionError]=useState('');
 const current=useRef<VoiceStatus|null>(null),alive=useRef(false),lifetime=useRef(0);
 const statusSequence=useRef(0),actionSequence=useRef(0),actionAbort=useRef<AbortController|null>(null);
 const wake=useRef(''),renew=useRef(0);
 const pendingIntent=useRef<{signature:string;key:string}|null>(null);
 const receive=useCallback((value:VoiceStatus)=>{
  const previous=current.current;
  current.current=value;setStatus(value);
  const session=value.session,wakeId=session?session.id+':'+session.wakeSequence:'';
  const startedSpeaking=session?.phase==='listening'&&(previous?.session?.id!==session.id||previous.session.phase!=='listening');
  if(session?.ownedByClient===clientId&&!document.hidden&&(startedSpeaking||(session.wakeSequence>0&&wakeId!==wake.current))){
   setExpanded(true);wake.current=wakeId;
  }
 },[clientId]);
 const refresh=useCallback(async(signal?:AbortSignal)=>{
  const sequence=++statusSequence.current,life=lifetime.current;
  const value=voiceStatusSchema.parse(await apiRequest('/api/v1/robot/voice',{signal}));
  if(alive.current&&life===lifetime.current&&sequence===statusSequence.current)receive(value);
 },[receive]);
 // Pre-render optional cues after account/TTS settings are available. This never starts the microphone or plays audio.
 useEffect(()=>{
  const settings=status?.settings;
  if(!user?.id||!settings?.waitingSpeech||!settings.spokenReply||settings.mode!=='conversation'||!status?.readiness.tts.ready)return;
  const abort=new AbortController();let pending=false;
  const prepare=async()=>{
   if(document.hidden||pending||abort.signal.aborted)return;
   pending=true;
   try{await apiRequest('/api/v1/robot/voice/prepare',{method:'POST',body:{expectedVersion:settings.version,consent:true},signal:abort.signal,headers:keyHeader()});}
   catch{/* Preparation failure is optional; the polled waiting-feedback state explains TTS failures. */}
   finally{pending=false;}
  };
  void prepare();const timer=window.setInterval(()=>void prepare(),20000);
  document.addEventListener('visibilitychange',prepare);
  return()=>{abort.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',prepare);};
 },[user?.id,status?.settings.version,status?.settings.waitingSpeech,status?.settings.spokenReply,status?.settings.mode,status?.readiness.tts.ready]);
 const act=useCallback(async(action:string,body?:unknown)=>{
  if(actionAbort.current&&action!=='stop')return false;
  if(action==='stop')actionAbort.current?.abort();
  const abort=new AbortController(),sequence=++actionSequence.current,life=lifetime.current;
  actionAbort.current=abort;++statusSequence.current;setBusy(true);setError('');setNotice('正在处理…');
  const input=body??{sessionId:current.current?.session?.id,clientId};
  if(action==='stop'&&current.current?.session)receive({...current.current,session:{...current.current.session,phase:'stopping',stateFresh:false,cleanupConfirmed:false}});
  const signature=JSON.stringify([action,input]);
  const intent=pendingIntent.current?.signature===signature?pendingIntent.current:{signature,key:'voice_'+crypto.randomUUID()};
  pendingIntent.current=intent;
  const relevant=()=>alive.current&&sequence===actionSequence.current&&life===lifetime.current;
  try{
   const value=await apiRequest('/api/v1/robot/voice/'+action,{method:action==='settings'?'PUT':'POST',body:input,signal:abort.signal,headers:{'Idempotency-Key':intent.key}});
   if(!relevant())return false;
   pendingIntent.current=null;
   // Apply the operation result immediately; connector status may take longer.
   if(current.current){
    const next=action==='settings'?{...current.current,settings:voiceSettingsSchema.parse(value)}
      :{...current.current,session:voiceSessionSchema.parse(value)};
    receive(next);
   }
   setNotice(action==='settings'?'语音设置已保存':action==='start'?'正在等待本机开启监听':action==='stop'?'已请求关闭，等待设备确认释放':'已请求打断，正在整理这一轮');
   try{await refresh(abort.signal);}catch(e){if(relevant())setError(message(e));}
   return relevant();
  }catch(e){
   if(relevant()){
    if(!(e instanceof TypeError)&&!(e instanceof ApiRequestError&&(e.status===0||e.status>=500)))pendingIntent.current=null;
    setError(message(e));setNotice('');
   }
   return false;
  }finally{if(relevant()){actionAbort.current=null;setBusy(false);}}
 },[clientId,receive,refresh]);
 useEffect(()=>{
  alive.current=true;const life=++lifetime.current;
  current.current=null;setStatus(null);setExpanded(false);setError('');setConnectionError('');setBusy(false);setNotice('');wake.current='';renew.current=0;pendingIntent.current=null;
  let stopped=false,polling=false,repoll=false,timer:number|undefined;
  const abort=new AbortController();
  const poll=async()=>{
   if(stopped)return;
   if(polling){repoll=true;return;}
   polling=true;window.clearTimeout(timer);
   try{
    const session=current.current?.session;
    let heartbeatError='';
    if(!actionAbort.current&&!document.hidden&&session?.ownedByClient===clientId&&!['off','error','stopping'].includes(session.phase)&&Date.now()-renew.current>10000){
     // Throttle attempts too: a rejected lease must not cause a request storm.
     renew.current=Date.now();
     try{await apiRequest('/api/v1/robot/voice/heartbeat',{method:'POST',body:{sessionId:session.id,clientId},signal:abort.signal,headers:keyHeader()});}
     catch(e){heartbeatError=message(e);}
    }
    if(stopped||life!==lifetime.current)return;
    // Always refresh even if heartbeat fails so an expired listener disappears.
    if(!actionAbort.current){await refresh(abort.signal);if(!stopped)setConnectionError(heartbeatError);}
   }catch(e){
    if(!stopped){setConnectionError(message(e));const snapshot=current.current;if(snapshot?.session&&!actionAbort.current)receive({...snapshot,session:{...snapshot.session,stateFresh:false}});}
   }finally{
    polling=false;
    const live=current.current?.session;
    const delay=repoll?0:document.hidden?10000:live&&(!live.cleanupConfirmed||!['off','error'].includes(live.phase))?(['listening','transcribing','thinking','synthesizing','speaking'].includes(live.phase)?250:500):5000;
    repoll=false;if(!stopped)timer=window.setTimeout(()=>void poll(),delay);
   }
  };
  const visible=()=>{if(!document.hidden&&!stopped){window.clearTimeout(timer);void poll();}};
  document.addEventListener('visibilitychange',visible);
  if(user)void poll();
  return()=>{stopped=true;alive.current=false;++statusSequence.current;abort.abort();actionAbort.current?.abort();actionAbort.current=null;window.clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
 },[user?.id,clientId,receive,refresh]);
 const session=status?.session,active=!!session&&(!session.cleanupConfirmed||!['off','error'].includes(session.phase)),owned=session?.ownedByClient===clientId;
 const wakeOnly=status?.settings.mode==='wake_only';
 const statusLabel=session?phaseLabel(session):'监听已关闭';
 return <VoiceContext.Provider value={{status,busy,error:error||connectionError,notice,clientId,act,refresh}}>{children}
  {active&&session?<aside className={styles.dock} aria-label="机器人语音助手">
   <div className={styles.dockBar}><button className={styles.statusButton} onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded} aria-controls="robot-voice-panel"><span className={`${styles.dot} ${session.stateFresh&&session.microphoneOpen?styles.live:''}`} aria-hidden="true"/>{statusLabel}</button>{owned?<button disabled={session.phase==='stopping'} onClick={()=>void act('stop')}>关闭监听</button>:<span>由其他页面开启</span>}</div>
   {expanded?<section id="robot-voice-panel" className={styles.dialog} aria-label="语音对话" role="region">
    <header><div><strong>小光在这里</strong><p role="status">{session.error&&session.phase==='armed'&&session.stateFresh?'上一轮处理失败，正在等待再次唤醒':phaseLabel(session)}</p></div><button aria-label="收起语音对话" onClick={()=>setExpanded(false)}>收起</button></header>
    <div className={styles.conversation}><small>唤醒检测 · {session.wakeSequence} 次</small><p>{session.wakeSequence>0?`本次监听已检测到「${status.settings.wakeWord}」，次数为累计记录。`:wakeOnly||session.phase==='armed'?`等待你说「${status.settings.wakeWord}」。`:'开启后可以直接说话，唤醒词仍然保留。'}{!wakeOnly?` ${listeningHint(session,status.settings.wakeWord,status.settings.idleToWakeSeconds)}`:!session.stateFresh?' 当前状态待确认。':session.microphoneOpen?' 机器人麦克风正在采集。':''}</p><small>{wakeOnly?'唤醒状态':'你刚才说'}</small><p>{wakeOnly?session.wakeSequence>0?`已听到「${status.settings.wakeWord}」 · 第 ${session.wakeSequence} 次唤醒`:`等待你说「${status.settings.wakeWord}」`:session.transcript||(session.error?'本轮尚未获得识别文字，请查看下面的错误。':session.phase==='transcribing'?'已经收到录音，正在转换成文字…':session.phase==='listening'||session.phase==='followup'?'我在听，说完后稍停一下。':session.phase==='armed'?`说「${status.settings.wakeWord}」，再说出你想做的事。`:'等麦克风准备好后，直接说出你想做的事。')}</p><small>小光的回应</small><p>{session.answer||(session.error?'本轮尚未产生助手回答，处理失败的原因显示在下方。':session.phase==='thinking'?'正在整理回答…':wakeOnly&&session.wakeSequence>0?'我在，听到你啦。':'识别到问题后，助手的回答会显示在这里。')}</p></div>
    {session.error||error||connectionError?<p className={styles.error} role="alert">{session.error||error||connectionError}</p>:null}
    {session.awaitingConfirmation?<p className={styles.note}>操作草稿等待你核对，尚未保存。</p>:null}
    <footer>{owned&&!wakeOnly?<button disabled={busy||!session.stateFresh||session.phase==='stopping'||session.awaitingConfirmation} onClick={()=>void act('interrupt')}>打断这一轮</button>:null}<Link to={wakeOnly||!session.turnId?'/app/assistant':`/app/assistant?conversation=${encodeURIComponent(session.conversationId)}`} onClick={()=>setExpanded(false)}>{wakeOnly?'打开 AI 助手':session.awaitingConfirmation?'查看并确认草稿':'打开完整对话'} ↗</Link></footer>
    <small role="status">{wakeOnly?'仅唤醒体验：在本机识别称呼，以屏幕表情和网页浮窗回应，不转写或上传录音。':listeningHint(session,status.settings.wakeWord,status.settings.idleToWakeSeconds)}</small>
   </section>:null}
  </aside>:null}
 </VoiceContext.Provider>;
}

const sameSettings = (a: VoiceSettings, b: VoiceSettings) => {
 const { version: _a, ...left } = a, { version: _b, ...right } = b;
 return JSON.stringify(left) === JSON.stringify(right);
};

const conversationSettings = (settings: VoiceSettings): VoiceSettings => ({ ...settings, mode: 'conversation', profileId: 'default' });

function VoiceDiagnostics({ failure }: { failure: string|null }) {
 const {user}=useAuth();
 const [opened,setOpened]=useState(false),[reload,setReload]=useState(0),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [data,setData]=useState<ReturnType<typeof voiceDiagnosticsSchema.parse>|null>(null);
 useEffect(()=>{
  setData(null);setError('');if(!opened)return;
  const abort=new AbortController();setLoading(true);
  void apiRequest('/api/v1/robot/voice/diagnostics',{signal:abort.signal}).then(value=>{
   if(!abort.signal.aborted)setData(voiceDiagnosticsSchema.parse(value));
  }).catch(cause=>{if(!abort.signal.aborted)setError(message(cause));}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
  return()=>abort.abort();
 },[opened,reload,user?.id,failure]);
 return <details className={styles.advanced} onToggle={event=>setOpened(event.currentTarget.open)}><summary>最近语音故障记录</summary><div className={styles.diagnostics}>
  <p>保留本账号最近 10 次故障的阶段、原因和耗时。升级前未保存的错误无法补回。</p>
  <button type="button" disabled={loading} onClick={()=>setReload(value=>value+1)}>{loading?'正在读取…':'刷新故障记录'}</button>
  {error?<p className={styles.error} role="alert">{error}</p>:null}
  {data?.items.length===0?<p>暂无已保存的故障记录。</p>:null}
  <ul>{data?.items.map(item=><li key={item.id}><strong>{new Date(item.occurredAt).toLocaleString('zh-CN')} · {labels[item.phase]}</strong><p>{item.message}</p><small>{item.automaticInterruption?'历史全双工模式（已停用）':'播放时暂停收音'} · {item.transport==='gateway'?'模型电脑':'已配置的 ASR/TTS'}</small>{Object.keys(item.timings).length?<small>耗时（毫秒）：{JSON.stringify(item.timings)}</small>:null}</li>)}</ul>
 </div></details>;
}

export function RobotVoiceSettings({ deviceSessionId, deviceBusy = false, onOpenDevice, prepare }: { deviceSessionId: string|null; deviceBusy?: boolean; prepare?:(signal:AbortSignal)=>Promise<void>; onOpenDevice?: () => void }) {
 const ctx = useContext(VoiceContext); if (!ctx) throw new Error('Voice provider is missing');
 const { status, busy, error, notice, clientId, act } = ctx;
 const [draft, setDraft] = useState<VoiceSettings|null>(null), [consent, setConsent] = useState(false);
 const [fieldError, setFieldError] = useState(''), [saveHint, setSaveHint] = useState(''), [checking, setChecking] = useState(false);
 const [speechPending, setSpeechPending] = useState(true);
 const [gatewayPending, setGatewayPending] = useState(true);
 const gatewayVersion = useRef<number|null>(null);
 const speechVersion = useRef<number|null>(null), savedSettings = useRef<VoiceSettings|null>(null), startTarget = useRef(0);
 const { user } = useAuth();
 const serviceChange = useCallback((pending: boolean, version: number|null) => {
  setSpeechPending(pending);
  if (version !== speechVersion.current) { speechVersion.current = version; setConsent(false); ++startTarget.current; void ctx.refresh().catch(() => {}); }
 }, [ctx.refresh]);
 const gatewayChange = useCallback((pending: boolean, version: number|null) => {
  setGatewayPending(pending);
  if(version!==gatewayVersion.current){gatewayVersion.current=version;setConsent(false);++startTarget.current;void ctx.refresh().catch(()=>{});}
 }, [ctx.refresh]);
 useEffect(() => { ++startTarget.current; setConsent(false); return () => { ++startTarget.current; }; }, [deviceSessionId, user?.id]);
 const version = status?.settings.version;
 useEffect(() => {
  if (status) {
   const previous = savedSettings.current, next = conversationSettings(status.settings);
   setDraft(value => !value || !previous || sameSettings(value, conversationSettings(previous)) || sameSettings(value, next) ? next : value);
   savedSettings.current = status.settings;
  }
 }, [version]);
 const session = status?.session, active = !!session && (!session.cleanupConfirmed || !['off','error'].includes(session.phase)), owned = session?.ownedByClient === clientId;
 const ready = !!status && Object.values(status.readiness).every(value => value.ready);
 const dirty = !!draft && !!status && !sameSettings(draft, status.settings);
 const needsSave = !!draft && !!status && (dirty || status.settings.version === 0);
 const stale = !!draft && !!status && draft.version !== status.settings.version && dirty;
 const update = (fields: Partial<VoiceSettings>) => { if (draft) {if(fields.transport&&fields.transport!==draft.transport)setConsent(false);setDraft({ ...draft, ...fields });} setFieldError(''); setSaveHint(''); };
 const servicesPending = draft?.transport==='gateway'?gatewayPending:speechPending;
 const save = async () => {
  if (!draft || !status || busy || active) return false;
  if (stale) { setSaveHint('设置已更新，请先载入最新设置。'); return false; }
  if (!dirty && status.settings.version > 0) { setSaveHint('设置已保存'); return true; }
  const { version, ...fields } = conversationSettings(draft), parsed = voiceSettingsInput.safeParse({ ...fields, expectedVersion: version });
  if (!parsed.success) { setFieldError(parsed.error.issues[0]?.message ?? '请检查唤醒设置。'); document.getElementById('robot-wake-word')?.focus({ preventScroll: true }); return false; }
  const { expectedVersion, ...normalized } = parsed.data;
  setDraft({ ...normalized, version: expectedVersion }); setSaveHint(''); setFieldError('');
  return await act('settings', parsed.data);
 };
 const start = async () => {
  if (!deviceSessionId || busy || active || deviceBusy || !consent || stale || servicesPending || document.hidden) return;
  const target = startTarget.current;
  if ((dirty || !status?.settings.version) && !await save()) return;
  if (target !== startTarget.current || document.hidden) return;
  try { await prepare?.(AbortSignal.timeout(16000)); if(target!==startTarget.current||document.hidden)return; await act('start', { deviceSessionId, clientId, consent: true }); } catch(cause){setSaveHint(message(cause));}
 };
 const unavailable = status ? Object.values(status.readiness).find(value => !value.ready)?.message : '';
 const startReason = busy ? '' : deviceBusy ? '请先结束当前机器人操作。' : !deviceSessionId ? '请先在设备管理中连接并授权机器人。' : stale ? '请先载入最新设置。' : servicesPending ? '请先保存所选语音链路的配置。' : !ready ? unavailable || status?.bargeIn.message || '正在确认语音服务。' : !consent ? '勾选麦克风与语音处理授权后可开启。' : '';
 const locked = active || busy;
 const saveState = !draft || !status ? '正在读取设置' : active ? '关闭监听并等待设备释放后可修改设置' : stale ? '设置已更新，请载入最新设置后再保存' : needsSave ? '有待保存的设置；保存后开启对话生效' : '当前设置已保存；修改选项后可再次保存';
 const readinessLabels: Record<keyof VoiceStatus['readiness'], string> = { device: '机器人与应用', wake: '本机语音通道', asr: '语音识别', agent: 'AI 助手', tts: '声音回答' };
 const blockedServices = status ? (Object.keys(readinessLabels) as (keyof VoiceStatus['readiness'])[]).filter(key => !status.readiness[key].ready) : [];
 const refreshReadiness = async () => { setChecking(true); try { await ctx.refresh(); } catch (cause) { setSaveHint('刷新未完成：' + message(cause)); } finally { setChecking(false); } };
 return <section className={styles.settings} data-robot-voice-settings aria-labelledby="robot-voice-heading">
  <header><div className={styles.headingCopy}><span className={styles.headingIcon} aria-hidden="true"><IconMic size={23}/></span><div><h2 id="robot-voice-heading">唤醒与对话</h2><p>开启一次，与 AI 助手持续对话；唤醒词可继续使用。</p></div></div><span className={styles.badge} data-active={active && !!session?.stateFresh}>{active && session ? session.stateFresh ? phaseLabel(session) : '正在确认设备状态' : '监听未开启'}</span></header>
  <div className={styles.wakePanel}>
   <div className={styles.wakeField}>
    <label htmlFor="robot-wake-word">唤醒词</label>
    <input id="robot-wake-word" value={draft?.wakeWord ?? ''} placeholder="小光小光" maxLength={8} disabled={locked || !draft} onChange={event => update({ wakeWord: event.target.value })} aria-invalid={!!fieldError} aria-describedby={fieldError ? 'robot-wake-error' : 'robot-wake-hint'}/>
    {fieldError ? <small id="robot-wake-error" className={styles.fieldError} role="alert">{fieldError}</small> : <small id="robot-wake-hint">3–8 个汉字</small>}
   </div>
   <div className={styles.wakeControls}>
    {!active ? <label className={styles.consent}><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}/><span>同意开启机器人麦克风，并由已配置的 ASR、助手和 TTS 处理本次对话。</span></label> : <p className={styles.note}>{owned ? '关闭监听后可修改配置。' : '监听由其他页面开启。'}</p>}
    <div className={styles.actions}>
     {!active ? <button type="button" className={styles.startButton} disabled={busy || deviceBusy || (!ready && !dirty) || !consent || !deviceSessionId || stale || !draft || servicesPending} onClick={() => void start()} aria-describedby={startReason ? 'voice-start-reason' : undefined}>{busy ? '正在开启…' : '开启监听'}</button> : owned ? <button type="button" className={styles.startButton} disabled={session?.phase === 'stopping'} onClick={() => void act('stop')}>{session?.phase === 'stopping' ? '正在关闭…' : '关闭监听'}</button> : null}
     <button type="button" disabled={locked || !draft || !status || !needsSave} title={saveState} aria-describedby="voice-save-state" onClick={() => void save()}>{draft && status && !needsSave ? '已保存' : '保存设置'}</button>
    </div>
    <p id="voice-save-state" className={styles.note} role="status">{saveState}</p>
    {startReason && !active ? <p id="voice-start-reason" className={styles.note}>{startReason}</p> : null}
    {stale ? <button type="button" disabled={locked} onClick={() => { setDraft(conversationSettings(status!.settings)); setSaveHint('已载入最新设置'); setFieldError(''); }}>载入最新设置</button> : null}
    {saveHint || notice ? <p className={styles.note} role="status">{saveHint || notice}</p> : null}
   </div>
  </div>
  {!active && status && blockedServices.length > 0 ? <section className={styles.readinessPanel} aria-labelledby="voice-readiness-heading">
   <div><strong id="voice-readiness-heading">开启监听前还需准备</strong><ul>{blockedServices.map(key => <li key={key}><span>{readinessLabels[key]}</span>{status.readiness[key].message}</li>)}</ul></div>
   <div className={styles.actions}>{!status.readiness.device.ready && onOpenDevice ? <button type="button" onClick={onOpenDevice}>前往设备管理</button> : null}<button type="button" disabled={busy || checking} onClick={() => void refreshReadiness()}>{checking ? '正在刷新…' : '重新检查状态'}</button></div>
  </section> : null}
  {active && session ? <div className={styles.inlineConversation} aria-label="本轮对话">
   <PhaseFeedback session={session}/>
   <div><small>你刚才说</small><p>{session.transcript || (session.phase === 'transcribing' ? '正在识别…' : '等待你说话')}</p></div>
   <div><small>AI 助手</small><p>{session.answer || (session.phase === 'thinking' ? phaseLabel(session) : '回答会显示在这里')}</p></div>
   {status?.settings.transport==='gateway'?<details className={styles.advanced}><summary>识别与播放详情</summary><p>{['listening','transcribing'].includes(session.phase)?'识别中的文字仅供预览，停顿确认后才提交助手。':'先准备完整回答和全部声音，再交给机器人播放。'}</p><small>{Object.entries({asrStartupMs:'识别通道准备',silenceMs:'句末停顿',asrMs:'最终识别等待',firstPartialMs:'识别首段文字',agentMs:'助手完整回答',firstFinalToPlayableMs:'识别后全部声音就绪',firstFinalToPlaybackMs:'识别后提交播放',ttsGenerateMs:'完整声音准备',remoteTtsQueueMs:'模型电脑排队',remoteTtsSynthesisMs:'模型电脑声音生成',audioTransferMs:'传到本机',audioDurationMs:'回答音频时长'}).flatMap(([key,label])=>session.timings[key]===undefined?[]:[`${label} ${(session.timings[key]/1000).toFixed(2)} 秒`]).join(' · ')}</small></details>:null}
   {owned ? <div className={styles.actions}><button disabled={busy || !session.stateFresh || session.phase === 'stopping' || session.awaitingConfirmation} onClick={() => void act('interrupt')}>打断回答</button><Link to={session.turnId?'/app/assistant?conversation=' + encodeURIComponent(session.conversationId):'/app/assistant'}>{session.awaitingConfirmation ? '查看并确认草稿' : '查看完整对话'} ↗</Link></div> : null}
  </div> : null}
  {error || session?.error ? <p className={styles.error} role="alert">{error || session?.error}</p> : null}
  {status?.waitingFeedback ? <div className={styles.modeNote} role="status"><strong>等待反馈 · {({disabled:"语音提示已关闭",preparing:"提示音准备中",ready:"提示音可用",unavailable:"提示音暂不可用"} as const)[status.waitingFeedback!.state]}</strong><p>{status.waitingFeedback!.message}</p><small>{status?.settings.interaction === "natural" ? "麦克风关闭后，思考、准备回答和播报期间会配合安全动作；需要动作授权和已确认的中心角。" : "当前为表情互动；如需机身转动，请选择「表情与动作」并确认中心角与动作授权。"}</small></div> : null}
  {draft ? <div className={styles.modeNote}><strong>{idleTimeoutLabel(draft.idleToWakeSeconds)}</strong><p>麦克风准备好后直接说话。说完并停顿后，交给助手处理；完整回答播完，再打开麦克风接收下一句。播放时暂停收音，等显示「可以继续说」后再提问。</p><small>请保持网页可见。页面会自动续期；关闭页面或不再续期约30秒后停止监听。仅叫名字时以表情和网页回应；回答文字和声音全部准备好后播报，不省略后半部分；超长声音会在设备允许的范围内连续播放。轻动作需要确认中心角，收音期间保持机身稳定。</small></div> : null}
  {draft?<InteractionPreferences key={user?.id+draft.profileId} profileId={draft.profileId} disabled={locked}/>:null}
  {draft?<div className={styles.preferences}>
   <div className={styles.field}><label htmlFor="robot-reply-speed">回答语速</label><Choice appearance="robot" id="robot-reply-speed" label="回答语速" value={String(draft.speechSpeed)} disabled={locked} onChange={value=>update({speechSpeed:Number(value)})} options={[...(![1,1.1,1.2].includes(draft.speechSpeed)?[{value:String(draft.speechSpeed),label:`${draft.speechSpeed} 倍`}]:[]),{value:'1',label:'正常 · 1.0 倍'},{value:'1.1',label:'轻快 · 1.1 倍'},{value:'1.2',label:'快速 · 1.2 倍'}]}/><small>保存后重新开启对话生效；语音回答使用这里的语速。</small></div>
   <div className={styles.field}><label htmlFor="robot-expression-style">表情变化</label><Choice appearance="robot" id="robot-expression-style" label="表情变化" value={draft.expressionStyle} disabled={locked} onChange={value=>update({expressionStyle:value as VoiceSettings['expressionStyle']})} options={[{value:'varied',label:'自然轮换 · 眼神与表情变化'},{value:'calm',label:'安静陪伴 · 少一些变化'}]}/></div>
   <div className={styles.field}><label htmlFor="robot-interaction">陪伴互动</label><Choice appearance="robot" id="robot-interaction" label="陪伴互动" value={draft.interaction} disabled={locked} onChange={value=>update({interaction:value as VoiceSettings['interaction']})} options={[{value:'expressions',label:'表情互动'},{value:'natural',label:'表情与动作'}]}/><small>动作需要确认中心角并授权动作能力。收音时保持机身稳定。</small></div>
   <div className={styles.field}><label htmlFor="robot-voice-motion-amplitude">陪伴动作幅度</label><Choice appearance="robot" id="robot-voice-motion-amplitude" label="陪伴动作幅度" value={draft.motionAmplitude} disabled={locked||draft.interaction!=='natural'} onChange={value=>update({motionAmplitude:value as VoiceSettings['motionAmplitude']})} options={[{value:'gentle',label:'轻柔 · 水平8° / 俯仰5°'},{value:'normal',label:'自然 · 水平18° / 俯仰10°'},{value:'wide',label:'明显 · 水平28° / 俯仰16°'}]}/><small>相对已确认中心角转动，接近设备边界时自动收窄。较大动作使用较长的平滑过渡。</small></div>
   <div className={styles.field}><label className={styles.checkbox}><input type="checkbox" checked={draft.waitingSpeech} disabled={locked} onChange={event=>update({waitingSpeech:event.target.checked})}/><span>等待时给出简短语音提示</span></label><small>提示语按阶段轮换，沿用当前角色与语速。模型电脑的五个现有角色已配备本机音频，支持正常、轻快、快速三档，直接播放，无需临时生成。其他声音首次在空闲时生成并长期保存。识别等待0.75秒、思考1.5秒、准备声音2秒后可触发提示；快于阈值则不播。每轮最多一次，每次不超过4秒；下载重试复用同一条，阶段切换或长等待不增加提示；完整回答声音下载并校验后停止提示，接着播报。这里的时间不决定何时结束收音。</small></div>
   <div className={styles.field}><span>回答方式</span><p>完整声音准备好后播放</p><small>先取得完整回答并收齐全部声音，再开始播报，避免边生成边播放的等待；内容不会为了缩短声音而截断。</small></div>
  </div>:null}
  {draft ? <div className={styles.modeNote}><strong>音频传输方式</strong><p>{draft.transport === "gateway" ? "模型电脑：检测到说话后边采集边传送，识别中的文字可以实时预览。" : "HTTP 服务：先采集完整一句，停顿确认后上传录音并获取文字。"}</p><small>两种方式都在连续静音达到设置时长后提交最终文字。回答时暂停收音，播完后继续听；流式识别不代表全双工。</small></div> : null}
  {draft ? <details className={styles.advanced}><summary>对话节奏</summary><div className={styles.fields}>
   <div className={styles.field}><label htmlFor="robot-voice-silence">说完后多久开始回答</label><Choice appearance="robot" id="robot-voice-silence" label="说完后多久开始回答" value={String(draft.silenceMs)} disabled={locked} onChange={value => update({ silenceMs: Number(value) })} options={[...(![500,700,1000,1500].includes(draft.silenceMs) ? [{ value: String(draft.silenceMs), label: (draft.silenceMs / 1000) + ' 秒' }] : []), { value: '500', label: '较快 · 0.5 秒' }, { value: '700', label: '自然 · 0.7 秒' }, { value: '1000', label: '从容 · 1 秒' }, { value: '1500', label: '多等一下 · 1.5 秒' }]}/><small>你停下来这么久，就开始处理这句话。你继续说话时重新计时；识别和生成回答还需要时间。</small></div>
   <div className={styles.field}><label htmlFor="robot-voice-idle">多久没说话后需要唤醒</label><Choice appearance="robot" id="robot-voice-idle" label="多久没说话后需要唤醒" value={draft.idleToWakeSeconds===null?'always':String(draft.idleToWakeSeconds)} disabled={locked} onChange={value => update({ idleToWakeSeconds: value==='always'?null:Number(value) })} options={[{ value: 'always', label: '一直听，无需反复唤醒（默认）' },... (draft.idleToWakeSeconds!==null&&![0,30,60,120].includes(draft.idleToWakeSeconds)?[{value:String(draft.idleToWakeSeconds),label:idleTimeoutLabel(draft.idleToWakeSeconds)}]:[]),{ value: '30', label: '30 秒没说话后需要唤醒' }, { value: '60', label: '1 分钟没说话后需要唤醒' }, { value: '120', label: '2 分钟没说话后需要唤醒' }, { value: '0', label: '每次回答后都需要唤醒' }]}/><small>从麦克风打开、等你说话时计时；你开始说话后暂停计时。识别、思考和播报时间不算进去。唤醒后重新计时。</small></div>
   <label className={styles.checkbox}><input type="checkbox" checked={draft.spokenReply} disabled={locked} onChange={event => update({ spokenReply: event.target.checked })}/><span>机器人用声音回答</span></label>
  </div></details> : null}
  <details className={styles.advanced}><summary>识别、声音与连接配置</summary><div className={styles.serviceConfiguration}>
   {draft?<details className={styles.serviceOptions}><summary>服务选项</summary><div className={styles.field}><label htmlFor="robot-voice-transport">服务方式</label><Choice appearance="robot" id="robot-voice-transport" label="服务方式" value={draft.transport} disabled={locked} onChange={value=>update({transport:value as VoiceSettings['transport']})} options={[{value:'http',label:'已配置的 ASR / TTS'},{value:'gateway',label:'自己的模型电脑'}]}/></div></details>:null}
   <div hidden={draft?.transport==='gateway'}><RobotSpeechSettings disabled={locked} onChange={serviceChange}/></div>
   <div hidden={draft?.transport!=='gateway'}><RobotGatewaySettings disabled={locked} onChange={gatewayChange}/></div>
  </div></details>
  <VoiceDiagnostics failure={session?.error??null}/>
 </section>;
}

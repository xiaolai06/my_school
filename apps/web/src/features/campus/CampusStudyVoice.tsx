import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import type {DeviceStatus,VoiceStatus} from '@orulink/shared';
import {useRobotVoice} from '@/features/devices/RobotVoice';
import {prepareRobotHandoff} from '@/features/devices/robotHandoff';
import {apiRequest} from '@/lib/http';
import styles from './CampusPage.module.css';
import {IconMic} from '@/components/Icons';

// Reuse AppShell's owning client and heartbeat; starting a second listener would conflict.
export function CampusStudyVoice({device}:{device:DeviceStatus|null}){
 const voice=useRobotVoice();
 const [switching,setSwitching]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const lifetime=useRef(new AbortController()),lock=useRef(false);
 useEffect(()=>{const controller=new AbortController();lifetime.current=controller;lock.current=false;setSwitching(false);setError('');setNotice('');return()=>controller.abort();},[device?.deviceSessionId,voice.clientId]);
 const act=async(action:string,body?:unknown)=>{
  if(action!=='start')return voice.act(action,body);
  if(lock.current||!device)return false;lock.current=true;setSwitching(true);setError('');const controller=lifetime.current;
  try{await prepareRobotHandoff({read:apiRequest,initial:device,clientId:voice.clientId,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),notice:setNotice,onCommand:()=>{},target:'计时期间监听'});controller.signal.throwIfAborted();if(document.hidden)throw new Error('页面已隐藏，本次监听启动已取消。');const started=await voice.act(action,body);if(started)setNotice('');return started;}
  catch(cause){if(!controller.signal.aborted){setNotice('');setError(cause instanceof Error&&cause.name==='TimeoutError'?'设备释放尚未确认，本次监听未开启。':cause instanceof Error?cause.message:'监听启动未完成。');}return false;}
  finally{if(lifetime.current===controller){lock.current=false;setSwitching(false);}}
 };
 return <><CampusStudyVoiceControl device={device} voice={{...voice,busy:voice.busy||switching,error:error||voice.error,act}}/>{notice?<p className={styles.notice} role="status">{notice}</p>:null}</>;
}
type VoiceControl={status:VoiceStatus|null;busy:boolean;error:string;clientId:string;act:(action:string,body?:unknown)=>Promise<boolean>};
export function CampusStudyVoiceControl({device,voice}:{device:DeviceStatus|null;voice:VoiceControl}){
 const [consent,setConsent]=useState(false);
 useEffect(()=>setConsent(false),[device?.deviceSessionId,voice.clientId]);
 const session=voice.status?.session,active=!!session&&(!session.cleanupConfirmed||!['off','error'].includes(session.phase));
 const owned=session?.ownedByClient===voice.clientId;
 const readiness=voice.status?Object.values(voice.status.readiness).find(v=>!v.ready):null;
 const mode=voice.status?.settings.mode;
 const ready=!!device&&!device.stale&&device.application.state==='ready'&&!!voice.status&&!readiness&&mode==='conversation';
 const reason=!voice.status?'正在读取语音状态。':!device?'请先连接并授权机器人。':device.stale||device.application.state!=='ready'?'设备连接或校园应用尚未就绪。':mode!=='conversation'?'当前是仅唤醒模式，请在语音设置切换为语音对话。':readiness?.message;
 const listening=active&&!!session?.stateFresh&&session.microphoneOpen;
 const state=!active?'监听未开启':!session?.stateFresh?'正在确认麦克风状态':listening?session.phase==='armed'?'等待唤醒':'正在倾听':session?.phase==='speaking'?'正在回答，麦克风暂时关闭':session?.phase==='error'?'监听异常，等待确认释放':session?.phase==='stopping'?'正在关闭监听':'正在处理或播放提醒，等待恢复倾听';
 return <section className={`${styles.section} ${styles.studyVoice}`} aria-label="计时期间语音倾听">
  <div className={styles.sectionHeading}><h2><IconMic size={21}/>计时期间语音倾听</h2><span className={styles.statusBadge} data-active={listening} role="status">{state}</span></div>
  <p className={styles.voiceIntro}>计时也能聊天，需要休息时直接告诉小光。</p><div className={styles.voiceExamples}><span>“我累了，暂停一下”</span><span>“继续专注”</span></div>
  <p className={styles.deliveryMessage}>{active&&session?.phase==='armed'?`先说“${voice.status?.settings.wakeWord}”，再提出要求。`:active?'等显示“正在倾听”或语音浮窗“可以继续说”后再讲话。':'开启后复用当前语音设置，与专注计时一起使用。'}</p>
  {!active?<label className={styles.voiceConsent}><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>允许机器人在计时期间收音，并按当前配置进行语音识别</label>:null}
  <div className={styles.voiceActions}>{active?<button type="button" disabled={voice.busy||!owned||session?.phase==='stopping'} onClick={()=>void voice.act('stop')}>关闭监听，保留计时</button>:<button type="button" className={styles.primary} disabled={voice.busy||!ready||!consent} onClick={()=>{if(!document.hidden&&device)void voice.act('start',{deviceSessionId:device.deviceSessionId,clientId:voice.clientId,consent:true});}}>开启计时期间监听</button>}<Link to="/app/devices?module=voice">调整语音设置</Link></div>
  {!active&&reason?<p role="status">{reason}</p>:active&&!owned?<p role="status">当前监听由另一个网页开启，请在原网页管理。</p>:null}
  {voice.error||session?.error?<p className={styles.error} role="alert">{voice.error||session?.error}</p>:null}
  <details className={styles.voiceHelp}><summary>监听与计时怎样配合？</summary><p>暂停或结束计时后仍可继续聊天。播报时暂停收音，播完后恢复；只说“累了”会先询问是否暂停。</p><p>请保持网页可见，切换本应用页面可以继续倾听。关闭网页或休眠会中断监听；每次开启监听保存为一段对话。</p></details>
 </section>;
}

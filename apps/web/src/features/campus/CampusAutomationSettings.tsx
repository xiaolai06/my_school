import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Link} from 'react-router-dom';
import type {CampusAutomationSettings as Settings,DeviceStatus} from '@orulink/shared';
import {apiRequest,ApiRequestError} from '@/lib/http';
import {CampusTime} from './CampusControls';
import styles from './CampusPage.module.css';

export function CampusAutomationSettings({device,busy,onSaved}:{device:DeviceStatus|null;busy:boolean;onSaved:()=>void}){
  const [value,setValue]=useState<Settings|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saving,setSaving]=useState(false);
  const life=useRef(new AbortController()),lock=useRef(false),pending=useRef<{signature:string;key:string}|null>(null);
  const ready=!!device&&!device.stale&&device.robot.state==='connected'&&device.application.state==='ready'&&device.grant.scopes.includes('robot.audio')&&device.capabilities.some(v=>v.name==='audio.play'&&['advertised','verified'].includes(v.state));
  async function load(signal:AbortSignal){try{const result=await apiRequest<Settings>('/api/v1/campus/automation',{signal});signal.throwIfAborted();setValue(result);setError('');pending.current=null;}catch(cause){if(!signal.aborted)setError(cause instanceof Error?cause.message:'自动提醒设置读取失败');}}
  useEffect(()=>{const controller=new AbortController();life.current=controller;void load(controller.signal);return()=>controller.abort();},[]);
  function change<K extends keyof Settings>(key:K,next:Settings[K]){setValue(old=>old?{...old,[key]:next}:old);setNotice('');}
  async function save(event:FormEvent){event.preventDefault();if(lock.current||!value)return;lock.current=true;setSaving(true);setError('');setNotice('');const controller=life.current;
    const {version,...fields}=value,body={...fields,deviceSessionId:value.robotSpeech?device?.deviceSessionId??value.deviceSessionId:null,expectedVersion:version};
    const signature=JSON.stringify(body),intent=pending.current?.signature===signature?pending.current:{signature,key:`campus_automation_${crypto.randomUUID()}`};pending.current=intent;
    try{const result=await apiRequest<Settings>('/api/v1/campus/automation',{method:'PUT',body,headers:{'Idempotency-Key':intent.key},signal:controller.signal});controller.signal.throwIfAborted();pending.current=null;setValue(result);setNotice('自动提醒设置已保存。');onSaved();}
    catch(cause){if(cause instanceof ApiRequestError&&cause.status>0&&cause.status<500)pending.current=null;if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'保存失败，请重试');}
    finally{if(!controller.signal.aborted){lock.current=false;setSaving(false);}}
  }
  return <section className={styles.section+' '+styles.automation}><details><summary>简报与自动提醒设置{value?` · ${value.dailyBrief||value.courseReminders||value.taskReminders?'已启用规则':'尚未启用'}`:''}</summary>
    <p className={styles.hint}>按已登记的课程与待办生成网页提醒。</p>
    {value?<form className={styles.form} onSubmit={event=>void save(event)}><fieldset disabled={busy||saving} className={styles.formFields}><div className={styles.formGrid}>
      <label className={styles.check}><input type="checkbox" checked={value.dailyBrief} onChange={event=>change('dailyBrief',event.target.checked)}/>每天发送今日简报</label>
      <div className={styles.field}><span>简报时间</span><CampusTime label="简报时间" value={value.briefTime} disabled={busy||saving||!value.dailyBrief} onChange={next=>change('briefTime',next)}/></div>
      <label className={styles.check}><input type="checkbox" checked={value.weekdaysOnly} disabled={!value.dailyBrief} onChange={event=>change('weekdaysOnly',event.target.checked)}/>简报只在周一至周五发送</label>
      <label className={styles.check}><input type="checkbox" checked={value.courseReminders} onChange={event=>change('courseReminders',event.target.checked)}/>课前自动提醒</label>
      <label className={styles.check}><input type="checkbox" checked={value.taskReminders} onChange={event=>change('taskReminders',event.target.checked)}/>待办截止前自动提醒</label>
      <label>提前多少分钟<input type="number" min={5} max={120} required disabled={!value.courseReminders&&!value.taskReminders} value={value.leadMinutes} onChange={event=>change('leadMinutes',Number(event.target.value))}/></label>
      <label className={styles.check}><input type="checkbox" checked={value.robotSpeech} disabled={!value.robotSpeech&&!ready} onChange={event=>change('robotSpeech',event.target.checked)}/>到时由机器人播报</label>
    </div>
    {value.robotSpeech?<p className={styles.hint}>声音沿用机器人配置。<Link to="/app/devices?module=voice">查看语音设置</Link></p>:null}
    <button className={styles.primary} disabled={value.robotSpeech&&!ready} type="submit">{saving?'正在保存…':'保存自动提醒设置'}</button></fieldset></form>:<p>正在读取设置…</p>}
    {error?<p className={styles.error} role="alert">{error} <button disabled={saving} onClick={()=>void load(life.current.signal)}>重新读取设置</button></p>:null}{notice?<p className={styles.notice} role="status">{notice}</p>:null}
  </details></section>;
}

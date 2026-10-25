import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { academicLocalParts, academicUtc, reminderAnnouncementText, type DeviceStatus, type ReminderInput } from '@orulink/shared';
import { IconBell, IconRobot } from '@/components/Icons';
import { CampusDate, CampusDateTime, CampusSelect } from './CampusControls';
import type { CampusOverview } from './api';
import styles from './CampusPage.module.css';

const repeatOptions=[{value:'once',label:'仅一次'},{value:'daily',label:'每天'},{value:'weekdays',label:'周一至周五'},{value:'weekly',label:'每周'},{value:'monthly',label:'每月'},{value:'custom',label:'自定义重复'}];
export function CampusReminderForm({busy,error,device,tasks,onSubmit}:{busy:boolean;error:string;device:DeviceStatus|null;tasks:CampusOverview['studyTasks'];onSubmit:(body:ReminderInput)=>Promise<void>}) {
  const [title,setTitle]=useState(''),[note,setNote]=useState(''),[task,setTask]=useState(''),[speech,setSpeech]=useState(false);
  const [time,setTime]=useState(()=>{const parts=academicLocalParts(new Date(Date.now()+10*60000).toISOString(),'Asia/Shanghai');return parts.date+'T'+parts.time;});
  const [repeat,setRepeat]=useState<ReminderInput['repeat']>('once'),[unit,setUnit]=useState<'day'|'week'|'month'>('week'),[interval,setInterval]=useState(1),[weekdays,setWeekdays]=useState<number[]>([1,2,3,4,5]),[until,setUntil]=useState(''),[validation,setValidation]=useState('');
  const ready=!!device&&!device.stale&&!device.robot.stale&&!device.application.stale&&device.robot.state==='connected'&&device.application.state==='ready'&&device.grant.scopes.includes('robot.audio');
  useEffect(()=>{if(!ready)setSpeech(false);},[ready]);
  const speechTooLong=speech&&title.trim().length+note.trim().length>180;
  const submit=(event:FormEvent)=>{
    event.preventDefault();setValidation('');
    try {
      const triggerAt=academicUtc(time.slice(0,10),time.slice(11,16),'Asia/Shanghai');
      if(Date.parse(triggerAt)<=Date.now()){setValidation('请选择未来的提醒时间。');return;}
      if(repeat!=='once'&&until&&until<time.slice(0,10)){setValidation('结束日期不能早于首次提醒日期。');return;}
      if(repeat==='custom'&&unit==='week'&&!weekdays.length){setValidation('至少选择一个重复星期。');return;}
      void onSubmit({title:title.trim(),note:note.trim(),triggerAt,repeat,taskId:task||null,robotSpeech:speech,deviceSessionId:speech?device!.deviceSessionId:null,...(repeat!=='once'?{recurrence:{unit:repeat==='custom'?unit:repeat==='monthly'?'month':repeat==='weekly'||repeat==='weekdays'?'week':'day',interval:repeat==='custom'?interval:1,weekdays:repeat==='custom'&&unit==='week'?weekdays:repeat==='weekdays'?[1,2,3,4,5]:[],untilDate:until||null}}:{})});
    } catch { setValidation('请检查提醒日期和时间。'); }
  };
  return <form className={styles.form} onSubmit={submit}><fieldset disabled={busy} className={styles.formFields}>
    <label htmlFor="campus-reminder-title">提醒内容<input id="campus-reminder-title" required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)} placeholder="例如：去图书馆还书"/></label>
    <label htmlFor="campus-reminder-note">补充说明<textarea id="campus-reminder-note" rows={2} maxLength={1000} value={note} onChange={e=>setNote(e.target.value)} placeholder="时间、地点或需要记住的事项"/></label>
    <div className={styles.field}><span>首次提醒时间</span><CampusDateTime label="首次提醒时间" value={time} onChange={setTime} disabled={busy}/></div>
    <div className={styles.formGrid}><div className={styles.field}><label htmlFor="campus-reminder-repeat">重复</label><CampusSelect id="campus-reminder-repeat" label="提醒重复规则" value={repeat} options={repeatOptions} onChange={v=>setRepeat(v as ReminderInput['repeat'])} disabled={busy}/></div><div className={styles.field}><label htmlFor="campus-reminder-task">关联任务</label><CampusSelect id="campus-reminder-task" label="提醒关联任务" value={task} options={[{value:'',label:'不关联'},...tasks.map(v=>({value:v.id,label:v.title}))]} onChange={setTask} searchable disabled={busy}/></div></div>
    {repeat==='custom'?<div className={styles.recurrenceBox}>
      <div className={styles.intervalRow}><label htmlFor="campus-repeat-interval">每隔</label><input id="campus-repeat-interval" type="number" min={1} max={365} required value={interval} onChange={e=>setInterval(Number(e.target.value))}/><CampusSelect label="重复间隔单位" value={unit} options={[{value:'day',label:'天'},{value:'week',label:'周'},{value:'month',label:'个月'}]} onChange={v=>setUnit(v as typeof unit)} disabled={busy}/></div>
      {unit==='week'?<div className={styles.weekdays} role="group" aria-label="选择重复星期">{['一','二','三','四','五','六','日'].map((day,index)=><button type="button" key={day} aria-label={'星期'+day} aria-pressed={weekdays.includes(index+1)} disabled={busy} onClick={()=>setWeekdays(v=>v.includes(index+1)?v.filter(d=>d!==index+1):[...v,index+1].sort((a,b)=>a-b))}>{day}</button>)}</div>:null}
    </div>:null}
    {repeat!=='once'?<div className={styles.field}><span>结束日期（可选）</span><CampusDate label="重复结束日期" value={until} onChange={setUntil} optional disabled={busy}/></div>:null}
    <div className={styles.deliveryOptions}><div className={styles.webChannel}><IconBell size={20}/><div><strong>网页提醒</strong><small>到时送达提醒中心，无需机器人</small></div></div><label className={styles.check}><input type="checkbox" checked={speech} disabled={!ready||busy} onChange={e=>setSpeech(e.target.checked)}/><IconRobot size={18}/><span>同时由机器人播报</span></label>{!ready?<small>机器人播报可在<Link to="/app/devices">连接设备</Link>后启用。</small>:null}</div>
    {speech?<div className={styles.speechPreview}><strong>播报预览</strong><p>{reminderAnnouncementText({title,note})||'填写提醒内容后显示预览'}</p></div>:null}
    {speechTooLong?<p className={styles.error} role="alert">播报内容最多180字，请精简或仅使用网页提醒。</p>:null}
    {validation||error?<p className={styles.error} role="alert">{validation||error}</p>:null}
    <div className={styles.formFooter}><button className={styles.primary} type="submit" disabled={busy||speechTooLong}>{busy?'正在保存…':'保存提醒'}</button></div>
  </fieldset></form>;
}

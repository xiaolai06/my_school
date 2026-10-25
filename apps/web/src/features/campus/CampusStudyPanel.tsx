import { useEffect, useState, type ReactNode } from 'react';
import { IconBell, IconBook, IconCheck } from '@/components/Icons';
import {focusFeedbackPlan,focusTimeText, type DeviceStatus} from '@orulink/shared';
import { CampusSelect } from './CampusControls';
import type { CampusOverview, FocusSession } from './api';
import styles from './CampusPage.module.css';
import {useAccountPreference} from '@/lib/useAccountPreference';
type StudyPreference={preset:'quiet'|'encouragement'|'custom';speech:boolean;motion:boolean;companion:boolean};
const initialPreference:StudyPreference={preset:'quiet',speech:false,motion:false,companion:false};
const validPreference=(value:unknown):value is StudyPreference=>!!value&&typeof value==='object'&&['quiet','encouragement','custom'].includes((value as StudyPreference).preset)&&['speech','motion','companion'].every(k=>typeof (value as Record<string,unknown>)[k]==='boolean');

const stamp=(value:string)=>new Date(value).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'});
const countdown=(seconds:number)=>seconds>=86400?Math.ceil(seconds/86400)+' 天后':seconds>=3600?Math.floor(seconds/3600)+' 小时 '+Math.floor(seconds%3600/60)+' 分后':seconds>=60?Math.ceil(seconds/60)+' 分钟后':'不到 1 分钟';

export function CampusStudyPanel({data,device,busy,onFocus,onFocusAction,onCompanion,onNewReminder,userId,voiceControl}:{userId?:string;voiceControl?:ReactNode;data:CampusOverview;device:DeviceStatus|null;busy:boolean;onCompanion:(focus:FocusSession,body:unknown)=>Promise<void>;onFocus:(body:unknown)=>Promise<void>;onFocusAction:(focus:FocusSession,action:string)=>Promise<void>;onNewReminder:()=>void}) {
  const [preference,savePreference]=useAccountPreference('orulink.study.v1.'+(userId??'preview'),initialPreference,validPreference);
  const [clock,setClock]=useState(Date.now),[title,setTitle]=useState(''),[duration,setDuration]=useState(25),[task,setTask]=useState(''),[before,setBefore]=useState(5),[earlyNotice,setEarlyNotice]=useState(true),[companion,setCompanion]=useState(preference.companion),[speech,setSpeech]=useState(preference.speech),[motion,setMotion]=useState(preference.motion);
  const [preset,setPreset]=useState(preference.preset);
  useEffect(()=>{savePreference({preset,speech,motion,companion});},[preset,speech,motion,companion]);
  useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),1000);return()=>window.clearInterval(timer);},[]);
  const robotReady=!!device&&!device.stale&&device.application.state==='ready'&&device.grant.scopes.includes('robot.presentation')&&device.capabilities.some(v=>v.name==='expression.set'&&['advertised','verified'].includes(v.state));
  const canSpeak=robotReady&&!!device?.grant.scopes.includes('robot.audio')&&!!device?.capabilities.some(v=>v.name==='audio.play'&&['advertised','verified'].includes(v.state));
  const canMove=robotReady&&!!device?.grant.scopes.includes('robot.behavior')&&!!device?.motion?.configured&&!device.motion.stale&&device.capabilities.some(v=>v.name==='motion.play'&&['advertised','verified'].includes(v.state));
  const focus=data.focus,total=focus?focus.durationMinutes*60:duration*60;
  const shownPreset=focus?(focus.companion?.enabled?(focus.companion.robotSpeech&&!focus.companion.withMotion?'encouragement':'custom'):'quiet'):preset;
  useEffect(()=>{if(focus){setSpeech(focus.companion?.robotSpeech??false);setMotion(focus.companion?.withMotion??false);}},[focus?.id,focus?.companion?.robotSpeech,focus?.companion?.withMotion]);
  const feedbackPlan=focusFeedbackPlan(focus?.durationMinutes??duration,focus?.remindBeforeMinutes??(earlyNotice&&duration>1?before:0));
  const spoken=focus?focus.companion?.enabled&&focus.companion.robotSpeech:companion&&speech&&canSpeak;
  const elapsed=focus?focus.elapsedSeconds+(focus.state==='running'?Math.max(0,Math.floor((clock-Date.parse(focus.resumedAt))/1000)):0):0,remaining=Math.max(0,total-elapsed),progress=Math.min(100,elapsed/total*100);
  const upcoming=data.reminders.filter(v=>v.state==='active'&&!v.webDeliveredAt&&Date.parse(v.triggerAt)>clock).sort((a,b)=>a.triggerAt.localeCompare(b.triggerAt)).slice(0,4);
  const completed=data.reminders.filter(v=>v.source==='focus'&&v.id.startsWith('focus_notice_')).sort((a,b)=>b.triggerAt.localeCompare(a.triggerAt)).slice(0,3);
  const choosePreset=(next:StudyPreference['preset'])=>{setPreset(next);if(next==='custom')return;const enabled=next==='encouragement';setSpeech(enabled);setMotion(false);setCompanion(enabled);if(focus)void onCompanion(focus,{robotCompanion:enabled,robotSpeech:enabled,withMotion:false,deviceSessionId:enabled?device?.deviceSessionId:null});};
  const changeDuration=(next:number)=>{setDuration(next);setBefore(v=>Math.max(1,Math.min(v,next-1)));};
  return <div className={styles.studyColumns} data-switch-panel="study">
    <section className={`${styles.section} ${styles.focusSection}`} aria-label="专注计时">
      <div className={styles.sectionHeading}><h2><IconBook size={21}/>专注计时</h2><span className={styles.statusBadge} data-active={!!focus}>{focus ? focus.state==='paused' ? '已暂停' : '专注中' : '准备开始'}</span></div>
      <div className={styles.companionPresets} role="group" aria-label="陪伴预设">
        {([['quiet','安静专注'],['encouragement','语音鼓励'],['custom','自定义']] as const).map(([id,label])=><button type="button" key={id} aria-pressed={(preset==='custom'?preset:shownPreset)===id} disabled={busy||!!focus&&id==='encouragement'&&!canSpeak} onClick={()=>choosePreset(id)}>{label}</button>)}
      </div>
      <p className={styles.presetHint}>{shownPreset==='quiet'?'只计时和网页提醒，留一段安静的时间。':shownPreset==='encouragement'?'开始、半程、临近结束和完成时，给你简短鼓励。':'自由选择机器人表情、阶段声音和动作。'}</p>
      {!focus&&preset==='encouragement'&&!canSpeak?<p className={styles.deliveryMessage}>机器人声音暂不可用，可以先开始计时，连接后再开启鼓励。</p>:null}
      {focus ? <div className={styles.focus}>
        <div className={styles.focusRing}><svg viewBox="0 0 220 220" aria-hidden="true"><circle cx="110" cy="110" r="98" className={styles.ringTrack}/><circle cx="110" cy="110" r="98" pathLength="100" strokeDasharray="100" strokeDashoffset={100-progress} className={styles.ringProgress}/></svg><div className={styles.ringContent}><span>剩余时间</span><strong>{String(Math.floor(remaining/60)).padStart(2,'0')}<em>:</em>{String(remaining%60).padStart(2,'0')}</strong><small>{focus.durationMinutes} 分钟专注</small></div></div>
        <h3>{focus.title}</h3><p role="status">{remaining===0?'计时结束，正在送达完成提醒':focus.state==='paused'?'休息一下，准备好后继续':focus.remindBeforeMinutes&&remaining<=focus.remindBeforeMinutes*60?'快完成了，保持这个节奏':focus.companion?.enabled?'小光陪你，把注意力留给眼前的事':'保持自己的节奏，专注眼前的事'}</p>
        <div className={styles.rowActions}><button className={styles.primary} type="button" disabled={busy||remaining===0} onClick={()=>void onFocusAction(focus,focus.state==='running'?'pause':'resume')}>{focus.state==='running'?'暂停计时':'继续计时'}</button><button type="button" disabled={busy||remaining===0} onClick={()=>void onFocusAction(focus,'finish')}>提前结束</button></div>
        {focus.taskId?<span className={styles.focusTask}>关联：{data.studyTasks.find(v=>v.id===focus.taskId)?.title||'任务'}</span>:null}
        <div className={styles.companionStatus}><span className={styles.statusBadge} data-active={!!focus.companion?.enabled}>{focus.companion?.enabled?'机器人陪伴已开启':'仅网页计时'}</span><p role="status">{focus.companion?.message??'准备好后，可以随时开启机器人陪伴。'}</p></div>
        {preset==='custom'?<div className={styles.focusNoticeControl}>
          <label className={styles.check}><input type="checkbox" checked={speech} disabled={busy||!canSpeak} onChange={e=>setSpeech(e.target.checked)}/>阶段语音鼓励</label>
          <label className={styles.check}><input type="checkbox" checked={motion} disabled={busy||!canMove} onChange={e=>setMotion(e.target.checked)}/>加入点头动作</label>
          <div className={styles.rowActions}><button type="button" disabled={busy||(!focus.companion?.enabled||focus.companion.state==='failed')&&!robotReady} onClick={()=>void onCompanion(focus,{robotCompanion:!focus.companion?.enabled||focus.companion.state==='failed',robotSpeech:!focus.companion?.enabled||focus.companion.state==='failed'?speech&&canSpeak:false,withMotion:!focus.companion?.enabled||focus.companion.state==='failed'?motion&&canMove:false,deviceSessionId:device?.deviceSessionId})}>{focus.companion?.enabled&&focus.companion.state!=='failed'?'关闭机器人陪伴':'开启机器人陪伴'}</button><button type="button" disabled={busy||!robotReady} onClick={()=>void onCompanion(focus,{robotCompanion:true,robotSpeech:speech&&canSpeak,withMotion:motion&&canMove,deviceSessionId:device?.deviceSessionId})}>应用自定义陪伴</button></div>
          <small>只调整接下来的阶段，不补播已过的提醒。</small>
        </div>:null}
      </div> : <form className={styles.form} onSubmit={e=>{e.preventDefault();void onFocus({title:title.trim(),durationMinutes:duration,taskId:task||null,remindBeforeMinutes:earlyNotice&&duration>1?before:0,robotCompanion:companion&&robotReady,robotSpeech:companion&&speech&&canSpeak,withMotion:companion&&motion&&canMove,deviceSessionId:companion&&robotReady?device?.deviceSessionId:null});}}>
        <fieldset className={styles.formFields} disabled={busy}>
          <label htmlFor="campus-focus-title">这段时间，想做什么？<input id="campus-focus-title" aria-label="专注内容" value={title} onChange={e=>setTitle(e.target.value)} required maxLength={100} placeholder="例如：读完一章书"/></label>
          <div className={styles.field}><span>专注时长</span><div className={styles.durationChoices} role="group" aria-label="快捷专注时长">{[25,45,60,90].map(v=><button type="button" key={v} aria-pressed={duration===v} onClick={()=>changeDuration(v)}>{v}<small> 分钟</small></button>)}</div><label className={styles.inlineField}>自定义<input aria-label="自定义专注分钟数" type="number" min={1} max={240} required value={duration} onChange={e=>changeDuration(Number(e.target.value))}/>分钟</label></div>
          <details className={styles.studyOptions}><summary>任务与提醒设置 <span>{task?'已关联任务 · ':''}{earlyNotice&&duration>1?'结束前 '+before+' 分钟提醒':'不提前提醒'}</span></summary><div>
            <div className={styles.field}><label htmlFor="campus-focus-task">关联任务</label><CampusSelect id="campus-focus-task" label="专注关联任务" value={task} options={[{value:'',label:'不关联'},...data.studyTasks.map(v=>({value:v.id,label:v.title}))]} onChange={setTask} disabled={busy} searchable/></div>
            <div className={styles.focusNoticeControl}><label className={styles.check}><input type="checkbox" checked={earlyNotice} disabled={duration<=1} onChange={e=>setEarlyNotice(e.target.checked)}/>结束前提醒</label>{earlyNotice&&duration>1?<label className={styles.inlineField}>提前<input aria-label="专注结束前提醒分钟数" type="number" min={1} max={duration-1} required value={before} onChange={e=>setBefore(Number(e.target.value))}/>分钟</label>:null}</div>
          </div></details>
          {preset==='custom'?<div className={styles.focusNoticeControl}><label className={styles.check}><input type="checkbox" checked={companion} disabled={!robotReady} onChange={e=>setCompanion(e.target.checked)}/>同时开启机器人陪伴</label>{companion?<><label className={styles.check}><input type="checkbox" checked={speech} disabled={!canSpeak} onChange={e=>setSpeech(e.target.checked)}/>开始、半程、结束前与完成时播报</label><label className={styles.check}><input type="checkbox" checked={motion} disabled={!canMove} onChange={e=>setMotion(e.target.checked)}/>加入点头动作</label></>:null}<small>{robotReady?'动作需要运动授权和已确认的中心角。':'连接机器人后可开启实体陪伴；网页计时可以独立使用。'}</small></div>:null}
          <button className={`${styles.primary} ${styles.startFocus}`} type="submit" disabled={busy}>{busy?'正在开始…':companion&&robotReady?'开始专注与机器人陪伴':companion?'仅开始计时（机器人未就绪）':'开始专注'}</button>
        </fieldset>
      </form>}
    </section>
    <aside className={styles.studyRail}>
      {voiceControl}
      {spoken?<details className={`${styles.section} ${styles.focusFeedback}`} aria-label="本轮陪伴播报安排"><summary>本轮陪伴播报安排<span>查看各阶段</span></summary><ol><li><span>开始时</span><p>说明本次内容和时长；中途开启只说明剩余时间。</p></li>{feedbackPlan.map(v=><li key={v.stage}><span>累计 {focusTimeText(v.elapsedSeconds)}</span><p>{v.stage==='midpoint'?`报剩余时间，鼓励继续。${v.merged?'与临近结束提醒合并播报。':''}`:'报剩余时间，提醒整理当前思路。'}</p></li>)}<li><span>完成 {focus?.durationMinutes??duration} 分钟</span><p>“这轮专注完成啦，辛苦了！”提醒休息一下。</p></li></ol><small>暂停不计时，暂停与继续会简短说明。提前结束只报累计时间，完成不会自动勾选关联任务。</small></details>:null}
      <section className={styles.section}><div className={styles.sectionHeading}><h2><IconBell size={21}/>接下来提醒</h2><button type="button" onClick={onNewReminder}>新建</button></div>{upcoming.length?<ul className={styles.upcoming}>{upcoming.map(v=><li key={v.id}><div><strong>{v.title}</strong><small>{stamp(v.triggerAt)}</small></div><span>{countdown(Math.max(0,(Date.parse(v.triggerAt)-clock)/1000))}</span></li>)}</ul>:<p className={styles.empty}>暂时没有待到时的提醒。</p>}</section>
      <section className={styles.section}><div className={styles.sectionHeading}><h2><IconCheck size={21}/>最近完成</h2></div>{completed.length?<ul className={styles.completedFocus}>{completed.map(v=><li key={v.id}><span className={styles.doneMark}><IconCheck size={15}/></span><div><strong>{v.title.replace(/^专注结束：/,'')}</strong><small>{stamp(v.triggerAt)}</small></div></li>)}</ul>:<div className={styles.empty}>完成一段专注，记录会出现在这里。</div>}</section>
    </aside>
  </div>;
}

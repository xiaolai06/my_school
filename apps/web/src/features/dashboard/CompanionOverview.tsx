import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import type {DeviceStatus} from '@orulink/shared';
import type {CampusOverview} from '@/features/campus/api';
import {useRobotVoice} from '@/features/devices/RobotVoice';
import {apiRequest} from '@/lib/http';
import styles from './CompanionOverview.module.css';

export function CompanionOverview({userId}:{userId?:string}) {
  const voice=useRobotVoice();
  const [campus,setCampus]=useState<CampusOverview|null>(null),[device,setDevice]=useState<DeviceStatus|null>(null),[error,setError]=useState(false),[clock,setClock]=useState(Date.now);
  useEffect(()=>{const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;const ticker=setInterval(()=>setClock(Date.now()),1000);
    const load=async()=>{if(document.hidden){timer=setTimeout(()=>void load(),15000);return;}const values=await Promise.allSettled([apiRequest<CampusOverview>('/api/v1/campus/overview',{signal:controller.signal}),apiRequest<DeviceStatus>('/api/v1/devices/status',{signal:controller.signal})]);if(controller.signal.aborted)return;
      setCampus(values[0].status==='fulfilled'?values[0].value:null);setDevice(values[1].status==='fulfilled'?values[1].value:null);setError(values.some(v=>v.status==='rejected'));timer=setTimeout(()=>void load(),15000);
    };void load();return()=>{controller.abort();clearTimeout(timer);clearInterval(ticker);};
  },[userId]);
  const focus=campus?.focus;
  const remaining=focus?Math.max(0,focus.durationMinutes*60-focus.elapsedSeconds-(focus.state==='running'?Math.max(0,Math.floor((clock-Date.parse(focus.resumedAt))/1000)):0)):0;
  const next=campus?.reminders.filter(v=>v.state==='active'&&!v.webDeliveredAt).sort((a,b)=>a.triggerAt.localeCompare(b.triggerAt))[0];
  const active=!!voice.status?.session&&(!voice.status.session.cleanupConfirmed||!['off','error'].includes(voice.status.session.phase));
  const voiceLabel=!voice.status||active&&!voice.status.session?.stateFresh?'监听状态待确认':active?'语音对话已开启':'监听未开启';
  return <section className={styles.panel} aria-label="当前陪伴与提醒"><div><small>专注计时</small><strong>{focus?`${focus.state==='paused'?'已暂停':'进行中'} · ${Math.floor(remaining/60)}分${remaining%60}秒`:campus?'还没有开始':'计时状态待确认'}</strong><span>{focus?.title??(campus?'给眼前的事留一段时间':'正在读取 / 等待重新确认')}</span><Link to="/app/campus?tab=study">{focus?'查看计时与监听':'开始学习陪伴'} →</Link></div><div><small>下一条提醒</small><strong>{next?.title??(campus?'暂无待到时提醒':'正在读取 / 待确认')}</strong><span>{next?new Date(next.triggerAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'}):'网页与机器人送达状态分别显示'}</span><Link to="/app/campus?tab=reminders">打开提醒中心 →</Link></div><div><small>桌面机器人</small><strong>{!device||device.stale||device.robot.stale||device.application.stale?'状态待确认':device.robot.state==='connected'&&device.application.state==='ready'?'机器人与应用已连接':'需要连接或启动应用'}</strong><span>{voiceLabel}</span><Link to="/app/devices?module=device">检查设备 →</Link><Link to="/app/devices?module=music">播放音乐 →</Link></div>{error?<p role="status">部分状态暂时无法读取，请进入对应页面重新检查。</p>:null}</section>;
}

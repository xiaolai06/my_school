import {useEffect,useRef,useState} from 'react';
import type {DeviceStatus} from '@orulink/shared';
import {apiRequest,ApiRequestError} from '@/lib/http';
import styles from './DevicePage.module.css';

export function RobotMotionSetup({status,disabledReason,onRefresh}:{status:DeviceStatus|null;disabledReason:string;onRefresh:()=>void}){
  const [pan,setPan]=useState(''),[tilt,setTilt]=useState(''),[confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState<number|null>(null),[uncertain,setUncertain]=useState(false);
  const intent=useRef<{body:unknown;key:string}|null>(null),lifetime=useRef(new AbortController());
  const config=status?.motion;
  useEffect(()=>{const controller=new AbortController();lifetime.current=controller;intent.current=null;setBusy(false);setError('');setSaved(null);setUncertain(false);setConfirmed(false);setPan('');setTilt('');return()=>controller.abort();},[status?.deviceSessionId]);
  useEffect(()=>{if(config?.configured&&!intent.current){setPan(String(config.panCenter??''));setTilt(String(config.tiltCenter??''));}},[config?.version,config?.panCenter,config?.tiltCenter]);
  useEffect(()=>{if(saved===null||config?.version===saved&&!config?.stale)return;const timers=[1000,2200,4000,6500].map(delay=>window.setTimeout(onRefresh,delay));return()=>timers.forEach(window.clearTimeout);},[saved,config?.version,config?.stale,onRefresh]);
  const valid=/^\d{1,3}$/.test(pan)&&/^\d{1,3}$/.test(tilt)&&[Number(pan),Number(tilt)].every(value=>value>=15&&value<=165);
  const submit=async()=>{
    if(busy||!status?.deviceSessionId)return;
    const request=intent.current??{key:'robot_motion_'+crypto.randomUUID(),body:{deviceSessionId:status.deviceSessionId,expectedVersion:config?.version??0,panCenter:Number(pan),tiltCenter:Number(tilt),confirmed:true}};
    intent.current=request;setBusy(true);setError('');const controller=lifetime.current;
    try{const value=await apiRequest<{version:number}>('/api/v1/devices/motion/settings',{method:'PUT',body:request.body,signal:controller.signal,headers:{'Idempotency-Key':request.key}});controller.signal.throwIfAborted();intent.current=null;setUncertain(false);setSaved(value.version);onRefresh();}
    catch(cause){if(!controller.signal.aborted){const lost=!(cause instanceof ApiRequestError)||cause.status===0||cause.status>=500;setUncertain(lost);if(!lost)intent.current=null;setError(cause instanceof Error?cause.message:'中心设置没有完成');onRefresh();}}
    finally{if(controller===lifetime.current)setBusy(false);}
  };
  const applied=saved!==null&&config?.version===saved&&!config.stale&&config.configured;
  return <div className={styles.motionSetup}>
    <div className={styles.setupHeading}><div><strong>基础设置</strong><small>{config?.supported===false?'当前固件没有声明运动能力。':config?.configured?`水平 ${config.panCenter}° · 俯仰 ${config.tiltCenter}°`:'设置运动中心角。'}</small></div><span data-ready={!!config?.configured&&!config.stale}>{config?.configured&&!config.stale?'已配置':'待设置'}</span></div>
    <details open={!config?.configured||uncertain}><summary>{config?.configured?'调整运动中心':'设置并启用基础动作'}</summary>
      <p>填写已校准的中心角，保存后启用动作。</p>

      <div className={styles.centerFields}><label>水平中心角（°）<input inputMode="numeric" value={pan} maxLength={3} disabled={busy||uncertain} placeholder="已校准的角度" onChange={event=>setPan(event.target.value)}/></label><label>俯仰中心角（°）<input inputMode="numeric" value={tilt} maxLength={3} disabled={busy||uncertain} placeholder="已校准的角度" onChange={event=>setTilt(event.target.value)}/></label></div>
      <label className={styles.consent}><input type="checkbox" checked={confirmed} disabled={busy||uncertain} onChange={event=>setConfirmed(event.target.checked)}/>我已确认这两个角度是当前设备的校准中心（各 15–165°）。</label>
      <button className={styles.primaryButton} disabled={busy||(!uncertain&&(!!disabledReason||!confirmed||!valid))} onClick={()=>void submit()}>{busy?'正在保存…':uncertain?'确认原设置结果':'保存并启用基础动作'}</button>
      {disabledReason&&!uncertain?<p className={styles.small}>{disabledReason}</p>:null}

    </details>
    {saved!==null?<p role="status" className={styles.small}>{applied?'中心配置已由校园应用确认，运动能力就绪。':'配置已保存，等待校园应用确认；请稍候或刷新状态。'}</p>:null}
    {error?<p className={styles.error} role="alert">{error}</p>:null}
  </div>;
}

import {useEffect,useRef,useState} from 'react';
import {commandResourcesReleased} from '@orulink/shared';
import type {DeviceCommand,DeviceStatus} from '@orulink/shared';
import {apiRequest} from '@/lib/http';
import styles from './RobotCamera.module.css';
import {useRobotPreview} from './useRobotPreview';
type Frame={jpeg?:string;observedAt?:string;sequence?:number;width?:number;height?:number;recording?:boolean;targetFps?:number;receivedFps?:number};
type SavedVideo={id:string;createdAt:string;sizeBytes:number;mimeType:string};
const terminal=new Set(['succeeded','failed','cancelled','expired']);
const settled=(value:DeviceCommand)=>terminal.has(value.state)||commandResourcesReleased(value);
export function RobotCamera({status,commands,busy,onCommand,onRefresh,prepare}:{status:DeviceStatus|null;commands:DeviceCommand[];busy:boolean;prepare?:(signal:AbortSignal)=>Promise<void>;onCommand:(value:DeviceCommand)=>void;onRefresh:()=>void}){
  const [error,setError]=useState(''),[working,setWorking]=useState(false),[finishing,setFinishing]=useState(false),[mediaReload,setMediaReload]=useState(0),[duration,setDuration]=useState(300),[fps,setFps]=useState(10),[recordDuration,setRecordDuration]=useState(30),[video,setVideo]=useState('');
  const [saved,setSaved]=useState<SavedVideo[]>([]),[mediaError,setMediaError]=useState('');
  const current=useRef<DeviceCommand|null>(null),lock=useRef(false),life=useRef(new AbortController()),dialog=useRef<HTMLDialogElement>(null),intent=useRef<{signature:string;key:string}|null>(null);
  const active=commands.find(value=>value.type==='camera.run'&&value.deviceSessionId===status?.deviceSessionId&&!settled(value));current.current=active??null;
  const ready=!!status&&!status.stale&&status.robot.state==='connected'&&status.application.state==='ready'&&status.grant.scopes.includes('robot.camera');
  const capability=(name:string)=>status?.capabilities.some(value=>value.name===name&&['advertised','verified'].includes(value.state));
  useEffect(()=>{const controller=new AbortController();life.current=controller;lock.current=false;setWorking(false);setFinishing(false);setVideo('');setError('');intent.current=null;
    const session=status?.deviceSessionId;const hide=()=>{const target=current.current;if(document.hidden&&target&&!settled(target))void cancel(target).then(onRefresh).catch(()=>{});};document.addEventListener('visibilitychange',hide);
    return()=>{controller.abort();document.removeEventListener('visibilitychange',hide);const target=current.current;if(session&&target?.deviceSessionId===session&&!settled(target))void cancel(target).catch(()=>{});};
  },[status?.deviceSessionId]);
  useEffect(()=>{if(!video)return;return()=>URL.revokeObjectURL(video);},[video]);
  const {frame,stale,error:streamError,reconnect}=useRobotPreview<Frame>(active?.state==='running'?`/api/v1/devices/camera/${active.id}/stream`:null,onRefresh);
  const recording=frame?.recording??active?.delivery.state==='pending';
  const latestCamera=commands.find(value=>value.type==='camera.run'&&value.deviceSessionId===status?.deviceSessionId);
  const commandError=latestCamera?.error?.message??(latestCamera?.delivery.state==='failed'?'设备已完成采集，但录像未能保存到网页，请查看操作记录。':'');
  const mediaRevision=commands.filter(value=>value.type==='camera.run').map(value=>`${value.id}:${value.version}`).join(',');
  useEffect(()=>{const controller=new AbortController();void apiRequest<{items:SavedVideo[]}>('/api/v1/device-media',{signal:controller.signal}).then(value=>{controller.signal.throwIfAborted();setSaved(value.items.filter(item=>item.mimeType==='video/mp4'));setMediaError('');}).catch(cause=>{if(!controller.signal.aborted)setMediaError(cause instanceof Error?cause.message:'录像列表读取失败');});return()=>controller.abort();},[mediaRevision,mediaReload]);
  useEffect(()=>{setFinishing(false);},[active?.id]);
  async function cancel(target:DeviceCommand){const controller=life.current;const latest=await apiRequest<DeviceCommand>(`/api/v1/device-commands/${target.id}`);if(settled(latest))return;const value=await apiRequest<DeviceCommand>(`/api/v1/device-commands/${target.id}/cancel`,{method:'POST',body:{expectedVersion:latest.version},headers:{'Idempotency-Key':`camera_cancel_${target.id}_${latest.version}`}});if(!controller.signal.aborted)onCommand(value);}
  async function start(record:boolean){if(lock.current||!ready||!capability('camera.run')||active)return;lock.current=true;setWorking(true);setError('');setVideo('');const controller=life.current;
    try{await prepare?.(controller.signal);controller.signal.throwIfAborted();if(document.hidden)throw new Error("页面已隐藏，本次启动已取消。");const body={deviceSessionId:status!.deviceSessionId,type:'camera.run',payload:{durationSeconds:record?recordDuration:duration,fps,record}},signature=JSON.stringify(body),request=intent.current?.signature===signature?intent.current:{signature,key:`camera_start_${crypto.randomUUID()}`};intent.current=request;
      const value=await apiRequest<DeviceCommand>('/api/v1/devices/commands',{method:'POST',body,headers:{'Idempotency-Key':request.key}});
      if(controller.signal.aborted||document.hidden){await cancel(value).catch(()=>{});return;}intent.current=null;current.current=value;onCommand(value);onRefresh();
    }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'开启摄像头失败');}finally{if(life.current===controller){lock.current=false;setWorking(false);}}
  }
  async function stop(discard=false){if(lock.current||!current.current)return;lock.current=true;setWorking(true);const target=current.current,controller=life.current;
    try{if(discard)await cancel(target);else await apiRequest(`/api/v1/devices/camera/${target.id}/finish`,{method:'POST',body:{},headers:{'Idempotency-Key':`camera_finish_${target.id}`}});if(!controller.signal.aborted){setFinishing(true);onRefresh();}}catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'停止结果待确认');}finally{if(life.current===controller){lock.current=false;setWorking(false);}}
  }
  async function openVideo(media:SavedVideo){if(lock.current)return;lock.current=true;setWorking(true);setError('');const controller=life.current;
    try{const blob=await apiRequest<Blob>(`/api/v1/device-media/${media.id}`,{binary:true,signal:controller.signal});controller.signal.throwIfAborted();if(blob.type!=='video/mp4')throw new Error('录像格式不正确');setVideo(URL.createObjectURL(blob));}catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'录像读取失败');}finally{if(life.current===controller){lock.current=false;setWorking(false);}}
  }
  const picture=<div className={styles.picture}>{frame?.jpeg?<img src={`data:image/jpeg;base64,${frame.jpeg}`} alt="机器人摄像头实时画面"/>:<p>{active?'正在等待摄像头画面…':'开启后显示实时摄像头画面'}</p>}</div>;
  const label=!active?'未开启':active.state==='unknown'?'结果待确认':active.state==='cancel_requested'?'正在停止':finishing?(recording?'正在结束并保存':'正在结束查看'):active.state!=='running'?'正在启动':stale?'等待新画面':!frame?'等待设备画面':recording?'正在录像':'正在查看';
  return <section className={styles.panel}><header><div><h2>实时摄像头与录像</h2><p>查看机器人面前的画面，或录制一段无声视频。</p></div><strong>{label}</strong></header>{streamError&&active?.state==='running'?<button onClick={reconnect}>重新连接画面</button>:null}
    <div className={styles.layout}>{picture}<div className={styles.settings}><label>实时查看时长<select disabled={!!active} value={duration} onChange={event=>setDuration(Number(event.target.value))}><option value="15">15秒</option><option value="30">30秒</option><option value="60">60秒</option><option value="300">5分钟（实时查看）</option></select></label><label>录像时长<select disabled={!!active} value={recordDuration} onChange={event=>setRecordDuration(Number(event.target.value))}><option value="15">15秒</option><option value="30">30秒</option><option value="60">60秒</option></select></label><label>设备目标帧率<select disabled={!!active} value={fps} onChange={event=>setFps(Number(event.target.value))}><option value="5">5帧／秒</option><option value="10">10帧／秒</option><option value="15">15帧／秒</option><option value="20">20帧／秒</option><option value="24">24帧／秒（SDK上限）</option></select></label><p>SDK设备目标支持1–24帧／秒，默认10帧／秒；网页最多每秒推送5张最新画面；录像最多60秒，建议先用30秒；文件过大时请缩短时长。实际速度取决于固件、连接与电脑处理速度。</p><p role="status">{frame?.jpeg ? `${frame.targetFps ? "设备确认目标 " + frame.targetFps + " 帧／秒" : "设备请求目标 " + fps + " 帧／秒（SDK未回执）"} · 已收视频 ${frame.receivedFps === undefined ? "测量中" : frame.receivedFps + " 帧／秒"} · 网页预览上限 5 帧／秒` : "设备确认后显示目标帧率与最近两秒的已收视频帧率。"}</p><div className={styles.actions}><button disabled={busy||working||!!active||!ready||!capability('camera.run')} onClick={()=>void start(false)}>实时查看</button><button disabled={busy||working||!!active||!ready||!capability('camera.record')} onClick={()=>void start(true)}>开始录像</button><button disabled={working||finishing||!active||active.state!=='running'} onClick={()=>void stop()}>{recording?'结束并保存':'结束查看'}</button><button disabled={!frame?.jpeg} onClick={()=>dialog.current?.showModal()}>放大画面</button>{active&&(recording)?<button disabled={working} onClick={()=>void stop(true)}>放弃录像</button>:null}</div></div></div>
    <small>{frame?.observedAt?`画面时间：${new Date(frame.observedAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})} · ${frame.width} × ${frame.height}`:'需要机器人连接、校园应用就绪及摄像头授权。请先关闭语音监听和人脸跟踪。'} · 未选择录像时不保存视频。离开页面或隐藏窗口会请求停止并放弃未保存录像。</small>
    {!capability('camera.run')?<p>设备尚未报告主机视频能力 recording.host.v1，请确认固件支持。</p>:!capability('camera.record')?<p>实时查看可用，保存录像还需要本机 PyAV 编码组件。</p>:null}
    {error||streamError||commandError?<p className={styles.error} role="alert">{error||streamError||commandError}</p>:null}
    <div className={styles.recordings}><h3>已保存录像</h3><button disabled={working} onClick={()=>setMediaReload(value=>value+1)}>刷新录像列表</button><p>最近30条媒体中的录像 · 保存7天 · 单条最多8 MiB</p>{saved.map(value=><button disabled={working} key={value.id} onClick={()=>void openVideo(value)}>{new Date(value.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} · 打开录像</button>)}{mediaError?<p className={styles.error} role="alert">{mediaError}</p>:null}{!saved.length&&!mediaError?<p>完成录像后可在这里回看和下载。</p>:null}{video?<><video src={video} controls playsInline/><a href={video} download="机器人录像.mp4">下载 MP4</a></>:null}</div>
    <dialog className={styles.dialog} ref={dialog}><button onClick={()=>dialog.current?.close()}>关闭大窗口</button>{picture}<p>{stale?'画面正在等待更新':'实时摄像头画面'}</p></dialog>
  </section>;
}

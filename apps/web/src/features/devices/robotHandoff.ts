import { commandResourcesReleased, type DeviceCommand, type DeviceStatus, type VoiceStatus } from '@orulink/shared';

type Read = <T>(path: string, options?: { method?: 'POST'; body?: unknown; signal?: AbortSignal; headers?: Record<string,string> }) => Promise<T>;
const done = (command: DeviceCommand) => ['succeeded','failed','cancelled','expired'].includes(command.state) || commandResourcesReleased(command);
export const handoffCommandDone = done;
const delay = (signal: AbortSignal) => new Promise<void>((resolve,reject) => {
  signal.throwIfAborted();
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort',abort); resolve(); },350);
  signal.addEventListener('abort',abort,{once:true});
});

/** Every stop must have a fresh, authoritative receipt before a new command is sent. */
export async function prepareRobotHandoff({read,initial,clientId,signal,notice,onCommand,target='camera'}:{
  read:Read; initial:DeviceStatus; clientId:string; signal:AbortSignal; notice:(value:string)=>void;
  onCommand:(value:DeviceCommand)=>void; target?:string;
}) {
  const checked = async () => {
    signal.throwIfAborted();
    const next = await read<DeviceStatus>('/api/v1/devices/status',{signal});
    if(next.stale || next.robot.stale || next.application.stale || next.robot.state!=='connected' || next.application.state!=='ready'
      || next.deviceSessionId!==initial.deviceSessionId || next.robot.connectionEpoch!==initial.robot.connectionEpoch
      || next.application.workerGeneration!==initial.application.workerGeneration || next.grant.grantId!==initial.grant.grantId
      || next.grant.grantRevision!==initial.grant.grantRevision) throw new Error('连接、应用或授权发生变化，请刷新后重新开启。');
    return next;
  };
  await checked();
  let voice = await read<VoiceStatus>('/api/v1/robot/voice',{signal});
  const activeVoice = () => !!voice.session && (!voice.session.cleanupConfirmed || !['off','error'].includes(voice.session.phase));
  if(activeVoice()&&voice.session!.ownedByClient!==clientId) throw new Error('监听由另一页面开启，请在原页面关闭监听后再切换。');
  const music = await read<{state:{state:string}}>('/api/v1/robot/music',{signal});
  if(music.state.state==='unknown') throw new Error('音乐播放结果待确认，请先到音乐页读取最新状态。');
  if(['preparing','queued','playing','stopping'].includes(music.state.state)) {
    notice('正在停止音乐，等待扬声器释放。');
    await read('/api/v1/robot/music/stop',{method:'POST',body:{},signal,headers:{'Idempotency-Key':`handoff_music_${crypto.randomUUID()}`}});
    for(;;) {
      await delay(signal);
      const latest = await read<{state:{state:string}}>('/api/v1/robot/music',{signal});
      if(['idle','stopped','completed','failed'].includes(latest.state.state)) break;
      if(latest.state.state==='unknown') throw new Error('音乐停止结果待确认，新功能尚未启动。');
    }
    // Voice music uses the current voice generation to confirm SDK stop.
    // Stop that music before closing its owning voice session.
    voice = await read<VoiceStatus>('/api/v1/robot/voice',{signal});
  }
  if(activeVoice()) {
    const previous = voice.session!;
    if(previous.ownedByClient!==clientId) throw new Error('监听会话发生变化，请在原页面关闭后再切换。');
    notice('正在关闭监听，等待麦克风释放；专注计时继续。');
    await read('/api/v1/robot/voice/stop',{method:'POST',body:{sessionId:previous.id,clientId},signal,headers:{'Idempotency-Key':`handoff_voice_${previous.id}`}});
    while(activeVoice()) {
      await delay(signal); voice = await read<VoiceStatus>('/api/v1/robot/voice',{signal});
      if(voice.session && (voice.session.id!==previous.id || voice.session.ownedByClient!==clientId)) throw new Error('监听会话发生变化，请先核对当前监听。');
    }
  }
  const list = await read<{items:DeviceCommand[]}>('/api/v1/device-commands',{signal});
  for(const prior of list.items.filter(v=>v.deviceSessionId===initial.deviceSessionId && !done(v))) {
    let value = await read<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(prior.id)}`,{signal});
    if(done(value)) continue;
    if(value.state==='unknown') throw new Error('设备仍有结果未知的操作，请先确认资源已释放。');
    if(value.type==='camera.run' && value.delivery.state==='pending') throw new Error('正在录像，请先结束并保存录像，再开启其他功能。');
    if(!['face_tracking.run','camera.run','behavior.play','motion.play','expression.set'].includes(value.type)) throw new Error('设备正在采集或播放，请先结束当前任务。');
    notice('正在停止上一项设备操作，等待释放确认。');
    if(value.state!=='cancel_requested')value = await read<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(value.id)}/cancel`,{
      method:'POST',body:{expectedVersion:value.version},signal,headers:{'Idempotency-Key':`handoff_stop_${value.id}_${value.version}`},
    });
    onCommand(value);
    while(!done(value)) {
      if(value.state==='unknown') throw new Error('停止结果待确认，新功能尚未启动。');
      await delay(signal); value = await read<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(value.id)}`,{signal}); onCommand(value);
    }
  }
  await checked();
  // A restarted listener must not race with a new camera or microphone command.
  voice = await read<VoiceStatus>('/api/v1/robot/voice',{signal});
  if(activeVoice()) throw new Error('监听重新开启了，请关闭后再切换。');
  notice(`设备已释放，正在开启${target}。`);
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { DeviceStatus, DeviceCommand, RobotCommandInput } from '@orulink/shared';
import {commandResourcesReleased,robotExpressionScenes} from '@orulink/shared';
import { apiRequest, ApiRequestError } from '@/lib/http';
import { useAuth } from '@/features/auth/auth-context';
import styles from './DevicePage.module.css';
import { RobotVoiceSettings, useRobotVoice } from './RobotVoice';
import { assistantApi } from '@/features/assistant/api';
import { WorkspaceNavigation } from '@/components/WorkspaceNavigation';
import { IconRobot, IconCheck, IconSettings, IconMic, IconEye, IconFolder, IconJournal } from '@/components/Icons';
import { DeviceBinding } from './DeviceBinding';
import { useRobotControls, activeCommandStates, interruptibleCommand } from './useRobotControls';
import { RobotMediaPanel, type PhotoSelection } from './RobotMediaPanel';
import {RobotMotionSetup} from './RobotMotionSetup';
import { RobotExpressionPreview } from './RobotExpressionPreview';
import {RobotFaceTracking} from './RobotFaceTracking';
import {RobotInteractionPresets} from './RobotInteractionPresets';
import {RobotCamera} from './RobotCamera';
import {RobotMusic} from './RobotMusic';
import {prepareRobotHandoff} from './robotHandoff';
import {RobotReadiness} from './RobotReadiness';
import {voicePhaseLabel} from './voicePresentation';

interface Card { id: string; text: string; preset: string; createdAt: string }
interface Plan { intent: string; text?: string; explanation: string; requiresConfirmation: boolean }
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: { results: { [key: number]: { [key: number]: { transcript: string } } } }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null; start(): void; abort(): void;
}
const stateNames: Record<string, string> = { queued: '等待投递', accepted: '已受理', running: '执行中', succeeded: '完成', failed: '失败', unknown: '结果未知（不会自动重做）', cancel_requested: '停止待确认', cancelled: '已确认取消', expired: '已过期' };
// A completed firmware job does not include measured servo-position feedback.
const commandStateLabel = (value: DeviceCommand) => commandResourcesReleased(value) ? '先前结果未知 · 占用已释放' : value.type === 'motion.play' && value.state === 'succeeded'
  ? 'SDK 任务已完成，实际转动未确认'
  : stateNames[value.state] ?? '待确认';
const connectionNames: Record<string,string> = { connected:'已连接', disconnected:'未连接', connecting:'连接中', reconnecting:'重新连接中', discovering:'搜索设备中', idle:'待连接', ready:'已就绪', stopped:'未启动', not_running:'未启动', starting:'启动中', stopping:'停止中', draining:'正在释放', running:'运行中', none:'未授权', not_authorized:'未授权', authorized:'已授权', active:'已授权', granted:'已授权', revoked:'已撤销', expired:'已过期', unavailable:'不可用', incompatible:'版本不兼容', failed:'启动失败', error:'需要检查', unknown:'待确认' };
const connectionLabel=(state:string)=>connectionNames[state]??'待确认';
const write = <T,>(path: string, body: unknown, method: 'POST' | 'DELETE' = 'POST') => apiRequest<T>(path, { method, body, headers: { 'Idempotency-Key': `robot_${crypto.randomUUID()}` } });
const basicActions = [
  { label: '开心互动', hint: '官方开心行为 · 一次', type: 'behavior.play', scope: 'robot.behavior', payload: { preset: 'happy', repeat: 1 } },
  { label: '向左看', hint: '按选定幅度向左转动', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'look_left', repeat: 1 } },
  { label: '向右看', hint: '按选定幅度向右转动', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'look_right', repeat: 1 } },
  { label: '抬头', hint: '按选定幅度俯仰；实际方向请观察设备', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'look_up', repeat: 1 } },
  { label: '低头', hint: '按选定幅度俯仰；实际方向请观察设备', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'look_down', repeat: 1 } },
  { label: '左右摇摆', hint: '摇摆一次后回正', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'sway', repeat: 1 } },
  { label: '轻轻点头', hint: '点头一次后回正', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'nod', repeat: 1 } },
  { label: '回到正中', hint: '恢复已设定的正中位置', type: 'motion.play', scope: 'robot.behavior', payload: { preset: 'center', repeat: 1 } },
] as const;
const expressions = robotExpressionScenes;

export function DevicePage() {
  const { user } = useAuth();
  const navigate=useNavigate(),voice=useRobotVoice();
  const [searchParams, setSearchParams] = useSearchParams();
  const modules = [{id:'device',label:'设备管理',icon:IconSettings},{id:'voice',label:'语音对话',icon:IconMic},{id:'music',label:'音乐与音效',icon:IconJournal},{id:'motion',label:'动作与表情',icon:IconEye},{id:'tracking',label:'人脸跟踪',icon:IconEye},{id:'camera',label:'实时摄像头',icon:IconEye},{id:'media',label:'照片与录音',icon:IconFolder},{id:'records',label:'操作记录',icon:IconJournal}];
  const activeModule = modules.some(value => value.id === searchParams.get('module')) ? searchParams.get('module')! : 'device';
  const selectModule = (id: string) => { if(activeModule==='camera'&&id!==activeModule && commands.some(v=>v.deviceSessionId===status?.deviceSessionId&&v.type==='camera.run'&&v.delivery.state==='pending'&&activeCommandStates.has(v.state)&&!commandResourcesReleased(v))){setActionNotice('请先结束并保存录像，再切换功能。');return;} setSearchParams(previous => { const next = new URLSearchParams(previous); next.set('module', id); return next; }, {replace:true}); };
  const assistantRequest=useRef<{signature:string;conversationId:string|null;key:string}|null>(null);
  const commandRequest=useRef<{signature:string;key:string}|null>(null);
  const transcriptionRequest=useRef<{mediaId:string;key:string}|null>(null);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [commands, setCommands] = useState<DeviceCommand[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [text, setText] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const [listening, setListening] = useState(false);
  const [photoSelection, setPhotoSelection] = useState<PhotoSelection>(null);
  const [bindingOpen, setBindingOpen] = useState(true);
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [motionAmplitude,setMotionAmplitude]=useState<'gentle'|'normal'|'wide'>('normal');
  const [voiceConsent, setVoiceConsent] = useState(false);
  const recognition = useRef<Recognition | null>(null);
  const alive = useRef(true);
  const actionLock = useRef(false);
  const lifetime = useRef(new AbortController());
  const cardText = useRef<HTMLInputElement>(null);
  const photoPanel = useRef<HTMLDivElement>(null);
  const bindingCompleted = useRef(false);
  const refreshNow = useRef<() => void>(() => {});
  const refreshDevice = useCallback(() => refreshNow.current(), []);
  const mergeCommand = useCallback((value: DeviceCommand) => setCommands(previous => {
    const prior = previous.find(item => item.id === value.id);
    if (prior && prior.version > value.version) return previous;
    return [value, ...previous.filter(item => item.id !== value.id)].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,30);
  }), []);
  const controls = useRobotControls({ userId: user?.id, status, commands, onCommand: mergeCommand, onRefresh: refreshDevice });

  useEffect(() => {
    alive.current = true;
    lifetime.current = new AbortController();
    actionLock.current = false; setBusy(false);
    bindingCompleted.current = false;
    let cancelled = false, polling = false, repoll = false; let timer: number | undefined;
    const controller = new AbortController();
    setStatus(null); setCommands([]); setCards([]); setPlan(null); setText(''); setPollError(null); setError(null); setActionNotice(''); setPhotoSelection(null); setBindingOpen(true); setShowAllRecords(false); commandRequest.current=null; transcriptionRequest.current=null;
    const poll = async () => {
      if (cancelled) return;
      if (polling) { repoll = true; return; }
      polling = true; window.clearTimeout(timer);
      const startedAt = Date.now();
      try {
        const options = { signal: controller.signal };
        const result = await Promise.all([
          apiRequest<DeviceStatus>('/api/v1/devices/status', options),
          apiRequest<{ items: DeviceCommand[] }>('/api/v1/device-commands', options),
          apiRequest<{ items: Card[] }>('/api/v1/robot-presentations', options),
        ]);
        if (!cancelled) {
          setPollError(null); setStatus(result[0]);
          setCommands(previous => {
            const incoming = new Map(result[1].items.map(value => [value.id, value]));
            for (const value of previous) {
              const newer = incoming.get(value.id);
              if ((newer && value.version > newer.version) || (!newer && Date.parse(value.createdAt) >= startedAt)) incoming.set(value.id, value);
            }
            return [...incoming.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,30);
          });
          setCards(result[2].items.filter(c => typeof c.text === 'string'));
        }
      } catch (cause) { if (!cancelled) setPollError(cause instanceof Error ? cause.message : '设备状态读取失败'); }
      finally { polling = false; if (!cancelled) { const delay = repoll ? 0 : document.hidden ? 15000 : 6000; repoll = false; timer = window.setTimeout(() => void poll(), delay); } }
    };
    refreshNow.current = () => { void poll(); };
    void poll();
    return () => { cancelled = true; refreshNow.current = () => {}; alive.current = false; controller.abort(); lifetime.current.abort(); window.clearTimeout(timer); recognition.current?.abort(); };
  }, [user?.id]);

  const capabilityFor: Record<string, string> = { 'robot.camera': 'camera.capture', 'robot.microphone': 'microphone.record', 'robot.audio': 'audio.play', 'robot.presentation': 'presentation.set', 'robot.behavior': 'behavior.play' };
  const [handoffBusy,setHandoffBusy]=useState(false);
  const handoffLock=useRef(false);
  const prepare = async (signal:AbortSignal,target:string) => {
    if(handoffLock.current)throw new Error('正在切换设备功能，请稍候。');
    if(!status || controls.needsConfirmation || commandRequest.current)throw new Error('请先确认原操作的提交结果。');
    handoffLock.current=true;setHandoffBusy(true);
    try { await prepareRobotHandoff({read:apiRequest,initial:status,clientId:voice.clientId,signal:AbortSignal.any([signal,lifetime.current.signal,AbortSignal.timeout(15000)]),notice:setActionNotice,onCommand:mergeCommand,target}); }
    catch(cause){throw new Error(cause instanceof Error&&cause.name==='TimeoutError'?'15秒内未收到释放确认，新功能尚未启动。请检查连接和操作记录。':cause instanceof Error?cause.message:'切换未完成，请确认设备状态。');}
    finally{handoffLock.current=false;if(alive.current){setHandoffBusy(false);refreshDevice();}}
  };
  const voiceActive=!!voice.status?.session&&(!voice.status.session.cleanupConfirmed||!['off','error'].includes(voice.status.session.phase));
  const pendingCommands = commands.filter(value => activeCommandStates.has(value.state) && !commandResourcesReleased(value) && value.deviceSessionId === status?.deviceSessionId);
  const uncertainCommand = commands.some(value => value.state === 'unknown' && !commandResourcesReleased(value) && value.deviceSessionId === status?.deviceSessionId);
  const manualActive = pendingCommands.length > 0;
  const voiceUnknown = !!voice.status?.session && !voice.status.session.stateFresh && !voice.status.session.cleanupConfirmed;
  const voicePhase = voice.status?.session?.phase;
  const voiceLabel = !voice.status ? '正在读取' : voice.status.session ? voicePhaseLabel(voice.status.session) : '监听未开启';
  const unavailableReason = (scope: string, capability = capabilityFor[scope], allowSwitch = false) => {
    if(handoffBusy)return '正在切换功能，等待设备释放。';
    if (voiceActive&&(!allowSwitch||voice.status?.session?.ownedByClient!==voice.clientId)) return '请在开启监听的页面关闭语音，等待机器人释放';
    if (commandRequest.current && !busy) return '上一提交结果待确认，请先确认原操作';
    if (controls.needsConfirmation) return '请先确认原动作的发送结果';
    if (uncertainCommand) return '上一操作结果待确认，请重启校园应用检查释放；旧录音或录像需重新连接设备';
    if ((manualActive && (!allowSwitch || pendingCommands.some(value => !interruptibleCommand(value)&&!['face_tracking.run','camera.run'].includes(value.type)&&!voiceActive || value.type==='camera.run'&&value.delivery.state==='pending'))) || (controls.busy && !allowSwitch)) return '等待当前操作完成，或请求停止';
    if (!status || pollError) return '设备状态暂未确认，请刷新状态';
    if (status.connector.stale || status.connector.state !== 'ready') return '请先启动本机机器人连接服务';
    if (status.runtime.stale || status.runtime.state !== 'ready') return '官方运行服务尚未就绪';
    if (status.robot.stale || status.robot.state !== 'connected') return '机器人连接尚未确认，请检查设备绑定';
    if (status.application.stale || status.application.state !== 'ready') return '等待校园应用就绪，请查看应用状态';
    if (status.stale) return '设备状态已过期，请刷新后再操作';
    if (!status.grant.scopes.includes(scope)) return '本账号尚未获得此功能授权';
    if (!status.capabilities.some(c => c.name === capability && ['advertised', 'verified'].includes(c.state))) return capability === 'motion.play' ? status.motion?.supported===false?'固件未声明运动能力':status.motion?.supported===true&&!status.motion.configured?'请在下方设置运动中心':'运动状态待确认，请更新并启动连接服务及校园应用' : '设备尚未声明此功能可用';
    return '';
  };
  const chooseControl = async (control:Parameters<typeof controls.choose>[0]) => {
    if(handoffBusy)return;
    if(voiceActive||pendingCommands.some(value=>!interruptibleCommand(value))){try{await prepare(lifetime.current.signal,control.label);}catch(cause){setError(cause instanceof Error?cause.message:'设备释放待确认');return;}}
    controls.choose(control);
  };
  const can = (scope: string, capability?: string, allowSwitch = false) => !unavailableReason(scope, capability, allowSwitch);
  const act = async (action: () => Promise<unknown>) => {
    if (actionLock.current) return;
    const controller = lifetime.current;
    actionLock.current = true;
    setBusy(true); setError(null);
    try { await action(); }
    catch (cause) { if (alive.current && controller === lifetime.current && !controller.signal.aborted) { setError(cause instanceof Error ? cause.message : '操作失败'); refreshDevice(); } }
    finally { if (controller === lifetime.current) { actionLock.current = false; if (alive.current) setBusy(false); } }
  };
  const command = async (type: RobotCommandInput['type'], payload: unknown, label?: string) => {
    if (!status?.deviceSessionId) throw new Error('设备连接尚未确认');
    const body = { deviceSessionId: status.deviceSessionId, type, payload }, signature = JSON.stringify(body);
    const request = commandRequest.current?.signature === signature ? commandRequest.current : { signature, key: `robot_control_${crypto.randomUUID()}` };
    commandRequest.current = request;
    const controller = lifetime.current;
    const created = await apiRequest<DeviceCommand>('/api/v1/devices/commands', { method:'POST', body, signal:controller.signal, headers:{'Idempotency-Key':request.key} });
    controller.signal.throwIfAborted();
    commandRequest.current = null;
    if (alive.current) mergeCommand(created);
    if (alive.current && label) setActionNotice(`${label}：${stateNames[created.state] ?? created.state}。`);
    refreshDevice();
    return created;
  };
  const showCard = async (value: string) => {
    if (!status?.deviceSessionId) throw new Error('设备连接尚未确认');
    const response = await write<{ card: Card; command: DeviceCommand }>('/api/v1/robot-presentations', { deviceSessionId: status.deviceSessionId, text: value, preset: 'idle' });
    if (alive.current) { setCards(prev => [response.card, ...prev]); setCommands(prev => [response.command, ...prev]); }
  };
  const sendToAssistant=async()=>{
    const profileId=voice.status?.settings.profileId??'default',signature=JSON.stringify([text,profileId]);
    if(!assistantRequest.current||assistantRequest.current.signature!==signature)assistantRequest.current={signature,conversationId:null,key:`robot_message_${crypto.randomUUID()}`};
    const request=assistantRequest.current;
    const signal=lifetime.current.signal;
    if(!request.conversationId)request.conversationId=(await assistantApi.createConversation(signal)).id;
    signal.throwIfAborted();
    await assistantApi.send(request.conversationId,text,request.key,profileId,signal);
    if(alive.current)navigate(`/app/assistant?conversation=${encodeURIComponent(request.conversationId)}`);
  };
  const preview = (mediaId: string | null) => {
    if (mediaId) selectModule('media');
    setPhotoSelection(mediaId ? { mediaId, requestId: crypto.randomUUID() } : null);
    if (mediaId) window.requestAnimationFrame(() => {
      if (!alive.current || photoPanel.current?.hidden) return;
      photoPanel.current?.querySelector('[data-robot-photo-preview]')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    });
  };
  const transcribeRecording = async (mediaId: string) => {
    const request = transcriptionRequest.current?.mediaId===mediaId ? transcriptionRequest.current : { mediaId, key:'robot_asr_'+crypto.randomUUID() };
    transcriptionRequest.current=request; const controller=lifetime.current;
    try {
      const response=await apiRequest<{text:string}>('/api/v1/robot/transcriptions',{method:'POST',body:{mediaId,consent:true},headers:{'Idempotency-Key':request.key},signal:controller.signal,timeoutMs:50000});
      controller.signal.throwIfAborted();transcriptionRequest.current=null;if(alive.current){setText(response.text);setPlan(null);}
    } catch (cause) {
      if(!controller.signal.aborted&&cause instanceof ApiRequestError&&cause.status!==0&&cause.code!=='INTERNAL_ERROR')transcriptionRequest.current=null;
      throw cause;
    }
  };
  const listen = () => {
    if (!voiceConsent) { setError('请先同意使用浏览器语音识别。'); return; }
    // SAFETY: Web Speech is an optional vendor API absent from lib.dom; the constructor is checked before use.
    const browser = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Constructor = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (typeof Constructor !== 'function') { setError('此浏览器不支持语音识别，请使用文字或下方机器人录音。'); return; }
    const value = new Constructor(); recognition.current = value; value.lang = 'zh-CN'; value.continuous = false; value.interimResults = false;
    value.onresult = event => { if (alive.current) { setText(event.results[0]?.[0]?.transcript ?? ''); setPlan(null); } };
    value.onerror = event => { if (alive.current) setError(`浏览器语音识别不可用：${event.error}`); };
    value.onend = () => { if (alive.current) setListening(false); };
    try { value.start(); setListening(true); } catch { setError('无法启动浏览器语音识别'); }
  };

  const connected = !!status && !pollError && !status.robot.stale && status.robot.state === 'connected';
  const deviceReady = connected && !status?.stale && status?.application.state === 'ready' && !!status?.grant.scopes.length;
  useEffect(() => { if (deviceReady && !bindingCompleted.current) { bindingCompleted.current = true; setBindingOpen(false); } }, [deviceReady]);
  const controlCommand = commands.find(value => value.id === controls.commandId);
  const feedbackCommand = pendingCommands[0] ?? commands.find(value => value.deviceSessionId === status?.deviceSessionId && value.state === 'unknown' && !commandResourcesReleased(value)) ?? commands.find(value => value.deviceSessionId === status?.deviceSessionId);
  const actionName = (value: DeviceCommand) => value.actionLabel ?? ({ 'camera.capture':'机器人拍照', 'microphone.record':'短录音', 'behavior.play':'开心互动', 'motion.play':'基础动作', 'expression.set':'屏幕表情', 'presentation.set':'发布信息卡', 'audio.play':'声音回放' }[value.type] ?? '机器人操作');
  const feedback = controls.notice || (voiceActive ? voiceLabel : feedbackCommand ? `${actionName(feedbackCommand)} · ${commandStateLabel(feedbackCommand)}` : deviceReady ? '机器人已准备好，选一个动作开始互动吧。' : '完成连接、应用启动和账号授权后，就可以开始互动。');
  const stopControlAvailable = controls.busy || pendingCommands.some(interruptibleCommand);

  return <div className={styles.page} data-device-workspace>
    <header className={styles.pageHeader}><WorkspaceNavigation/><div className={styles.titleIcon}><IconRobot size={27}/></div><div className={styles.titleCopy}><h1>机器人控制</h1><p>连接你的机器人，管理互动与语音对话。</p></div><span className={styles.modeBadge}>{!status?'读取状态中':status.mode==='simulated'?'模拟模式':'真实模式'}</span></header>
    <section className={styles.robotOverview} aria-label="桌面机器人状态与反馈">
      <div className={styles.overviewTop}>
        <div className={styles.robotAvatar} data-ready={connected} aria-hidden="true"><IconRobot size={60}/><span/></div>
        <div className={styles.overviewCopy}><span className={styles.overviewEyebrow}>你的桌面校园伙伴</span><h2>{connected ? '机器人已连接' : status && !pollError && !status.robot.stale ? '等待机器人连接' : '正在确认机器人状态'}</h2><p>{status?.observedAt && !pollError ? `状态更新于 ${new Date(status.observedAt).toLocaleTimeString('zh-CN')}${status.robot.stale ? '，需要重新确认' : ''}` : '正在获取本机设备状态'}</p></div>
        <button className={styles.refreshButton} onClick={refreshDevice}>刷新状态</button>
      </div>
      <section className={styles.statusStrip} aria-label="机器人连接状态">
      <div><span>机器人</span><strong data-ready={!!status&&!pollError&&!status.robot.stale&&status.robot.state==='connected'}>{!status?'正在读取':pollError||status.robot.stale?'待确认连接':connectionLabel(status.robot.state)}</strong></div>
      <div><span>校园应用</span><strong data-ready={!!status&&!pollError&&!status.application.stale&&status.application.state==='ready'}>{!status?'正在读取':pollError||status.application.stale?'待确认状态':connectionLabel(status.application.state)}</strong></div>
      <div><span>账号权限</span><strong data-ready={!!status&&!pollError&&!status.robot.stale&&!!status.grant.scopes.length}>{!status?'正在读取':pollError||status.robot.stale?'待确认权限':status.grant.scopes.length?'已授权':'未授权'}</strong></div>
      <div><span>语音对话</span><strong data-ready={voiceActive&&!voiceUnknown&&voicePhase!=='stopping'&&voicePhase!=='error'}>{voiceLabel}</strong></div>
      </section>
      <div className={styles.telemetryStrip} aria-label="设备信息与电池状态">
        <div><span>电池电量</span><strong>{status?.telemetry?.battery.percent!=null?`${status.telemetry.battery.percent}%${pollError||status.telemetry.battery.stale?' · 待更新':''}`:'未上报'}</strong><small>{status?.telemetry?.battery.percent!=null?'设备上报值':'当前固件未提供电量数据'}</small></div>
        <div><span>供电状态</span><strong>{status?.telemetry?.battery.charging==null?'未上报':pollError||status.telemetry.battery.stale?'待更新':status.telemetry.battery.charging?'正在充电':'未充电'}</strong><small>{status?.telemetry?.battery.voltageMv!=null?`${(status.telemetry.battery.voltageMv/1000).toFixed(2)} V${pollError||status.telemetry.battery.stale?' · 待更新':''}`:'等待设备提供充电状态'}</small></div>
        <div><span>设备型号</span><strong>{status?.telemetry?.model||'待确认'}</strong><small>来自机器人 SDK 信息</small></div>
        <div><span>固件版本</span><strong>{status?.telemetry?.firmware||'未上报'}</strong><small>{status?.application.sdkVersion?`SDK ${status.application.sdkVersion}`:'等待应用连接'}</small></div>
      </div>
      <div className={styles.robotFeedback} data-busy={controls.busy || manualActive || voiceActive}><span aria-hidden="true"/><div><small>{controls.busy ? '动作切换中' : voiceActive ? '正在和你对话' : feedbackCommand ? '设备反馈' : '现在可以做什么'}</small><p role="status" aria-live="polite" aria-atomic="true">{feedback}</p></div></div>
    </section>
    {status?.mode === 'simulated' ? <div className={styles.warning}>当前为模拟模式，照片、录音和动作反馈均为模拟结果。</div> : null}
    {!pollError && status?.lastError ? <p className={styles.warning} role="status">{status.lastError.message}</p> : null}
    {error || pollError ? <p className={styles.error} role="alert">{error || pollError}</p> : null}
    <nav className={styles.moduleNavigation} aria-label="机器人功能" data-module-tabs="filled">{modules.map(value => <button type="button" key={value.id} aria-pressed={activeModule===value.id} onClick={()=>selectModule(value.id)}><value.icon size={18}/><span>{value.label}</span></button>)}</nav>
    <RobotReadiness status={status} error={pollError} onRefresh={refreshDevice} onManage={()=>{setBindingOpen(true);selectModule('device');}}/>
    {actionNotice?<p role="status" className={styles.info}>{actionNotice}</p>:null}
    {activeModule==='music'?<RobotMusic key={user?.id} status={status} onRefresh={refreshDevice}/>:null}
    {activeModule==='tracking'?<RobotFaceTracking key={user?.id} status={status} commands={commands} busy={busy||controls.busy||handoffBusy||controls.needsConfirmation||uncertainCommand} prepare={signal=>prepare(signal,'人脸跟踪')} onCommand={mergeCommand} onRefresh={refreshDevice}/>:null}
    {activeModule==='camera'?<RobotCamera key={user?.id} status={status} commands={commands} busy={busy||controls.busy||handoffBusy||controls.needsConfirmation||uncertainCommand} prepare={signal=>prepare(signal,'摄像头')} onCommand={mergeCommand} onRefresh={refreshDevice}/>:null}
    {activeModule==='motion'?<RobotInteractionPresets status={status} onRefresh={refreshDevice}/>:null}
    <div hidden={activeModule !== 'device'}><details className={`${styles.panel} ${styles.bindingDisclosure}`} open={bindingOpen} onToggle={event => setBindingOpen(event.currentTarget.open)}><summary><div><strong>设备绑定与账号管理</strong><small>{deviceReady ? '连接和授权已完成，需要时展开管理' : '连接机器人、授权账号、启动校园应用'}</small></div><span>{bindingOpen ? '收起' : '展开'}</span></summary><DeviceBinding status={status} stateFresh={!pollError} hardwareBusy={voiceActive||manualActive||busy||controls.busy} onRefresh={refreshDevice}/></details></div>
    <div className={styles.dashboard}>
      <div className={styles.motionWorkspace} hidden={activeModule !== 'motion'}>
    <section className={`${styles.panel} ${styles.motionPanel}`}><div className={styles.panelHeading}><h2>动作</h2></div><label className={styles.amplitudeControl}>转动幅度<select value={motionAmplitude} onChange={event=>setMotionAmplitude(event.target.value as typeof motionAmplitude)}><option value="gentle">轻柔 · 水平10° / 俯仰8°</option><option value="normal">明显 · 水平30° / 俯仰15°</option><option value="wide">大幅 · 水平45° / 俯仰20°</option></select></label><p className={styles.small}>相对已确认中心角转动，接近15°—165°边界会自动收窄。大幅转向使用更长的平滑过渡。对话时的动作幅度在「唤醒与对话」中单独选择。</p>
      {voiceActive ? <div className={styles.info}><p>选择手动动作或表情会先关闭本页面开启的监听，确认资源释放后再执行；专注计时继续。回答中的自动互动在「语音对话 → 陪伴互动」选择。</p><div className={styles.buttons}><button type="button" onClick={() => selectModule('voice')}>查看语音互动设置</button>{voice.status?.session?.ownedByClient===voice.clientId ? <button type="button" disabled={voice.busy||voicePhase==='stopping'} onClick={() => void voice.act('stop')}>{voicePhase==='stopping'?'正在关闭监听…':'关闭监听，恢复手动控制'}</button> : null}</div></div> : null}
      <div className={styles.motionActions}>{basicActions.map(value => <button key={value.label} aria-pressed={controls.selected === value.label} disabled={busy || !can(value.scope, value.type, true)} title={unavailableReason(value.scope, value.type, true) || value.hint} onClick={() => void chooseControl({ type: value.type, payload: {...value.payload,...(value.type==='motion.play'?{amplitude:motionAmplitude}:{})}, label: value.label })}><span className={styles.motionMark} aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{value.label === '向左看' ? <path d="m10 6-6 6 6 6M4 12h16"/> : value.label === '向右看' ? <path d="m14 6 6 6-6 6M4 12h16"/> : value.label === '左右摇摆' ? <path d="m7 7-5 5 5 5m10-10 5 5-5 5M2 12h20"/> : (value.label === '轻轻点头' || value.label === '抬头' || value.label === '低头') ? <path d="m7 7 5-5 5 5M12 2v20m-5-5 5 5 5-5"/> : value.label === '回到正中' ? <><circle cx="12" cy="12" r="5"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></> : <><path d="M5 12a7 7 0 0 0 14 0M8 8h.01M16 8h.01"/><circle cx="12" cy="12" r="10"/></>}</svg></span><strong>{value.label}</strong><span className={styles.controlSelected} aria-hidden="true"><IconCheck size={12}/></span></button>)}</div>
      <div className={styles.controlFeedback}>{controls.notice ? <p>{controls.notice}</p> : controlCommand ? <p>{actionName(controlCommand)}：{commandStateLabel(controlCommand)}{controlCommand.state === 'succeeded' ? '，可以继续选择动作。' : '。'}</p> : <p>选择一个动作开始互动。</p>}</div>
      {controls.error || (!controls.busy && controlCommand?.error) ? <p className={styles.error} role="alert">{controls.error || controlCommand?.error?.message}</p> : null}
      <div className={styles.stopActions}><button disabled={busy || voiceActive || controls.needsConfirmation || !stopControlAvailable} onClick={controls.stop}>停止当前动作</button>{controls.needsConfirmation ? <button disabled={controls.busy} onClick={() => void controls.confirm()}>确认原动作结果</button> : null}</div>
      <RobotMotionSetup key={`${user?.id}:${status?.deviceSessionId}`} status={status} disabledReason={voiceActive?'请先关闭监听':manualActive||busy||controls.busy||controls.needsConfirmation||uncertainCommand||!!commandRequest.current?'请先结束当前操作并确认结果':!status?.management?.canGrant?'仅本机设备管理员可保存运动中心':!status?.motion?'更新连接服务与校园应用后可在此设置':status.motion.supported!==true?'等待固件确认运动能力':!deviceReady?'请先完成设备连接、应用启动和账号授权':''} onRefresh={refreshDevice}/>
      </section><section className={`${styles.panel} ${styles.expressionPanel}`}><div className={styles.panelHeading}><span className={styles.expressionHeadingIcon} aria-hidden="true"><IconEye size={20}/></span><h2>屏幕表情</h2></div><div className={styles.expressionActions} aria-label="屏幕表情">{expressions.map(value => <button key={value.id} data-expression={value.id} aria-pressed={controls.selected === value.label} disabled={busy || !can('robot.presentation', 'expression.set', true)} title={unavailableReason('robot.presentation', 'expression.set', true)||value.hint} onClick={() => void chooseControl({ type: 'expression.set', payload: { preset: value.id }, label: value.label })}><span className={styles.expressionPreview}><RobotExpressionPreview preset={value.id}/></span><strong>{value.label}</strong><span className={styles.expressionSelected} aria-hidden="true"><IconCheck size={13}/></span></button>)}</div>

    </section>
      </div>
      <aside className={styles.voiceColumn} hidden={activeModule !== 'voice'} aria-label="机器人语音对话设置"><RobotVoiceSettings key={user?.id} deviceSessionId={status?.deviceSessionId ?? null} deviceBusy={busy||controls.busy||handoffBusy||controls.needsConfirmation||uncertainCommand||!!commandRequest.current} prepare={signal=>prepare(signal,'语音监听')} onOpenDevice={() => { setBindingOpen(true); selectModule('device'); }}/></aside>
    </div>
    <div className={styles.lowerDashboard}>
    <div ref={photoPanel} className={styles.photoAnchor} hidden={activeModule !== 'media'}><RobotMediaPanel commands={commands} selection={photoSelection} userId={user?.id} cameraReason={busy ? '正在提交操作，请稍候' : unavailableReason('robot.camera')} microphoneReason={busy ? '正在提交操作，请稍候' : unavailableReason('robot.microphone')} onCapture={() => void act(() => command('camera.capture', {}, '拍照'))} onRecord={() => void act(() => command('microphone.record', { durationSeconds: 3 }, '短录音'))} onSelect={preview}/>
      {pendingCommands.some(value => !interruptibleCommand(value)) ? <div className={styles.stopActions}><button disabled={busy || controls.busy} onClick={() => void act(async () => { for (const value of pendingCommands.filter(item => !interruptibleCommand(item))) { const latest = await apiRequest<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(value.id)}`, { signal: lifetime.current.signal }); if (activeCommandStates.has(latest.state)) mergeCommand(await write<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(value.id)}/cancel`, { expectedVersion: latest.version })); } setActionNotice('已请求停止采集或回放，正在等待设备确认。'); refreshDevice(); })}>请求停止采集或回放</button></div> : null}{commandRequest.current && !busy ? <div className={styles.stopActions}><button disabled={controls.busy} onClick={() => void act(async () => { const request = commandRequest.current; if (!request) return; const controller = lifetime.current; const value = await apiRequest<DeviceCommand>('/api/v1/devices/commands', { method:'POST', body:JSON.parse(request.signature), signal:controller.signal, headers:{'Idempotency-Key':request.key} }); controller.signal.throwIfAborted(); commandRequest.current = null; mergeCommand(value); refreshDevice(); setActionNotice('已取得原操作记录，请查看当前状态。'); })}>确认原操作结果</button></div> : null}
    </div>
    <section className={styles.panel} hidden={activeModule !== 'media'}><div className={styles.panelHeading}><h2>文字与语音指令</h2><span>先核对，再执行</span></div><p className={styles.sectionHint}>告诉机器人你想做什么，也可以发送给拾光助手继续处理。</p>
      <label>你的指令<textarea value={text} onChange={e => { setText(e.target.value); setPlan(null); }} maxLength={1000} placeholder="帮我截个图吧 / 显示：下午三点去图书馆" /></label>
      <div className={styles.buttons}><button disabled={busy || !text.trim()} onClick={() => void act(async () => { const response = await write<Plan>('/api/v1/robot/utterances', { text }); if (alive.current) setPlan(response); })}>预览操作</button>
      <button disabled={busy || voiceActive || !text.trim() || !voice.status?.readiness.agent.ready} onClick={()=>void act(sendToAssistant)}>发送给 AI 助手</button></div>
      <p className={styles.small}>机器人录音转写后可在上方纠正，再发送给已有助手；助手的回答、来源和操作草稿在完整对话中查看。</p>
      {plan ? <div className={styles.notice}><p>{plan.explanation}</p>{plan.requiresConfirmation ? <button disabled={busy || !can(plan.intent === 'camera.capture' ? 'robot.camera' : 'robot.presentation')} onClick={() => void act(async () => { if (plan.intent === 'camera.capture') await command('camera.capture', {}); else if (plan.intent === 'presentation.set' && plan.text) await showCard(plan.text); if (alive.current) setPlan(null); })}>确认执行此操作</button> : null}</div> : null}
      <details className={styles.browserVoice}><summary>使用浏览器语音输入</summary>      <label className={styles.consent}><input type="checkbox" checked={voiceConsent} onChange={event => setVoiceConsent(event.target.checked)} />允许此浏览器使用麦克风识别语音（浏览器厂商可能联网处理；不等于机器人麦克风）</label>
      <div className={styles.buttons}><button disabled={!voiceConsent || listening} onClick={listen}>{listening ? '正在听…' : '说一句话'}</button><button disabled={!listening} onClick={() => recognition.current?.abort()}>停止浏览器识别</button></div>
</details>
      <details className={styles.browserVoice}><summary>在网页发布一张信息卡</summary><div className={styles.presentation}><label>信息卡内容<input ref={cardText} maxLength={500} placeholder="例如：下午三点去图书馆" /></label><button disabled={busy || !can('robot.presentation')} onClick={() => void act(() => showCard(cardText.current?.value ?? ''))}>发布信息卡</button><p className={styles.small}>文字显示在网页，机器人同步呈现待机表情。</p></div>{cards.map(card => <article key={card.id} className={styles.card}><p>{card.text}</p><small>{new Date(card.createdAt).toLocaleString('zh-CN')}</small></article>)}</details>
    </section>
    <section className={styles.panel} hidden={activeModule !== 'records'}><div className={styles.panelHeading}><h2>最近操作</h2><span>执行与照片交付分别记录</span>{commands.length > 4 ? <button onClick={() => setShowAllRecords(value => !value)}>{showAllRecords ? '收起历史' : '展开历史'}</button> : null}</div>{commands.length === 0 ? <div className={styles.emptyState}><IconRobot size={30}/><strong>还没有操作记录</strong><p>开始一次互动，结果会出现在这里。</p></div> : <ul className={styles.commands}>{commands.slice(0,showAllRecords ? 30 : 4).map(value => <li key={value.id}>
      <strong>{value.actionLabel ?? {'camera.capture':'机器人拍照','microphone.record':'录音','behavior.play':'开心互动','motion.play':'基础动作','expression.set':'屏幕表情','presentation.set':'发布信息卡','audio.play':'声音回放'}[value.type] ?? value.type} · {commandStateLabel(value)}</strong><details className={styles.operationDetails}><summary>查看执行详情</summary><small>记录：{value.id}</small><p>SDK 作业编号：{value.execution.sdkJobId ?? '无'}；设备执行：{value.execution.state} / {value.execution.sdkState ?? '待确认'}；媒体交付：{value.delivery.state}</p>{value.type === 'motion.play' ? <p>设备完成状态不包含实际角度反馈，请观察机身是否转动。</p> : null}</details>
      {value.error ? <p className={styles.error}>{value.error.message}</p> : null}
      {!['succeeded', 'failed', 'cancelled', 'expired'].includes(value.state) ? <button disabled={busy || controls.busy || value.deviceSessionId !== status?.deviceSessionId || value.connectionEpoch !== status?.robot.connectionEpoch} title={value.deviceSessionId !== status?.deviceSessionId ? '此记录来自已结束的设备连接' : undefined} onClick={() => interruptibleCommand(value) ? controls.stop() : void act(async () => { const latest = await apiRequest<DeviceCommand>(`/api/v1/device-commands/${encodeURIComponent(value.id)}`, { signal: lifetime.current.signal }); mergeCommand(await write<DeviceCommand>(`/api/v1/device-commands/${value.id}/cancel`, { expectedVersion: latest.version })); })}>请求停止</button> : null}
      {value.delivery.mediaIds.map(mediaId => <span key={mediaId} className={styles.buttons}>
        {value.type === 'camera.capture' ? <button onClick={() => preview(mediaId)}>在照片区查看</button> : <>
          <button disabled={busy} onClick={() => void act(() => transcribeRecording(mediaId))}>同意使用配置的 ASR 转写（云端模式上传录音）</button>
          <button disabled={busy || !can('robot.audio')} onClick={() => void act(() => command('audio.play', { mediaId }))}>在机器人回放</button>
          <button disabled={busy} onClick={() => void act(async () => { const blob = await apiRequest<Blob>(`/api/v1/device-media/${mediaId}`, { binary: true }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'robot-recording.wav'; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 3000); })}>下载本人 WAV</button>
        </>}
      </span>)}
    </li>)}</ul>}</section>
    </div>
    <div hidden={activeModule !== 'device'}><details className={`${styles.panel} ${styles.connectionDetails}`}><summary><span>连接详情与授权</span><small>管理连接、应用和账号权限</small></summary><div className={styles.detailsBody}>
      <dl className={styles.layers}>{status ? <>
        <div><dt>连接服务</dt><dd>{connectionLabel(status.connector.state)}</dd></div><div><dt>设备运行服务</dt><dd>{connectionLabel(status.runtime.state)}</dd></div>
        <div><dt>校园应用</dt><dd>{connectionLabel(status.application.state)}</dd></div><div><dt>机器人</dt><dd>{connectionLabel(status.robot.state)}</dd></div>
        <div><dt>账号授权</dt><dd>{connectionLabel(status.grant.state)}</dd></div><div><dt>更新时间</dt><dd>{status.observedAt ? new Date(status.observedAt).toLocaleString('zh-CN') : '尚未收到状态'}{status.stale ? '（已过期/未就绪）' : ''}</dd></div>
      </> : <p>正在读取；读失败不会显示为已连接。</p>}</dl>
      <p>当前账号编号：<code>{user?.id}</code>。配对、授权和应用启动入口已放在上方「设备绑定」中。</p>
      <p className={styles.small}>首次选择应用请按实现手册用官方 CLI 操作；不会自动抢占别人的应用或启动第二个 Runtime。</p>
    </div></details></div>
  </div>;
}

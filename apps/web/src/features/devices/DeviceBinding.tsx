import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { deviceOperationSchema, pairingInputSchema, type DeviceOperation, type DeviceStatus } from '@orulink/shared';
import { apiRequest } from '@/lib/http';
import { useAuth } from '@/features/auth/auth-context';
import styles from './DevicePage.module.css';

const finished = new Set(['succeeded', 'failed', 'cancelled', 'expired']);
const titles = { pair: '设备配对', application_start: '启动校园应用', application_stop: '停止校园应用', disconnect: '断开设备', cleanup: '整理连接' };
const states: Record<DeviceOperation['state'], string> = { queued: '等待处理', accepted: '已受理，正在等待设备', running: '进行中', succeeded: '已完成', failed: '未完成', cancelled: '已取消', expired: '已过期', unknown: '结果暂未确认', cancel_requested: '正在等待取消确认' };
const scopes = ['device.status', 'robot.behavior', 'robot.camera', 'robot.microphone', 'robot.audio', 'robot.presentation'];
const message = (cause: unknown) => cause instanceof Error ? cause.message : '操作未完成，请稍后重试';

export function DeviceBinding({ status, stateFresh, hardwareBusy, onRefresh }: {
  status: DeviceStatus | null; stateFresh: boolean; hardwareBusy: boolean; onRefresh: () => void;
}) {
  const { user } = useAuth();
  const [code, setCode] = useState(''), [fieldError, setFieldError] = useState('');
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false), [restoring, setRestoring] = useState(true);
  const [operation, setOperation] = useState<DeviceOperation | null>(null);
  const [reviewedOperation, setReviewedOperation] = useState<string | null>(null);
  const [operationError, setOperationError] = useState('');
  const [clock, setClock] = useState(Date.now);
  const lock = useRef(false), lifetime = useRef(0), abort = useRef(new AbortController());
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const opSequence = useRef(0);
  const currentOperation = useRef<DeviceOperation | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const acceptOperation = useCallback((value: DeviceOperation) => {
    if (currentOperation.current && currentOperation.current.id === value.id && currentOperation.current.version > value.version) return;
    currentOperation.current = value; setOperation(value); setOperationError('');
  }, []);
  const recover = useCallback(async (signal: AbortSignal) => {
    const sequence = ++opSequence.current;
    const response = await apiRequest<{ items: DeviceOperation[] }>('/api/v1/device-operations', { signal });
    if (!signal.aborted && sequence === opSequence.current && response.items[0]) acceptOperation(deviceOperationSchema.parse(response.items[0]));
  }, [acceptOperation]);

  useEffect(() => {
    const controller = new AbortController(); abort.current = controller; ++lifetime.current;
    currentOperation.current = null; pending.current = null; lock.current = false;
    setCode(''); setOperation(null); setReviewedOperation(null); setError(''); setNotice(''); setFieldError(''); setOperationError(''); setBusy(false); setRestoring(true);
    void recover(controller.signal).catch(cause => { if (!controller.signal.aborted) setOperationError(message(cause)); })
      .finally(() => { if (!controller.signal.aborted) setRestoring(false); });
    return () => { ++lifetime.current; ++opSequence.current; controller.abort(); };
  }, [user?.id, recover]);

  const operationId = operation?.id;
  const operationState = operation?.state;
  const operationExpiry = operation?.expiresAt;
  const inspect = useCallback(async (signal: AbortSignal) => {
    const target = currentOperation.current?.id;
    if (!target) return;
    const sequence = ++opSequence.current;
    const result = deviceOperationSchema.parse(await apiRequest(`/api/v1/device-operations/${encodeURIComponent(target)}`, { signal }));
    if (!signal.aborted && sequence === opSequence.current && target === currentOperation.current?.id) { acceptOperation(result); onRefresh(); }
  }, [acceptOperation, onRefresh]);
  useEffect(() => {
    if (!operationId || !operationState || finished.has(operationState)) return;
    const controller = new AbortController(); let timer: number | undefined;
    const poll = async () => {
      try { await inspect(controller.signal); }
      catch (cause) { if (!controller.signal.aborted) setOperationError(`连接暂未确认：${message(cause)}`); }
      finally {
        if (!controller.signal.aborted && operationExpiry && Date.parse(operationExpiry) > Date.now()) timer = window.setTimeout(() => void poll(), document.hidden ? 8000 : 2500);
      }
    };
    void poll();
    const expiryTimer = operationExpiry ? window.setTimeout(() => setClock(Date.now()), Math.max(0, Date.parse(operationExpiry) - Date.now()) + 20) : undefined;
    return () => { controller.abort(); window.clearTimeout(timer); window.clearTimeout(expiryTimer); };
  }, [operationId, operationState, operationExpiry, inspect]);

  const perform = async (path: string, body: unknown, operationResult = true, method: 'POST' | 'DELETE' = 'POST') => {
    if (lock.current) return;
    const life = lifetime.current, controller = abort.current;
    lock.current = true; ++opSequence.current; setBusy(true); setError(''); setNotice('');
    const signature = JSON.stringify([path, body, method]);
    const intent = pending.current?.signature === signature ? pending.current : { signature, key: `device_setup_${crypto.randomUUID()}` };
    pending.current = intent;
    try {
      const result = await apiRequest(path, { method, body, signal: controller.signal, headers: { 'Idempotency-Key': intent.key } });
      if (controller.signal.aborted || life !== lifetime.current) return;
      pending.current = null;
      if (operationResult) acceptOperation(deviceOperationSchema.parse(result));
      else setNotice(method === 'DELETE' ? '已撤销本账号授权。' : '本账号已获得本次连接的控制权限。');
      if (path.endsWith('/pairings')) { setCode(''); codeInput.current?.focus(); }
      onRefresh();
    } catch (cause) {
      if (controller.signal.aborted || life !== lifetime.current) return;
      setError(message(cause));
      // A request may have reached the server even when its response was lost.
      try { await recover(controller.signal); } catch { /* Keep the original error and idempotency key. */ }
      onRefresh();
    } finally { if (life === lifetime.current) { lock.current = false; setBusy(false); } }
  };

  const robotReady = !!status && stateFresh && !status.robot.stale && status.robot.state === 'connected';
  const appReady = !!status && stateFresh && !status.application.stale && status.application.state === 'ready';
  const runtimeReady = !!status && stateFresh && !status.connector.stale && status.connector.state === 'ready' && !status.runtime.stale && status.runtime.state === 'ready';
  const granted = robotReady && status?.grant.state === 'authorized';
  const real = status?.mode === 'real';
  const operationPending = !!operation && !finished.has(operation.state) && !(operation.state === 'unknown' && reviewedOperation === operation.id);
  const occupied = !!status && ['discovering', 'connecting', 'reconnecting', 'connected'].includes(status.robot.state);
  const blocked = busy || restoring || operationPending;
  const canPair = !blocked && !!status?.management?.canPair && runtimeReady && real && !occupied && !hardwareBusy;
  const bind = (event: FormEvent) => {
    event.preventDefault(); if (!canPair) return;
    const parsed = pairingInputSchema.safeParse({ pairingCode: code.trim() });
    if (!parsed.success) { setFieldError('请输入机器人屏幕上显示的 6 位数字。'); codeInput.current?.focus(); return; }
    setFieldError(''); void perform('/api/v1/devices/pairings', parsed.data);
  };
  const connectionHelp = !status ? '正在读取本机连接情况。' : !stateFresh ? '状态读取失败，请刷新后再操作。'
    : status.mode === 'simulated' ? '当前是模拟模式，不能绑定真实设备。'
    : status.connector.state !== 'ready' ? '请先启动本机机器人连接服务。'
    : status.runtime.state !== 'ready' ? '请先打开官方机器人桌面程序，启动设备运行服务。'
    : !status.management ? '后端尚未返回管理权限，请更新后端后刷新。'
    : !status.management.canPair ? '当前账号没有设备管理权限，请联系本机设备管理员完成配对与授权。'
    : robotReady ? '机器人已连接，可以继续完成账号授权和应用启动。'
    : occupied ? '正在连接设备，请等待当前配对完成。' : '设备服务已就绪，可以输入配对码。';

  return <section className={`${styles.panel} ${styles.bindingPanel}`} aria-labelledby="device-binding-heading">
    <div className={styles.panelHeading}><h2 id="device-binding-heading">设备绑定</h2><button type="button" disabled={busy} onClick={() => { onRefresh(); void (currentOperation.current ? inspect(abort.current.signal) : recover(abort.current.signal)).catch(cause => setOperationError(message(cause))); }}>刷新连接</button></div>
    <p className={styles.sectionHint}>开机后让电脑与机器人连接同一 Wi-Fi，在机器人上打开「Python SDK」，获取配对码。</p>
    <ol className={styles.bindingSteps}>
      <li data-complete={robotReady}><span>1</span><div><strong>连接机器人</strong><small>{robotReady ? '设备连接已确认' : '输入屏幕上的配对码'}</small></div></li>
      <li data-complete={granted}><span>2</span><div><strong>授权给本账号</strong><small>{granted ? '已获得本次连接权限' : '由设备管理员授予权限'}</small></div></li>
      <li data-complete={appReady}><span>3</span><div><strong>启动校园应用</strong><small>{appReady ? '可以使用机器人控制' : '应用就绪后开放控制'}</small></div></li>
    </ol>
    <p className={styles.notice}>{connectionHelp}</p>
    <form className={styles.pairingForm} onSubmit={bind} noValidate>
      <label htmlFor="robot-pairing-code">6 位配对码<input id="robot-pairing-code" ref={codeInput} type="text" inputMode="numeric" autoComplete="off" maxLength={6} value={code} disabled={!canPair} aria-invalid={!!fieldError} aria-describedby={fieldError ? 'robot-pairing-error' : 'robot-pairing-help'} placeholder="输入配对码" onChange={event => { setCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setFieldError(''); }} /></label>
      <button className={styles.primaryButton} type="submit" disabled={!canPair}>{busy ? '正在提交…' : robotReady ? '设备已连接' : '绑定机器人'}</button>
    </form>
    {fieldError ? <p id="robot-pairing-error" className={styles.error} role="alert">{fieldError}</p> : null}
    <p id="robot-pairing-help" className={styles.small}>配对码仅用于本次配对，收到受理结果后从输入框清除，不保存在操作记录中。设备重新连接后可能需要重新授权。</p>
    <div className={styles.buttons}>
      <button disabled={blocked || hardwareBusy || !robotReady || !status?.management?.canGrant || !!granted} onClick={() => void perform('/api/v1/devices/grants', { deviceSessionId: status?.deviceSessionId, recipientUserId: user?.id, role: 'owner', scopes }, false)}>{granted ? '本账号已授权' : '授权给本账号'}</button>
      <button disabled={blocked || hardwareBusy || !runtimeReady || !robotReady || !real || !status?.management?.canManageApplication || appReady} onClick={() => void perform('/api/v1/devices/application/start', {})}>{appReady ? '校园应用已就绪' : '启动校园应用'}</button>
      <button disabled={blocked || hardwareBusy || !runtimeReady || !real || !status?.management?.canManageApplication || status.application.state === 'not_running'} onClick={() => void perform('/api/v1/devices/application/stop', {})}>停止校园应用</button>
      <button disabled={busy || hardwareBusy || !status?.grant.grantId} onClick={() => void perform(`/api/v1/devices/grants/${status?.grant.grantId}`, { expectedVersion: status?.grant.grantRevision }, false, 'DELETE')}>撤销本人授权</button>
    </div>
    {operation ? <div className={styles.bindingResult}>
      <p role="status" aria-live="polite">{titles[operation.kind]}：{states[operation.state]}{operation.kind === 'pair' && operation.state === 'succeeded' ? '，请继续授权给本账号。' : ''}</p>
      {operation.state === 'failed' ? <p>设备未完成操作，请检查配对码是否有效、网络是否一致；首次启动应用需要完成本机部署。</p> : null}
      {operation.state === 'unknown' ? <p>保留原操作查询，确认设备状态后再继续。不会自动重做配对或启动。</p> : null}
      {operation.state === 'unknown' && reviewedOperation !== operation.id && runtimeReady && (robotReady && operation.kind === 'pair' || Date.parse(operation.expiresAt) <= Math.max(clock, Date.now())) ? <button disabled={busy} onClick={() => { setReviewedOperation(operation.id); setNotice('原操作仍记为结果未知。管理按钮已按当前设备状态开放，请核对后继续操作。'); }}>已核对当前连接，继续管理设备</button> : null}
      {operation.state === 'expired' ? <p>这次操作已过期，请重新查看机器人上的配对码。</p> : null}
      {operation.kind === 'pair' && ['accepted', 'running'].includes(operation.state) ? <button disabled={busy || !status?.management?.canPair} onClick={() => void perform(`/api/v1/device-operations/${encodeURIComponent(operation.id)}/cancel`, { expectedVersion: operation.version })}>取消本次配对</button> : null}
      {operation.state === 'unknown' && Date.parse(operation.expiresAt) <= Math.max(clock, Date.now()) && runtimeReady && !occupied ? <button disabled={busy} onClick={() => { ++opSequence.current; currentOperation.current = null; setOperation(null); pending.current = null; setNotice('原操作记录已保留。确认机器人未连接后，可重新输入当前配对码。'); }}>设备未连接，开始新的配对</button> : null}
      <details className={styles.operationDetails}><summary>操作详情</summary><small>操作编号：{operation.id}</small><small>更新时间：{new Date(operation.updatedAt).toLocaleString('zh-CN')}</small>{operation.error ? <small>结果代码：{operation.error.code}</small> : null}</details>
    </div> : null}
    {error || operationError ? <p className={styles.error} role="alert">{error || operationError}</p> : null}
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    <details className={styles.operationDetails}><summary>首次开机与本机部署说明</summary>
      <p>第一次使用先用官方设置向导完成机器人 Wi-Fi 配置。网页配对需要本机连接服务、官方运行服务和设备管理员账号。</p>
      <p>首次启动校园应用，由管理员在本机选择项目附带的校园应用；完成后可在本页启动或停止。按钮提交不代表应用已就绪，请看上方状态。</p>
      {!status?.management?.canGrant ? <p>交给管理员的当前账号编号：<code>{user?.id}</code></p> : null}
      <p>授权范围：基础动作与表情、拍照、录音、声音回放和信息卡。拍照与收音分别由按钮触发；连续监听在右侧单独开启。</p>
      {hardwareBusy ? <p>机器人正在执行操作或连续语音尚未释放，结束后再管理连接。</p> : null}
    </details>
  </section>;
}

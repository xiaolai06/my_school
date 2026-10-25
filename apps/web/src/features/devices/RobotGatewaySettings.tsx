import { useEffect, useRef, useState } from 'react';
import { voiceGatewaySettingsSchema, voiceGatewayCheckSchema, type VoiceGatewaySettings, type VoiceGatewayCheck } from '@orulink/shared';
import { apiRequest } from '@/lib/http';
import { Choice } from '@/components/Choice';
import styles from './RobotGatewaySettings.module.css';

const endpoint = '/api/v1/robot/voice/gateway';
export function RobotGatewaySettings({ disabled = false, onChange }: { disabled?: boolean; onChange?: (pending:boolean,version:number|null)=>void }) {
  const [saved, setSaved] = useState<VoiceGatewaySettings|null>(null);
  const [origin, setOrigin] = useState('http://127.0.0.1:18765');
  const [voiceId, setVoiceId] = useState('march7');
  const [consent, setConsent] = useState(false), [key, setKey] = useState('');
  const [check, setCheck] = useState<VoiceGatewayCheck|null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const alive = useRef(false), controller = useRef(new AbortController()), gate = useRef(false);
  const request = useRef<{ signature: string; key: string }|null>(null);
  const install = (value: VoiceGatewaySettings) => {
    setSaved(value); setOrigin(value.origin); setVoiceId(value.voiceId); setConsent(value.transferConsent); setKey(''); setCheck(null);
  };
  useEffect(() => {
    alive.current = true; const load = new AbortController(); controller.current = load;
    void apiRequest<unknown>(endpoint, { signal: load.signal }).then(value => {
      if (alive.current && !load.signal.aborted) install(voiceGatewaySettingsSchema.parse(value));
    }).catch(cause => { if (alive.current && !load.signal.aborted) setError(cause instanceof Error ? cause.message : '网关配置读取失败'); });
    return () => { alive.current = false; load.abort(); };
  }, []);
  const dirty = !saved || saved.origin !== origin.trim() || saved.voiceId !== voiceId || saved.transferConsent !== consent || !!key;
  useEffect(()=>{onChange?.(dirty||busy,saved?.version??null);},[dirty,busy,saved?.version,onChange]);
  const locked = disabled || busy;
  const act = async (action: 'save'|'check'|'reload') => {
    if (gate.current || disabled) return;
    gate.current = true; setBusy(true); setError(''); setNotice(''); setCheck(null);
    try {
      if (action === 'reload') {
        const value = voiceGatewaySettingsSchema.parse(await apiRequest<unknown>(endpoint, { signal: controller.current.signal }));
        if (alive.current) { install(value); request.current = null; setNotice('已载入保存的网关配置。'); }
      } else if (action === 'save') {
        if (!saved) throw new Error('请先重新载入网关配置。');
        const body = { expectedVersion: saved.version, origin, voiceId, transferConsent: consent, ...(key ? { apiKey: key } : {}) };
        const signature = JSON.stringify(body);
        if (!request.current || request.current.signature !== signature) request.current = { signature, key: `gateway_${crypto.randomUUID()}` };
        const value = voiceGatewaySettingsSchema.parse(await apiRequest<unknown>(endpoint, { method: 'PUT', body,
          signal: controller.current.signal, headers: { 'Idempotency-Key': request.current.key } }));
        if (alive.current) { install(value); request.current = null; setNotice('网关配置已保存；选择「自己的模型电脑」，保存语音设置后开启监听。'); }
      } else {
        if (!saved || dirty) throw new Error('请先保存网关配置后检查。');
        const value = voiceGatewayCheckSchema.parse(await apiRequest<unknown>(endpoint + '/check', { method: 'POST',
          body: { expectedVersion: saved.version }, signal: controller.current.signal,
          headers: { 'Idempotency-Key': `gateway_check_${crypto.randomUUID()}` } }));
        if (alive.current) setCheck(value);
      }
    } catch (cause) { if (alive.current && !controller.current.signal.aborted) setError(cause instanceof Error ? cause.message : '网关操作未完成'); }
    finally { gate.current = false; if (alive.current) setBusy(false); }
  };
  const change = () => { setCheck(null); setNotice(''); };
  const options = check?.voices.map(value => ({ value: value.voiceId, label: value.label + (value.available ? '' : '（未就绪）') }))
    ?? [{ value: 'march7', label: '三月七 · 待检查' }, { value: 'kafka', label: '卡芙卡 · 待检查' },
      { value: 'paimon', label: '派蒙 · 待检查' }, { value: 'klee', label: '可莉 · 待检查' }, { value: 'nailong', label: '奶龙 · 待检查' }];
  if (!options.some(value => value.value === voiceId)) options.push({ value: voiceId, label: '当前音色 · 待检查' });
  return <section className={styles.panel} aria-labelledby="robot-gateway-heading">
    <header><h3 id="robot-gateway-heading">自己的模型电脑</h3><span>流式识别 · 分句回答</span></header>
    <p>连接模型电脑，使用流式识别与语音回答。</p>
    <fieldset disabled={locked} className={styles.fields}>
      <label htmlFor="robot-gateway-origin">本机转发地址<input id="robot-gateway-origin" type="url" value={origin} maxLength={200} spellCheck={false} onChange={event => { setOrigin(event.target.value); change(); }}/><small>先保持 SSH 隧道开启。填写 127.0.0.1 地址，不附 /v1。</small></label>
      <label htmlFor="robot-gateway-key">远端客户端 API Key<input id="robot-gateway-key" type="password" autoComplete="new-password" value={key} maxLength={512} placeholder={saved?.hasApiKey ? '已保存；留空保留现有密钥' : '填写模型电脑的客户端密钥'} onChange={event => { setKey(event.target.value); change(); }}/><small>按当前账号加密保存，不是配对码或登录账号编号。</small></label>
      <div><label htmlFor="robot-gateway-voice">回复声音</label><Choice appearance="robot" id="robot-gateway-voice" label="回复声音" value={voiceId} disabled={locked} options={options} onChange={value => { setVoiceId(value); change(); }}/></div>
      <label className={styles.consent}><input type="checkbox" checked={consent} onChange={event => { setConsent(event.target.checked); change(); }}/><span>同意后续将唤醒后的录音和回答文字交给自己的模型电脑处理。保存和检查不会开启麦克风。</span></label>
    </fieldset>
    <div className={styles.actions}><button type="button" className={styles.saveButton} disabled={locked || !saved} onClick={() => void act('save')}>{busy ? '正在处理…' : '保存网关配置'}</button><button type="button" disabled={locked || dirty || !saved?.hasApiKey} onClick={() => void act('check')}>检查连接与音色</button><button type="button" disabled={locked} onClick={() => void act('reload')}>重新载入</button></div>
    {check ? <div className={styles.result} role="status"><strong>{check.asrConnected && check.ttsConnected ? '识别与声音服务已接通' : '部分服务待准备'}</strong><p>{check.message}</p><small>流式识别：{check.streamingAsr ? '支持' : '待确认'} · 流式传输声音：{check.streamingTts ? '支持' : '待确认'} · 半双工：回答时暂停收音，播完后继续听</small><small>仅检查连接；真实识别、实体播放和低延迟对话仍待联调。</small></div> : null}
    {check?<p role="status">{check.speed.supported?`语速已支持：${check.speed.min}–${check.speed.max} 倍，请在「回答语速」选择。`:'远端未声明语速支持，先使用正常语速。'}</p>:null}
    {notice ? <p role="status">{notice}</p> : null}{error ? <p className={styles.error} role="alert">{error}</p> : null}
  </section>;
}

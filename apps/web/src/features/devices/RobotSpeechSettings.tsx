import { useCallback, useEffect, useRef, useState } from 'react';
import { speechSettingsSchema, speechSettingsInput, speechCheckSchema, systemVoicesSchema, siliconFlowSpeech, siliconFlowVoices, bailianSpeech, type SpeechSettings, type SpeechSettingsInput, type SpeechCheck, type SystemVoices } from '@orulink/shared';
import { apiRequest, ApiRequestError } from '@/lib/http';
import { Choice } from '@/components/Choice';
import styles from './RobotSpeechSettings.module.css';

type Draft = Omit<SpeechSettingsInput, 'expectedVersion'>;
const draftOf = (settings: SpeechSettings): Draft => {
  const { hasApiKey: _a, credentialSource: _b, ...asr } = settings.asr;
  const { hasApiKey: _c, credentialSource: _d, ...tts } = settings.tts;
  return { asr, tts };
};
const errorText = (error: unknown) => error instanceof Error ? error.message : '语音配置操作未完成';
const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);
const qwenAsr = (): Draft['asr'] => ({ provider: 'bailian', apiBaseUrl: bailianSpeech.baseUrl, model: bailianSpeech.asrModel, cloudConsent: false, apiKey: null });
const asrNames = { bailian: '阿里云百炼', custom: '自定义云端服务', siliconflow: '硅基流动', local: '本机服务' };
type Pending = { action: 'save'|'check-asr'|'check-tts'|'preview'; key: string; body: unknown };

export function RobotSpeechSettings({ disabled, onChange }: { disabled: boolean; onChange: (pending: boolean, version: number|null) => void }) {
  const [saved, setSaved] = useState<SpeechSettings|null>(null), [draft, setDraft] = useState<Draft|null>(null);
  const [draftVersion, setDraftVersion] = useState(0), [voices, setVoices] = useState<SystemVoices|null>(null);
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [checks, setChecks] = useState<Partial<Record<'asr'|'tts', SpeechCheck>>>({});
  const [preview, setPreview] = useState(''), [pending, setPending] = useState<Pending|null>(null);
  const life = useRef(0), abort = useRef<AbortController|null>(null), previewUrl = useRef('');
  const savedRef = useRef(saved), draftRef = useRef(draft), draftVersionRef = useRef(draftVersion);
  savedRef.current = saved; draftRef.current = draft; draftVersionRef.current = draftVersion;
  const dirty = !!saved && !!draft && !same(draft, draftOf(saved));
  const stale = !!saved && draftVersion !== saved.version;
  const clearPreview = useCallback(() => { if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); previewUrl.current = ''; setPreview(''); }, []);
  const receive = useCallback((value: SpeechSettings, replace = false) => {
    const current = draftRef.current, previous = savedRef.current;
    setSaved(value);
    if (replace || !current || !previous || (draftVersionRef.current === previous.version && same(current, draftOf(previous)))) {
      setDraft(draftOf(value)); setDraftVersion(value.version);
    }
    if (!previous || value.version !== previous.version) { setChecks({}); clearPreview(); }
  }, [clearPreview]);
  useEffect(() => {
    const current = ++life.current, controller = new AbortController();
    void Promise.allSettled([
      apiRequest('/api/v1/robot/voice/services', { signal: controller.signal }).then(value => { if (current === life.current && !controller.signal.aborted) receive(speechSettingsSchema.parse(value)); }),
      apiRequest('/api/v1/robot/voice/services/system-voices', { signal: controller.signal }).then(value => { if (current === life.current && !controller.signal.aborted) setVoices(systemVoicesSchema.parse(value)); }),
    ]).then(results => { if (current !== life.current || controller.signal.aborted) return; if (results[0].status === 'rejected') setError(errorText(results[0].reason)); });
    return () => { ++life.current; controller.abort(); abort.current?.abort(); if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); previewUrl.current = ''; };
  }, [receive]);
  useEffect(() => { onChange(!saved || dirty || !!busy || !!pending || stale, saved?.version ?? null); }, [saved?.version, dirty, busy, pending, stale, onChange]);
  const edit = (target: 'asr'|'tts', fields: Partial<Draft['asr'] & Draft['tts']>) => {
    if (!draft || disabled || busy || pending) return;
    setDraft({ ...draft, [target]: { ...draft[target], ...fields } }); setError(''); setNotice(''); setChecks({}); clearPreview();
  };
  const setAsrProvider = (provider: Draft['asr']['provider']) => {
    if (!draft) return;
    const asr: Draft['asr'] = provider === 'bailian' ? qwenAsr() : { provider, apiBaseUrl: provider === 'siliconflow' ? siliconFlowSpeech.baseUrl : provider === 'local' ? 'http://127.0.0.1:8000/v1' : '', model: provider === 'siliconflow' ? siliconFlowSpeech.asrModel : provider === 'local' ? 'whisper-1' : '', cloudConsent: false, apiKey: null };
    setDraft({ ...draft, asr, tts: { ...draft.tts, useAsrKey: false } }); setChecks({}); clearPreview(); setNotice('');
  };
  const setTtsProvider = (provider: Draft['tts']['provider']) => {
    if (!draft) return;
    setDraft({ ...draft, tts: { provider, apiBaseUrl: provider === 'siliconflow' ? siliconFlowSpeech.baseUrl : provider === 'local' ? 'http://127.0.0.1:8001/v1' : '', model: provider === 'siliconflow' ? siliconFlowSpeech.ttsModel : provider === 'local' ? 'tts-1' : 'windows-speech', voice: provider === 'siliconflow' ? 'claire' : provider === 'local' ? 'alloy' : '', speed: 1, useAsrKey: provider === 'siliconflow' && draft.asr.provider === 'siliconflow', cloudConsent: false, paidConsent: false, apiKey: null } });
    setChecks({}); clearPreview(); setNotice('');
  };
  const perform = async (intent: Pending) => {
    if (abort.current || disabled) return;
    const controller = new AbortController(), current = life.current; abort.current = controller;
    const relevant = () => current === life.current && !controller.signal.aborted;
    setBusy(intent.action); setError(''); setNotice('');
    try {
      const suffix = intent.action === 'save' ? '' : intent.action === 'preview' ? '/preview' : '/check';
      const value = await apiRequest<unknown>('/api/v1/robot/voice/services' + suffix, { method: intent.action === 'save' ? 'PUT' : 'POST', body: intent.body, headers: { 'Idempotency-Key': intent.key }, binary: intent.action === 'preview', signal: controller.signal, timeoutMs: 50000 });
      if (!relevant()) return;
      if (intent.action === 'save') { receive(speechSettingsSchema.parse(value), true); setNotice('ASR / TTS 配置已保存。'); }
      else if (intent.action === 'preview') {
        clearPreview(); const url = URL.createObjectURL(value as Blob); previewUrl.current = url; setPreview(url); setNotice('声音已生成，可以试听。');
      } else { const check = speechCheckSchema.parse(value); setChecks(old => ({ ...old, [check.target]: check })); }
      setPending(null);
    } catch (cause) {
      if (!relevant()) return;
      setError(errorText(cause));
      if (cause instanceof ApiRequestError && cause.status !== 0 && cause.code !== 'INTERNAL_ERROR') {
        setPending(null);
        if (cause.code === 'VERSION_CONFLICT') {
          try { const latest = speechSettingsSchema.parse(await apiRequest('/api/v1/robot/voice/services', { signal: controller.signal })); if (relevant()) receive(latest); } catch { /* Keep the draft until a deliberate refresh. */ }
        }
      }
      // Lost replies keep the exact key/body. Retrying preview cannot create another charged synthesis.
    } finally { if (current === life.current) { abort.current = null; setBusy(''); } }
  };
  const run = (action: Pending['action']) => {
    if (!draft || !saved || busy || pending || disabled || stale) return;
    if (action !== 'save' && dirty) { setError('请先保存修改，再检查服务或生成试听。'); return; }
    const body = action === 'save' ? speechSettingsInput.safeParse({ ...draft, expectedVersion: draftVersion }) : null;
    if (body && !body.success) { setError(body.error.issues[0]?.message ?? '请检查配置'); return; }
    const intent: Pending = { action, key: 'speech_' + crypto.randomUUID(), body: body?.success ? body.data : action === 'preview' ? { expectedVersion: saved.version } : { expectedVersion: saved.version, target: action === 'check-asr' ? 'asr' : 'tts' } };
    setPending(intent); void perform(intent);
  };
  const reload = async (replace: boolean) => {
    if (busy || pending || disabled) return;
    const controller = new AbortController(), current = life.current; abort.current = controller; setBusy('reload');
    try {
      const [settings, installed] = await Promise.all([apiRequest('/api/v1/robot/voice/services', { signal: controller.signal }), apiRequest('/api/v1/robot/voice/services/system-voices', { signal: controller.signal })]);
      if (current === life.current && !controller.signal.aborted) { receive(speechSettingsSchema.parse(settings), replace); setVoices(systemVoicesSchema.parse(installed)); setNotice(replace ? '已载入最新配置。' : '已刷新服务配置和本机声音。'); setError(''); }
    } catch (cause) { if (current === life.current && !controller.signal.aborted) setError(errorText(cause)); }
    finally { if (current === life.current) { abort.current = null; setBusy(''); } }
  };
  const locked = disabled || !!busy || !!pending;
  const ownKey = (target: 'asr'|'tts') => !!saved?.[target].hasApiKey && saved[target].credentialSource !== 'asr'
    && saved[target].provider === draft?.[target].provider && saved[target].apiBaseUrl.replace(/\/$/, '') === draft[target].apiBaseUrl.replace(/\/$/, '');
  const keyField = (target: 'asr'|'tts') => draft && saved ? <div className={styles.field}>
    <label htmlFor={'robot-' + target + '-key'}>API Key</label>
    <input id={'robot-' + target + '-key'} type="password" autoComplete="new-password" spellCheck={false} value={draft[target].apiKey ?? ''} disabled={locked} maxLength={512} placeholder={ownKey(target) ? '已保存，留空继续使用' : '填写 API Key'} onChange={event => edit(target, { apiKey: event.target.value || undefined })}/>
    {ownKey(target) ? <div className={styles.keyStatus}><small>{draft[target].apiKey === null ? '保存后清除密钥' : '密钥已保存'}</small><button type="button" disabled={locked} onClick={() => edit(target, { apiKey: draft[target].apiKey === null ? undefined : null })}>{draft[target].apiKey === null ? '保留密钥' : '清除密钥'}</button></div> : null}
  </div> : null;
  const feedback = (target: 'asr'|'tts') => checks[target] ? <p className={styles.check} data-ready={checks[target]!.ready} role="status">{checks[target]!.message}</p> : null;
  return <section className={styles.services} data-robot-speech-settings aria-labelledby="robot-services-heading">
    <header className={styles.heading}><div><h3 id="robot-services-heading">ASR / TTS 配置</h3><span>{dirty ? '有修改待保存' : saved ? '沿用已保存配置' : '正在读取配置'}</span></div><button type="button" disabled={locked} onClick={() => void reload(false)}>刷新</button></header>
    {!draft ? <p role="status" className={styles.hint}>正在读取语音配置…</p> : <div className={styles.models}>
      <fieldset className={styles.group} disabled={locked}>
        <legend>语音识别 ASR</legend>
        <div className={styles.field}><label htmlFor="robot-asr-provider">服务</label><Choice appearance="robot" id="robot-asr-provider" label="识别服务" value={draft.asr.provider} disabled={locked} onChange={value => setAsrProvider(value as Draft['asr']['provider'])} options={[{ value: 'bailian', label: '阿里云百炼' }, { value: 'custom', label: '自定义云端服务' }, { value: 'siliconflow', label: '硅基流动' }, { value: 'local', label: '本机服务' }]}/></div>
        <div className={styles.field}><label htmlFor="robot-asr-base">API 地址</label><input id="robot-asr-base" type="url" maxLength={200} spellCheck={false} value={draft.asr.apiBaseUrl} placeholder={bailianSpeech.baseUrl} onChange={event => edit('asr', { apiBaseUrl: event.target.value })}/></div>
        <div className={styles.field}><label htmlFor="robot-asr-model">模型</label><input id="robot-asr-model" maxLength={160} spellCheck={false} value={draft.asr.model} placeholder={bailianSpeech.asrModel} onChange={event => edit('asr', { model: event.target.value })}/></div>
        {keyField('asr')}
        {draft.asr.provider !== 'local' ? <label className={styles.consent}><input type="checkbox" checked={draft.asr.cloudConsent} onChange={event => edit('asr', { cloudConsent: event.target.checked })}/><span>同意将唤醒后的录音交给{asrNames[draft.asr.provider]}识别。</span></label> : null}
      </fieldset>
      <fieldset className={styles.group} disabled={locked}>
        <legend>声音回答 TTS</legend>
        <div className={styles.field}><label htmlFor="robot-tts-provider">服务</label><Choice appearance="robot" id="robot-tts-provider" label="声音服务" value={draft.tts.provider} disabled={locked} onChange={value => setTtsProvider(value as Draft['tts']['provider'])} options={[{ value: 'system', label: 'Windows 本机声音' }, { value: 'siliconflow', label: '硅基流动 · CosyVoice2' }, { value: 'local', label: '本机服务' }]}/></div>
        {draft.tts.provider !== 'system' ? <>
          <div className={styles.field}><label htmlFor="robot-tts-base">API 地址</label><input id="robot-tts-base" type="url" maxLength={200} spellCheck={false} value={draft.tts.apiBaseUrl} readOnly={draft.tts.provider === 'siliconflow'} onChange={event => edit('tts', { apiBaseUrl: event.target.value })}/></div>
          <div className={styles.field}><label htmlFor="robot-tts-model">模型</label><input id="robot-tts-model" maxLength={160} spellCheck={false} value={draft.tts.model} readOnly={draft.tts.provider === 'siliconflow'} onChange={event => edit('tts', { model: event.target.value })}/></div>
          {draft.tts.provider === 'siliconflow' && draft.asr.provider === 'siliconflow' ? <label className={styles.consent}><input type="checkbox" checked={draft.tts.useAsrKey} onChange={event => edit('tts', { useAsrKey: event.target.checked })}/><span>共用 ASR 的 API Key</span></label> : null}
          {!draft.tts.useAsrKey ? keyField('tts') : null}
        </> : null}
        <div className={styles.field}><label htmlFor="robot-tts-voice">音色</label>{draft.tts.provider === 'local' ? <input id="robot-tts-voice" maxLength={160} value={draft.tts.voice} onChange={event => edit('tts', { voice: event.target.value })}/> : <Choice appearance="robot" id="robot-tts-voice" label="音色" value={draft.tts.voice} disabled={locked} onChange={value => edit('tts', { voice: value })} options={draft.tts.provider === 'siliconflow' ? siliconFlowVoices.map(voice => ({ value: voice.id, label: voice.label })) : [{ value: '', label: '自动选择中文声音' }, ...(!voices?.voices.some(voice => voice.name === draft.tts.voice) && draft.tts.voice ? [{ value: draft.tts.voice, label: draft.tts.voice }] : []), ...(voices?.voices.map(voice => ({ value: voice.name, label: voice.name })) ?? [])]}/>}</div>
        <div className={styles.field}><label htmlFor="robot-tts-speed">语速</label><Choice appearance="robot" id="robot-tts-speed" label="语速" value={String(draft.tts.speed)} disabled={locked} onChange={value => edit('tts', { speed: Number(value) })} options={[...(![0.85,1,1.15].includes(draft.tts.speed) ? [{ value: String(draft.tts.speed), label: draft.tts.speed + ' 倍' }] : []), { value: '0.85', label: '慢一点 · 0.85 倍' }, { value: '1', label: '自然 · 1 倍' }, { value: '1.15', label: '轻快 · 1.15 倍' }]}/></div>
        {draft.tts.provider === 'siliconflow' ? <>
          <label className={styles.consent}><input type="checkbox" checked={draft.tts.cloudConsent} onChange={event => edit('tts', { cloudConsent: event.target.checked })}/><span>同意将回答文字交给硅基流动合成。</span></label>
          <label className={styles.consent}><input type="checkbox" checked={draft.tts.paidConsent} onChange={event => edit('tts', { paidConsent: event.target.checked })}/><span>允许试听与语音对话使用付费 TTS。</span></label>
        </> : null}
        {draft.tts.provider === 'system' && voices && !voices.available ? <p className={styles.hint}>{voices.message}</p> : null}
      </fieldset>
    </div>}
    <div className={styles.footer}>
      <div className={styles.actions}>
        <button type="button" className={styles.save} disabled={locked || !draft || stale || !dirty} onClick={() => run('save')}>{busy === 'save' ? '正在保存…' : '保存模型配置'}</button>
        <button type="button" disabled={locked || !saved || dirty || stale} onClick={() => run('check-asr')}>检查 ASR</button>
        <button type="button" disabled={locked || !saved || dirty || stale} onClick={() => run('check-tts')}>检查 TTS</button>
        <button type="button" disabled={locked || !saved || dirty || stale} onClick={() => run('preview')}>{busy === 'preview' ? '正在生成…' : '试听声音'}</button>
      </div>
      {draft?.asr.provider === 'bailian' ? <small className={styles.hint}>检查 ASR 会发送 1 秒静音，可能产生费用。</small> : null}
    </div>
    {stale ? <p className={styles.check}>配置已在其他页面更新。<button disabled={locked} onClick={() => void reload(true)}>载入最新配置</button></p> : null}
    {feedback('asr')}{feedback('tts')}
    {preview ? <audio className={styles.audio} controls src={preview} preload="none" aria-label="声音试听"/> : null}
    {pending && !busy ? <div className={styles.check}><p>上次操作结果待确认。</p><button disabled={disabled} onClick={() => void perform(pending)}>确认原操作</button><button disabled={disabled} onClick={() => { setPending(null); setNotice('请刷新配置后再操作。'); }}>结束等待</button></div> : null}
    {busy ? <p role="status" className={styles.hint}>正在{busy === 'reload' ? '刷新' : busy === 'save' ? '保存配置' : busy === 'preview' ? '生成声音' : '检查服务'}…</p> : null}
    {notice ? <p role="status" className={styles.check}>{notice}</p> : null}
    {error ? <p role="alert" className={styles.error}>{error}</p> : null}
  </section>;
}

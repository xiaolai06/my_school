import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ASSISTANT_MODULES, assistantProfileInput, assistantProfileStatus, normalizeAssistantBaseUrl, deepSeekCompatibility, type AssistantProfile } from '@orulink/shared';
import { Choice } from '@/components/Choice';
import { IconClose, IconFolder, IconPlus, IconSettings } from '@/components/Icons';
import { ApiRequestError } from '@/lib/http';
import { lockBodyScroll } from '@/lib/scrollLock';
import { assistantApi } from './api';
import { ModelPicker } from './ModelPicker';
import { ModelConfiguration, type ModelConfigurationEntry } from './ModelConfiguration';
import styles from './AssistantPage.module.css';
import formStyles from './AssistantSettings.module.css';
export { MODULE_LABELS } from './ui';

type ProfileInput = ReturnType<typeof assistantProfileInput.parse>;
type FieldErrors = Record<string, string>;
interface ProfileEdit {
 profile?:AssistantProfile; name:string; agentName:string; instructions:string; base:string; model:string;
 protocol:ProfileInput['protocol']; modelRows:ModelConfigurationEntry[]; reasoning:ProfileInput['reasoningEffort'];
 key:string; clear:boolean; consent:boolean; strict:boolean; streaming:boolean; customProvider:boolean;
}
const FIELD_LABELS: Record<string, string> = { name: '配置名称', model: '模型 ID', modelIds:'模型配置', modelNames:'模型显示名称', agentName: '助手名称', apiBaseUrl: 'API 基础地址', apiKey: 'API 密钥', instructions: '表达与回答偏好' };

export function AssistantSettings({ profiles, selectedId, onSave, onCopy, onClose }: {
  profiles: AssistantProfile[]; selectedId: string; onSave: (p: AssistantProfile) => void; onCopy: (p:AssistantProfile)=>void; onClose: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(selectedId);
  const [busy, setBusy] = useState(false), [snapshot, setSnapshot] = useState<AssistantProfile | null>(null);
  const [copyError,setCopyError]=useState('');
  // Unsaved edits live only in this dialog, including a newly typed credential.
  const edits=useRef(new Map<string,ProfileEdit>());
  const dialog = useRef<HTMLDialogElement>(null), lock = useRef(false), lifetime = useRef(new AbortController());
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.showModal(); lifetime.current = new AbortController(); const unlock = lockBodyScroll();
    return () => { lifetime.current.abort(); edits.current.clear(); dialog.current?.close(); unlock(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  const profile = snapshot?.id === editing ? snapshot : profiles.find(p => p.id === editing);
  const select = (id: string | null) => { setEditing(id); setSnapshot(null); };
  const duplicate=async()=>{if(!editing||lock.current)return;lock.current=true;setBusy(true);setCopyError('');try{const value=await assistantApi.duplicateProfile(editing,lifetime.current.signal);if(!lifetime.current.signal.aborted){onCopy(value);setEditing(value.id);setSnapshot(value);}}catch(error){if(!lifetime.current.signal.aborted)setCopyError(error instanceof Error?error.message:'复制未完成，请重试');}finally{lock.current=false;if(!lifetime.current.signal.aborted)setBusy(false);}};
  const submit = async (body: ProfileInput) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); const signal = lifetime.current.signal;
    try { const value = await assistantApi.saveProfile(editing, body, signal); if (!signal.aborted) onSave(value); }
    finally { lock.current = false; if (!signal.aborted) setBusy(false); }
  };
  const reload = async () => {
    if (lock.current || !editing) return;
    lock.current = true; setBusy(true); const signal = lifetime.current.signal;
    try {
      const value = (await assistantApi.profiles(signal)).items.find(p => p.id === editing);
      if (!value) throw new Error('这套配置已不存在，请关闭窗口后选择其他配置。');
      if (!signal.aborted) { edits.current.delete(editing);setSnapshot(value); }
    } finally { lock.current = false; if (!signal.aborted) setBusy(false); }
  };
  return <dialog data-module-dialog ref={dialog} className={styles.settingsDialog} data-agent-settings aria-labelledby="agent-settings-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.settingsLayout}>
      <aside className={styles.profileList}>
        <div className={styles.configurationBrand}><IconSettings size={20}/><strong>模型工作台</strong></div>
        <p>把常用的助手，留在手边。</p>
        {profiles.map(p => <button type="button" key={p.id} disabled={busy} aria-pressed={editing === p.id} onClick={() => select(p.id)}>
          <IconFolder size={19}/>
          <span><strong>{p.name}</strong><small>{p.modelIds?.length??(p.model?1:0)} 个模型 · {assistantProfileStatus(p)}</small></span>
        </button>)}
        <button type="button" disabled={busy} className={styles.addProfile} onClick={() => select(null)}><IconPlus size={17}/>新增模型配置</button>
        {profile?.version?<button type="button" disabled={busy} className={styles.addProfile} onClick={()=>void duplicate()}>复制当前配置</button>:null}
        {copyError?<p className={formStyles.fieldError} role="alert">{copyError}</p>:null}
        <div className={formStyles.sidebarHint}>一个服务可以保存多个可选模型。也可以新增或复制配置，分别保留地址、协议与偏好，聊天时自由切换。</div>
      </aside>
      <section className={styles.profileEditor}>
        <header><div><span className={styles.eyebrow}>你的模型，你的助手</span><h2 id="agent-settings-title">{profile ? '编辑模型配置' : '新增模型配置'}</h2></div>
          <button type="button" className={styles.iconButton} onClick={onClose} aria-label="关闭 Agent 配置"><IconClose size={21}/></button>
        </header>
        <ProfileForm key={`${editing ?? 'new'}:${snapshot?.version ?? 'initial'}`} profile={profile} editId={editing??'new'} edits={edits.current} busy={busy} onSubmit={submit} onReload={reload}/>
      </section>
    </div>
  </dialog>;
}

function ProfileForm({ profile:incomingProfile, editId, edits, busy, onSubmit, onReload }: {
  profile?: AssistantProfile; editId:string; edits:Map<string,ProfileEdit>; busy: boolean; onSubmit: (body: ProfileInput) => Promise<void>; onReload: () => Promise<void>;
}) {
  const cached=useRef(edits.get(editId)).current;
  // Keep the original version until an explicit reload; background refresh cannot authorize stale edits.
  const [profile]=useState(cached?.profile??incomingProfile);
  const [name, setName] = useState(cached?.name??profile?.name ?? ''), [agentName, setAgentName] = useState(cached?.agentName??profile?.agentName ?? '拾光助手');
  const [instructions, setInstructions] = useState(cached?.instructions??profile?.instructions ?? ''), [base, setBase] = useState(cached?.base??profile?.apiBaseUrl ?? 'https://api.openai.com/v1');
  const [model, setModel] = useState(cached?.model??profile?.model ?? ''), [protocol, setProtocol] = useState(cached?.protocol??profile?.protocol ?? 'chat_completions');
  const [modelRows,setModelRows]=useState<ModelConfigurationEntry[]>(()=>cached?.modelRows??[...new Set([profile?.model??'',...(profile?.modelIds??[])].filter(Boolean))].map(id=>({key:crypto.randomUUID(),id,name:profile?.modelNames?.[id]??id.slice(0,80)})).concat(profile?.model||profile?.modelIds?.length?[]:[{key:crypto.randomUUID(),id:'',name:''}])),[reasoning,setReasoning]=useState(cached?.reasoning??profile?.reasoningEffort??'auto');
  const [key, setKey] = useState(cached?.key??''), [clear, setClear] = useState(cached?.clear??false);
  const modules=[...ASSISTANT_MODULES];
  const [consent, setConsent] = useState(cached?.consent??profile?.processingConsent ?? false), [strict, setStrict] = useState(cached?.strict??(profile ? !deepSeekCompatibility(profile.apiBaseUrl)&&profile.strictTools : false)), [streaming, setStreaming] = useState(cached?.streaming??profile?.streaming ?? true);
  const [errors, setErrors] = useState<FieldErrors>({}), [error, setError] = useState(''), [conflict, setConflict] = useState(false);
  const [customProvider,setCustomProvider]=useState(cached?.customProvider??false);
  useEffect(()=>{edits.set(editId,{profile,name,agentName,instructions,base,model,protocol,modelRows,reasoning,key,clear,consent,strict,streaming,customProvider});},[edits,editId,profile,name,agentName,instructions,base,model,protocol,modelRows,reasoning,key,clear,consent,strict,streaming,customProvider]);
  const form = useRef<HTMLFormElement>(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  let originChanged = false;
  try { originChanged = !!profile && new URL(base.trim()).origin !== new URL(profile.apiBaseUrl).origin; } catch { /* The address field explains invalid input on submit. */ }
  const hasKey = !clear && (!!key.trim() || (!!profile?.hasApiKey && !originChanged));
  let validAddress=false;try{const url=new URL(base.trim());validAddress=!url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname));}catch{}
  const usable = hasKey && consent && validAddress && !!model.trim() && !!name.trim() && !!agentName.trim();
  const modelIds=modelRows.map(row=>row.id.trim()).filter(Boolean);
  const modelNames=Object.fromEntries(modelRows.filter(row=>row.id.trim()).map(row=>[row.id.trim(),row.name.trim()]));
  const dirty=!profile||!!key.trim()||clear||name!==profile.name||agentName!==profile.agentName||instructions!==profile.instructions||normalizeAssistantBaseUrl(base)!==normalizeAssistantBaseUrl(profile.apiBaseUrl)||model!==profile.model||protocol!==profile.protocol||streaming!==profile.streaming||consent!==profile.processingConsent||reasoning!==(profile.reasoningEffort??'auto')||JSON.stringify(modelIds)!==JSON.stringify(profile.modelIds??[])||modelRows.some(row=>(profile.modelNames?.[row.id.trim()]??row.id.slice(0,80))!==row.name.trim())||(!deepSeekCompatibility(base)&&strict!==profile.strictTools);
  const provider=customProvider?'custom':(()=>{try{const host=new URL(base).hostname;return host==='api.deepseek.com'?'deepseek':host==='api.openai.com'?'openai':'custom';}catch{return 'custom';}})();
  const changeProvider=(value:string)=>{
    setCustomProvider(value==='custom');
    if(value==='custom'){form.current?.querySelector<HTMLInputElement>('#assistant-apiBaseUrl')?.focus();return;}
    const next=value==='deepseek'?'https://api.deepseek.com/v1':'https://api.openai.com/v1';
    if(normalizeAssistantBaseUrl(base)!==next){setBase(next);setKey('');setConsent(false);setProtocol('chat_completions');setStrict(false);setModel('');setModelRows([{key:crypto.randomUUID(),id:'',name:''}]);setReasoning('auto');edit('apiBaseUrl');}
  };
  const edit = (field: string) => { setErrors(previous => { const next = { ...previous }; delete next[field]; return next; }); setError(''); };
  const updateModels=(next:ModelConfigurationEntry[])=>{
    const selected=modelRows.find(row=>row.id.trim()===model.trim())??modelRows[0];
    setModel(next.find(row=>row.key===selected?.key)?.id??next[0]?.id??'');setModelRows(next);
    setErrors(previous=>Object.fromEntries(Object.entries(previous).filter(([field])=>!field.startsWith('models.')&&!['model','modelIds','modelNames'].includes(field))));setError('');
  };
  const importModels=(ids:string[])=>{
    setModelRows(previous=>{const next=previous.map(row=>({...row}));for(const id of ids){if(next.some(row=>row.id.trim()===id))continue;const blank=next.find(row=>!row.id.trim());if(blank){blank.id=id;blank.name=blank.name||id.slice(0,80);}else if(next.length<100)next.push({key:crypto.randomUUID(),id,name:id.slice(0,80)});}return next;});
    setModel(current=>current||ids[0]||'');edit('modelIds');
  };
  const feedback = (field: string) => errors[field] ? <small className={formStyles.fieldError} id={`assistant-${field}-error`}>{errors[field]}</small> : null;
  const fieldProps = (field: string) => ({ id: `assistant-${field}`, 'aria-label': FIELD_LABELS[field], 'aria-invalid': errors[field] ? true : undefined, 'aria-describedby': errors[field] ? `assistant-${field}-error` : undefined });
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (busy) return;
    const fields: FieldErrors = {};
    if (!name.trim()) fields.name = '请为这套配置填写一个名称。';
    if (!model.trim()) fields.model = '请添加并填写一个默认模型。';
    const seen=new Set<string>();
    for(const row of modelRows){const id=row.id.trim();if(!id)fields[`models.${row.key}.id`]='请填写模型 ID。';else if(seen.has(id))fields[`models.${row.key}.id`]='模型 ID 重复，请修改或删除此条。';seen.add(id);if(!row.name.trim())fields[`models.${row.key}.name`]='请填写显示名称。';}
    if (!agentName.trim()) fields.agentName = '请填写助手的名称。';
    try {
      const url = new URL(base.trim()), local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (!['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !local)) fields.apiBaseUrl = '请使用 HTTPS 地址；本机模型可以使用 localhost 的 HTTP 地址。';
      else if (url.username || url.password || url.search || url.hash) fields.apiBaseUrl = '基础地址不能包含账号、密码、查询参数或锚点。';
    } catch { fields.apiBaseUrl = '请填写完整地址，例如 https://api.openai.com/v1。'; }
    const parsed = assistantProfileInput.safeParse({ expectedVersion: profile?.version ?? 0, name, agentName, instructions, apiBaseUrl: normalizeAssistantBaseUrl(base), model, modelIds,modelNames,reasoningEffort:reasoning,protocol, strictTools: deepSeekCompatibility(base)?false:strict, streaming, ...(key.trim() ? { apiKey: key.trim() } : {}), clearApiKey: clear, enabledModules: modules, processingConsent: consent });
    if (!parsed.success) for (const issue of parsed.error.issues) { const field = String(issue.path[0]); fields[field] ??= '请检查此项内容，填写长度或格式不符合要求。'; }
    setErrors(fields); setError('');
    if (Object.keys(fields).length || !parsed.success) {
      setError('还有内容需要补充，请查看标红的输入项。');
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return;
    }
    try { await onSubmit(parsed.data); }
    catch (cause) {
      if (!alive.current) return;
      if (cause instanceof ApiRequestError) {
        setErrors(cause.fields); setConflict(cause.code === 'VERSION_CONFLICT');
        setError(cause.code === 'VERSION_CONFLICT' ? '这套配置已在其他页面更新。你的输入已保留；载入最新配置后再修改并保存。' : cause.message);
      } else setError(cause instanceof Error ? cause.message : '保存未完成，请重试。');
    }
  };
  return <form ref={form} onSubmit={event => void save(event)} className={`${styles.settingsForm} ${formStyles.form}`} noValidate aria-busy={busy}>
    <div className={styles.settingsScroll}>
      <fieldset disabled={busy} className={formStyles.fieldset}>
        <div className={formStyles.stateBar} aria-label="模型配置状态">
          <span><small>配置</small><strong>{profile?.version ? dirty?'有未保存修改':'已保存' : '尚未保存'}</strong></span>
          <span><small>密钥</small><strong>{key.trim() ? '输入待保存' : profile?.hasApiKey&&!clear&&!originChanged ? '已加密保存' : '待填写'}</strong></span>
          <span><small>数据授权</small><strong>{consent ? '已允许' : '待授权'}</strong></span>
        </div>
        <section className={formStyles.section}>
          <div className={formStyles.sectionTitle}><span>01</span><div><h3>连接模型</h3><p>填入你常用的模型服务。</p></div><span className={usable ? formStyles.readyBadge : formStyles.draftBadge}>{usable ? '授权已就绪' : '可先保存配置'}</span></div>
          <div className={formStyles.field}><label htmlFor="assistant-provider">模型服务</label><Choice id="assistant-provider" label="模型服务" value={provider} options={[{value:'deepseek',label:'DeepSeek · 官方服务'},{value:'openai',label:'OpenAI · 官方服务'},{value:'custom',label:'自定义 · OpenAI 兼容服务'}]} onChange={changeProvider} disabled={busy} appearance="rounded"/></div>
          <label htmlFor="assistant-name">配置名称<input {...fieldProps('name')} value={name} onChange={event=>{setName(event.target.value);edit('name');}} placeholder="例如：DeepSeek" required maxLength={60}/>{feedback('name')}</label>
          <label htmlFor="assistant-apiBaseUrl">API 基础地址<input {...fieldProps('apiBaseUrl')} type="text" inputMode="url" value={base} onChange={event => { setBase(event.target.value); edit('apiBaseUrl'); }} onBlur={()=>{const next=normalizeAssistantBaseUrl(base);setBase(next);if(profile&&(()=>{try{return new URL(next).origin!==new URL(profile.apiBaseUrl).origin;}catch{return false;}})())setConsent(false);if(deepSeekCompatibility(next))setStrict(false);}} required maxLength={500} spellCheck={false}/>{feedback('apiBaseUrl')}<small>填写基础地址即可；粘贴完整的 /chat/completions 或 /models 地址也会自动整理。</small></label>
          <label htmlFor="assistant-apiKey">API 密钥<input {...fieldProps('apiKey')} type="password" value={key} onChange={event => { setKey(event.target.value); setClear(false); edit('apiKey'); }} autoComplete="new-password" placeholder={profile?.hasApiKey && !originChanged ? '已加密保存，留空可保留' : '可稍后填写，填写后即可连接模型'} maxLength={4096}/>{feedback('apiKey')}<small>{originChanged && profile?.hasApiKey && !key.trim() ? '服务地址已切换，原密钥不会发送给新服务，请重新填写。' : '密钥加密保存在服务端，页面不会回显。'}</small></label>
          <div className={formStyles.field}><label htmlFor="assistant-protocol">调用协议</label><Choice id="assistant-protocol" label="调用协议" value={protocol} options={[{ value: 'chat_completions', label: 'Chat Completions · 兼容协议' }, { value: 'responses', label: 'Responses · 兼容协议' }]} onChange={value => setProtocol(value as typeof protocol)} disabled={busy} appearance="rounded"/><small>按服务支持的协议选择；自定义地址可以接入不同服务商。</small></div>
          <div className={formStyles.modelConfiguration} aria-labelledby="model-configuration-heading">
            <div className={formStyles.modelConfigurationTitle}><h3 id="model-configuration-heading">模型配置</h3><span>{modelRows.length} 个模型</span></div>
            <ModelPicker base={normalizeAssistantBaseUrl(base)} apiKey={key} profileId={profile?.id} hasKey={hasKey} value={model} protocol={protocol} strictTools={deepSeekCompatibility(base)?false:strict} reasoningEffort={reasoning} onCatalog={importModels} disabled={busy}/>
            <ModelConfiguration rows={modelRows} defaultModel={model} onChange={updateModels} onDefault={value=>{setModel(value);edit('model');}} errors={errors} disabled={busy}/>
            {feedback('model')}{feedback('modelIds')}{feedback('modelNames')}
          </div>
          <details className={`${styles.advanced} ${formStyles.advanced}`}><summary>兼容选项与密钥管理</summary>
            <div className={formStyles.field}><label>思考程度</label><Choice label="思考程度" value={reasoning} options={[{value:'auto',label:'默认 · 由模型服务决定'},{value:'none',label:'不启用思考'},{value:'minimal',label:'最少'},{value:'low',label:'低'},{value:'medium',label:'中'},{value:'high',label:'高'}]} onChange={value=>setReasoning(value as typeof reasoning)} disabled={busy||deepSeekCompatibility(base)} appearance="rounded"/><small>{deepSeekCompatibility(base)?'当前使用日常助手兼容模式，采用非思考回答。':'默认不发送额外参数；其他选项仅适用于服务明确支持的模型。'}</small></div>
            <label className={styles.check}><input type="checkbox" checked={deepSeekCompatibility(base)?false:strict} disabled={deepSeekCompatibility(base)} onChange={event => setStrict(event.target.checked)}/>严格工具参数</label>
            <label className={styles.check}><input type="checkbox" checked={streaming} onChange={event => setStreaming(event.target.checked)}/>流式显示回答</label>
            {profile?.hasApiKey && <label className={styles.check}><input type="checkbox" checked={clear} onChange={event => { setClear(event.target.checked); if (event.target.checked) setKey(''); }}/>清除已保存密钥</label>}
          </details>
          {deepSeekCompatibility(base)&&<p className={formStyles.compatibilityNote}>已启用 DeepSeek 日常助手兼容模式：普通工具参数、非思考回答。这样可以稳定进行多轮工具调用；本地仍校验每次工具输入。</p>}
        </section>
        <section className={formStyles.section}>
          <div className={formStyles.sectionTitle}><span>02</span><div><h3>助手偏好</h3><p>让回答更符合你的习惯。</p></div></div>
          <label htmlFor="assistant-agentName">助手名称<input {...fieldProps('agentName')} value={agentName} onChange={event => { setAgentName(event.target.value); edit('agentName'); }} maxLength={60} required/>{feedback('agentName')}</label>
          <label htmlFor="assistant-instructions">表达与回答偏好<textarea {...fieldProps('instructions')} rows={3} value={instructions} onChange={event => { setInstructions(event.target.value); edit('instructions'); }} maxLength={2000} placeholder="例如：先给结论，课程安排尽量用表格。"/>{feedback('instructions')}</label>
        </section>
        <section className={formStyles.section}>
          <div className={formStyles.sectionTitle}><span>03</span><div><h3>直接说出你的需求</h3><p>查询、安排、记事，由助手自动协调。</p></div></div>
          <p className={styles.help}>不需要选择模块。助手根据这次的问题使用相应能力，查询你有权访问的记录；新增、修改和删除先给你预览，确认后保存。</p>
          <p className={styles.help}>日记、收支和设备也可以直接提问，普通安排查询不会附带读取这些内容。</p>
        </section>
      </fieldset>
    </div>
    <footer className={`${styles.settingsFooter} ${formStyles.footer}`}>
      <div className={formStyles.footerStatus} aria-live="polite">
        <label className={formStyles.footerConsent}><input type="checkbox" checked={consent} disabled={busy} onChange={event=>setConsent(event.target.checked)} aria-label="允许将当前问题需要的生活记录与对话上下文发送到这套模型服务。切换模型后由所选服务处理后续消息。"/><span>允许当前模型处理我提出的问题及所需记录</span></label>
        {error ? <p className={formStyles.saveError} role="alert">{error}{conflict && <button type="button" disabled={busy} onClick={() => void onReload().catch(cause => { if (alive.current) setError(cause instanceof Error ? cause.message : '读取失败，请重试。'); })}>载入最新配置</button>}</p> : <small>{busy ? '正在保存，可以关闭窗口取消等待。' : usable ? '参数与授权已齐全，保存后可使用；连接可单独测试。' : !hasKey ? '配置可保存；还需要填写密钥。' : key.trim() ? '密钥将在保存时加密；勾选数据授权后可使用。' : '密钥已加密保存，勾选数据授权并保存后可使用。'}</small>}
      </div>
      <button type="submit" className={`${styles.primary} ${formStyles.saveButton}`} disabled={busy}>{busy ? '正在保存…' : usable ? '保存并使用' : '保存配置'}</button>
    </footer>
  </form>;
}

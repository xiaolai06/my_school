import { useEffect, useRef, useState } from 'react';
import type { AssistantModelCatalog, AssistantConnectionReport } from '@orulink/shared';
import { assistantApi } from './api';
import styles from './AssistantSettings.module.css';

export function ModelPicker({ base, apiKey, profileId, hasKey, value, protocol, strictTools, reasoningEffort='auto',onCatalog, disabled }: {
  base: string; apiKey: string; profileId?: string; hasKey: boolean;
  protocol:'chat_completions'|'responses';strictTools:boolean;
  reasoningEffort?:'auto'|'none'|'minimal'|'low'|'medium'|'high';
  value: string; disabled: boolean;
  onCatalog?:(ids:string[])=>void;
}) {
  const [catalog, setCatalog] = useState<AssistantModelCatalog | null>(null);
  const [loading, setLoading] = useState<'models'|'test'|null>(null), [error, setError] = useState('');
  const [report,setReport]=useState<AssistantConnectionReport|null>(null),[notice,setNotice]=useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    request.current?.abort(); request.current = null;
    setCatalog(null); setError(''); setLoading(null);setReport(null);setNotice('');
    return () => { request.current?.abort(); request.current = null; };
  }, [base, apiKey, profileId, hasKey]);
  useEffect(()=>{setReport(null);if(request.current&&loading==='test'){request.current.abort();request.current=null;setLoading(null);}setError('');},[value,protocol,strictTools,reasoningEffort]);
  useEffect(() => { if (disabled) { request.current?.abort(); request.current = null; setLoading(null); } }, [disabled]);
  const load = async (kind:'models'|'test') => {
    if (request.current || disabled) return;
    const abort = new AbortController(); request.current = abort; setLoading(kind); setError('');setNotice('');if(kind==='test')setReport(null);
    try {
      const credentials={ apiBaseUrl: base.trim(), ...(profileId ? { profileId } : {}), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) };
      if(kind==='models'){const result=await assistantApi.discoverModels(credentials,abort.signal);if(!abort.signal.aborted){setCatalog(result);onCatalog?.(result.items.map(item=>item.id).slice(0,100));}}
      else{const result=await assistantApi.testConnection({...credentials,model:value.trim(),protocol,strictTools,reasoningEffort},abort.signal);if(!abort.signal.aborted)setReport(result);}
    } catch (cause) {
      if (!abort.signal.aborted) { if(kind==='models')setCatalog(null); setError(cause instanceof Error ? cause.message : '连接未完成，可以继续编辑或手动填写模型 ID。'); }
    } finally {
      if (request.current === abort) { request.current = null; setLoading(null); }
    }
  };
  const cancel=()=>{request.current?.abort();request.current=null;setLoading(null);setNotice('请求已取消，可以继续编辑配置。');};
  return <div className={styles.modelDiscovery} aria-busy={!!loading}>
    <div className={styles.discoveryHeader}>
      <button type="button" disabled={disabled || !!loading || !hasKey || !base.trim()} onClick={() => void load('models')}>{loading==='models' ? '正在获取…' : catalog ? '刷新模型列表' : '获取模型列表'}</button>
      <button type="button" disabled={disabled||!!loading||!hasKey||!base.trim()||!value.trim()} onClick={()=>void load('test')}>{loading==='test'?'正在验证…':'测试默认模型'}</button>{loading&&<button type="button" disabled={disabled} onClick={cancel}>取消请求</button>}
    </div>
    {catalog?.items.length ? <small role="status">已获取 {catalog.items.length} 个模型，最多保留 100 个。模型已加入下方配置，保存后可选择。</small> : catalog ? <p role="status">服务返回了空列表，请手动添加模型。</p> : null}
    {error && <p className={styles.discoveryError} role="alert">{error}</p>}
    {report&&<div className={report.toolsVerified?styles.connectionSuccess:styles.connectionWarning} role="status"><strong>{report.message}</strong><span>{report.model} · {(report.durationMs/1000).toFixed(1)} 秒</span><small>这是当前输入的测试结果；修改后仍需保存配置。数据授权在下方保存区。</small></div>}
    {notice&&<p role="status">{notice}</p>}
    <small>{hasKey?'连接测试可能产生少量模型费用。':'填入密钥后可获取列表，也可以手动添加模型。'}</small>
  </div>;
}

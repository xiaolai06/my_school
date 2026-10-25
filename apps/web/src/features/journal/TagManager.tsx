import { useEffect, useRef, useState } from 'react';
import { JOURNAL_COMMON_TAGS, type JournalPreferences } from '@orulink/shared';
import { journalApi, journalKey } from './api';
import { JournalDialog } from './JournalDialog';
import styles from './JournalPage.module.css';

export function TagManager({ preferences, onClose, onSaved }: { preferences: JournalPreferences; onClose: () => void; onSaved: () => void }) {
  const [tags, setTags] = useState(preferences.favoriteTags); const [name, setName] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const request = useRef({ fingerprint: '', key: '' }); const lifetime = useRef(new AbortController());
  useEffect(() => { lifetime.current = new AbortController(); return () => lifetime.current.abort(); }, []);
  function add(value: string) {
    const tag = value.trim();
    if (!tag || tag.length > 50 || tags.length >= 30) { setError('标签为 1—50 字，常用标签最多 30 个'); return; }
    setTags(current => [...new Set([...current, tag])]); setName(''); setError('');
  }
  async function save() {
    if (busy) return;
    const fingerprint = JSON.stringify(tags);
    if (request.current.fingerprint !== fingerprint) request.current = { fingerprint, key: journalKey() };
    setBusy(true); setError('');
    try {
      await journalApi.preferences(preferences.version, tags, request.current.key, AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(15000)]));
      if (!lifetime.current.signal.aborted) onSaved();
    } catch (cause) { if (!lifetime.current.signal.aborted) setError(cause instanceof Error ? `${cause.message}；关闭窗口并刷新可重新获取常用标签` : '保存失败'); }
    finally { if (!lifetime.current.signal.aborted) setBusy(false); }
  }
  return <JournalDialog title="管理常用标签" onClose={() => { if (!busy) onClose(); }}>
    <form className={styles.tagManager} onSubmit={event => { event.preventDefault(); void save(); }}>
      <p className={styles.hint}>常用标签用于快速添加；移除常用标签不会修改已有日记。</p>
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      <div className={styles.tags}>{tags.map(tag => <button type="button" disabled={busy} key={tag} onClick={() => setTags(current => current.filter(item => item !== tag))} aria-label={`移除常用标签 ${tag}`}>{tag} ×</button>)}</div>
      <div className={styles.tagInput}><input value={name} disabled={busy} maxLength={50} aria-label="新的常用标签" placeholder="也可以自己填写…" onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(name); } }} /><button type="button" disabled={busy} onClick={() => add(name)}>添加</button></div>
      <div className={styles.suggestions}>{JOURNAL_COMMON_TAGS.filter(tag => !tags.includes(tag)).map(tag => <button type="button" disabled={busy} key={tag} onClick={() => add(tag)}>+ {tag}</button>)}</div>
      <div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={onClose}>取消</button><button type="submit" className={styles.primary} data-module-button="primary" disabled={busy}>{busy ? '保存中…' : '保存常用标签'}</button></div>
    </form>
  </JournalDialog>;
}

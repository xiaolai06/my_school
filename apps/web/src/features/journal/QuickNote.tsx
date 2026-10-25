import { useEffect, useRef, useState } from 'react';
import { journalTime, type JournalInput, type JournalEntry } from '@orulink/shared';
import { journalApi, journalKey } from './api';
import { journalDraftKey, journalDraftEpoch, readJournalDraft, removeJournalDraft, saveJournalDraft, type StoredJournalDraft } from './drafts';
import { JournalMarkdown } from './Markdown';
import { JournalDatePicker } from './JournalControls';
import styles from './JournalPage.module.css';

export function QuickNote({ ownerId, date, onExpand, onSaved }: { ownerId: string; date: string; onExpand: () => void; onSaved: (entry: JournalEntry) => void }) {
  const key = journalDraftKey(ownerId, 'new:note');
  const [stored] = useState(() => readJournalDraft(key));
  const [input, setInput] = useState<JournalInput>(() => stored?.input ?? { kind: 'note', journalDate: date, localTime: journalTime(), content: '', title: '', format: 'markdown', tags: [], mood: null, weather: null, location: null, mediaIds: [], coverMediaId: null });
  const [preview, setPreview] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const lifetime = useRef(new AbortController()); const request = useRef<StoredJournalDraft['request']>(stored?.request ?? null);
  const epoch = useRef(journalDraftEpoch()); const latest = useRef(input); latest.current = input;
  const persist = () => saveJournalDraft(key, { input, baseVersion: null, updatedAt: Date.now(), request: request.current }, epoch.current);
  useEffect(() => {
    lifetime.current = new AbortController();
    return () => {
      lifetime.current.abort();
      if (latest.current.content || latest.current.mediaIds.length) saveJournalDraft(key, { input: latest.current, baseVersion: null, updatedAt: Date.now(), request: request.current }, epoch.current);
    };
  }, [key]);
  useEffect(() => {
    if (!input.content && !input.mediaIds.length) return;
    const timer = setTimeout(() => { if (!saveJournalDraft(key, { input, baseVersion: null, updatedAt: Date.now(), request: request.current }, epoch.current)) setError('浏览器无法保留草稿，请及时保存'); }, 300);
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => { clearTimeout(timer); window.removeEventListener('beforeunload', guard); };
  }, [input, key]);
  async function save() {
    if (busy || !input.content.trim()) return;
    const fingerprint = JSON.stringify([null, null, input]);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: journalKey(), targetId: null, version: null };
    persist(); setBusy(true); setError('');
    try {
      const saved = await journalApi.create(input, request.current.key, AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(20000)]));
      if (lifetime.current.signal.aborted) return;
      latest.current = { ...input, content: '', mediaIds: [] }; removeJournalDraft(key); request.current = null;
      setInput(current => ({ ...current, content: '', title: '', tags: [], mediaIds: [], coverMediaId: null, localTime: journalTime() })); onSaved(saved);
    } catch (cause) { if (!lifetime.current.signal.aborted) setError(cause instanceof Error ? cause.message : '保存失败，草稿保留'); }
    finally { if (!lifetime.current.signal.aborted) setBusy(false); }
  }
  return <section className={styles.quickComposer} aria-label="快速随手记">
    <div className={styles.sectionHeading}><h3>记下此刻</h3><button type="button" disabled={busy} onClick={() => setPreview(value => !value)}>{preview ? '继续编辑' : 'Markdown 预览'}</button></div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {preview ? <div className={styles.preview}><JournalMarkdown content={input.content || '还没有写下内容。'} mediaIds={input.mediaIds} /></div>
      : <textarea aria-label="随手记正文" placeholder="一闪而过的想法、今天的小确幸… 支持 Markdown" maxLength={20000} value={input.content} disabled={busy} onChange={event => { setInput(current => ({ ...current, content: event.target.value })); setError(''); }} />}
    <footer><fieldset disabled={busy} className={styles.quickDate}><span>日期</span><JournalDatePicker value={input.journalDate} onChange={value => setInput(current => ({ ...current, journalDate: value }))} /></fieldset><div className={styles.actions}>
      <button type="button" className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={() => { persist(); onExpand(); }}>图片 / 标签 / 更多信息</button>
      <button type="button" className={styles.primary} data-module-button="primary" disabled={busy || !input.content.trim()} onClick={() => void save()}>{busy ? '保存中…' : '保存随手记'}</button>
    </div></footer>
  </section>;
}

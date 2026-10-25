import { useEffect, useRef, useState } from 'react';
import type { PersonalResource } from '@orulink/shared';
import { IconCheck, IconChevronDown, IconClose, IconFolder, IconSearch } from '@/components/Icons';
import { archiveApi } from './api';
import { ArchivePanel, useArchivePopover } from './floating';
import styles from './ResourcesPage.module.css';

export function RelatedFilesPicker({ value, onChange, disabled = false }: { value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const popover = useArchivePopover(0, 430), [items, setItems] = useState<PersonalResource[]>([]), [selected, setSelected] = useState<PersonalResource[]>([]), [query, setQuery] = useState(''), [cursor, setCursor] = useState<string | null>(null), [next, setNext] = useState<string | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [revision, setRevision] = useState(0), search = useRef<HTMLInputElement>(null);
  const selectionKey = value.join('|');
  useEffect(() => {
    if (!value.length) { setSelected([]); return; }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(new DOMException('关联资料读取超时', 'TimeoutError')), 15000);
    void Promise.all(value.map(id => archiveApi.resource(id, controller.signal))).then(records => { if (!controller.signal.aborted) setSelected(records); }).catch(cause => { if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') setError(cause instanceof Error ? cause.message : '关联资料读取失败'); }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [selectionKey, revision]);
  useEffect(() => {
    if (!popover.open) return;
    if (disabled) { popover.setOpen(false); return; }
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(new DOMException('资料列表读取超时', 'TimeoutError')), 15000); setBusy(true); setError('');
    const timer = setTimeout(() => {
      void archiveApi.resources(new URLSearchParams({ kind: 'file', q: query.trim(), limit: '50', ...(cursor ? { cursor } : {}) }), controller.signal).then(page => {
        if (!controller.signal.aborted) { setItems(old => cursor ? [...old, ...page.items.filter(item => !old.some(existing => existing.id === item.id))] : page.items); setNext(page.nextCursor); }
      }).catch(cause => { if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') setError(cause instanceof Error ? cause.message : '资料列表读取失败'); }).finally(() => { clearTimeout(timeout); if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') setBusy(false); });
    }, query ? 200 : 0);
    return () => { clearTimeout(timer); clearTimeout(timeout); controller.abort(); };
  }, [popover.open, query, cursor, revision, disabled]);
  useEffect(() => { if (popover.open) search.current?.focus({ preventScroll: true }); }, [popover.open]);
  const caption = selected.map(item => item.title).slice(0, 2).join('、');
  return <div ref={popover.root} className={styles.relatedPicker}>
    <button ref={popover.trigger} type="button" className={styles.selectTrigger} data-module-field aria-label="关联已有资料" aria-haspopup="listbox" aria-expanded={popover.open} aria-controls={popover.open ? popover.id : undefined} disabled={disabled} onClick={() => popover.setOpen(open => !open)} onKeyDown={e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); popover.setOpen(true); } }}><IconFolder size={18} /><span>{value.length ? caption || `已选择 ${value.length} 份资料` : '选择已有资料，可多选'}</span>{value.length > 0 && <small>{value.length} 份</small>}<IconChevronDown size={17} /></button>
    {value.length > 0 && <div className={styles.selectedResources}>{value.map(id => <span key={id}>{selected.find(item => item.id === id)?.title ?? '正在读取资料名称…'}<button type="button" aria-label={`取消关联${selected.find(item => item.id === id)?.title ?? id}`} disabled={disabled} onClick={() => onChange(value.filter(item => item !== id))}><IconClose size={13} /></button></span>)}</div>}
    <ArchivePanel popover={popover} label="选择关联资料" multi className={styles.relatedPanel}><div className={styles.panelSearch}><IconSearch size={16} /><input ref={search} aria-label="筛选可关联资料" value={query} maxLength={100} placeholder="可直接勾选；资料较多时再筛选" onChange={e => { setQuery(e.target.value); setCursor(null); }} /></div><p className={styles.optionGroup}>已登记的资料 · 最多关联 20 份</p><div className={styles.relatedOptions}>
      {items.map(item => <button key={item.id} type="button" role="option" aria-selected={value.includes(item.id)} disabled={disabled || (!value.includes(item.id) && value.length >= 20)} className={styles.relatedOption} onClick={() => onChange(value.includes(item.id) ? value.filter(id => id !== item.id) : [...value, item.id])}><span className={styles.selectionBox}>{value.includes(item.id) && <IconCheck size={14} />}</span><span className={styles.relatedOptionText}><strong>{item.title}</strong><small>{item.category} · {(item.fileType ?? '文件').toUpperCase()}</small></span></button>)}
    </div>{busy && <p className={styles.panelHint} role="status">正在读取你的资料…</p>}{!busy && !error && !items.length && <p className={styles.panelHint}>没有匹配的资料。可先保存成果，再登记资料后关联。</p>}{error && <div className={styles.fieldError} role="alert">{error}<button type="button" onClick={() => setRevision(value => value + 1)}>重试</button></div>}{next && <button type="button" className={styles.textButton} disabled={busy} onClick={() => setCursor(next)}>加载更多资料</button>}<div className={styles.panelActions}><button type="button" className={styles.textButton} disabled={disabled || !value.length} onClick={() => onChange([])}>清除关联</button><button type="button" className={styles.primaryButton} data-module-button="primary" onClick={popover.close}>完成选择</button></div></ArchivePanel>
  </div>;
}

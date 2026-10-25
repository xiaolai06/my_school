import { lockBodyScroll } from '@/lib/scrollLock';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { IconChevronDown, IconClose, IconSearch } from '@/components/Icons';
import { JournalDatePicker, JournalTimePicker } from '@/features/journal/JournalControls';
import { copyOrganizationText } from './sharing';
import styles from './OrganizationsPage.module.css';

const DialogContext = createContext<{ close: () => void; busy: boolean } | null>(null);
export const useOrganizationDialog = () => useContext(DialogContext);
export function OrganizationModal({ title, children, onClose, busy = false, compact = false }: { title: string; children: ReactNode; onClose: () => void; busy?: boolean; compact?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null, dialog = ref.current;
    dialog?.showModal();
    const unlock = lockBodyScroll();
    return () => { dialog?.close(); unlock(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return createPortal(<dialog data-module-dialog ref={ref} aria-labelledby={titleId} className={`${styles.modal} ${compact ? styles.compactModal : ''}`} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className={styles.modalHeader}><h2 id={titleId}>{title}</h2><button type="button" className={styles.iconButton} aria-label="关闭组织窗口" disabled={busy} onClick={onClose}><IconClose size={20}/></button></header>
    <div className={styles.modalBody}><DialogContext.Provider value={{ close: onClose, busy }}>{children}</DialogContext.Provider></div>
  </dialog>, document.body);
}

export interface OrganizationOption { value: string; label: string; disabled?: boolean }
export function OrganizationSelect({ label, value, options, onChange, disabled = false, searchable = false, renderOption, renderValue }: {
  label: string; value: string; options: OrganizationOption[]; onChange: (value: string) => void; disabled?: boolean; searchable?: boolean;
  renderOption?: (option: OrganizationOption) => ReactNode; renderValue?: (option: OrganizationOption) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), id = useId();
  const [open, setOpen] = useState(false), [search, setSearch] = useState(''), [position, setPosition] = useState<CSSProperties>({});
  const visible = options.filter(option => !search || option.label.toLowerCase().includes(search.toLowerCase()));
  const selected = options.find(option => option.value === value);
  const contains = (node: EventTarget | null) => node instanceof Node && (root.current?.contains(node) || panel.current?.contains(node));
  const close = () => { setOpen(false); trigger.current?.focus({preventScroll:true}); };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => { const rect = trigger.current?.getBoundingClientRect(); if (!rect) return; const width = Math.min(Math.max(rect.width, searchable ? 300 : 220), innerWidth - 24), height = Math.min(380, 16 + visible.length * (searchable ? 62 : 44) + (searchable ? 55 : 0)); const below = innerHeight - rect.bottom; const top = below >= Math.min(height, 220) ? rect.bottom + 6 : Math.max(12, rect.top - height - 6); setPosition({ position: 'fixed', width, left: Math.max(12, Math.min(rect.left, innerWidth - width - 12)), top, maxHeight: Math.max(110, Math.min(380, innerHeight - top - 12)) }); };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, visible.length, searchable]);
  useEffect(() => {
    if (!open) return;
    if (disabled) { setOpen(false); return; }
    const pointer = (event: PointerEvent) => { if (!contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', pointer);
    const focus = searchable ? panel.current?.querySelector<HTMLInputElement>('input') : panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)') ?? panel.current?.querySelector<HTMLButtonElement>('[role="option"]:not(:disabled)');
    focus?.focus({preventScroll:true});
    return () => document.removeEventListener('pointerdown', pointer);
  }, [open, disabled, searchable]);
  const blur = (next: EventTarget | null) => { if (!contains(next)) setOpen(false); };
  return <div ref={root} className={styles.selectControl} onBlur={event => blur(event.relatedTarget)}>
    <button ref={trigger} type="button" data-module-field className={`${styles.selectTrigger} ${renderValue ? styles.organizationTrigger : ''}`} disabled={disabled} aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { setSearch(''); setOpen(current => !current); }} onKeyDown={event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setOpen(true); } }}>
      <span>{selected ? renderValue?.(selected) ?? selected.label : '请选择'}</span><IconChevronDown size={17}/>
    </button>
    {open && createPortal(<div ref={panel} className={styles.selectPanel} data-campus-popup style={position} onBlur={event => blur(event.relatedTarget)} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key === 'Tab') { setOpen(false); trigger.current?.focus({preventScroll:true}); return; }
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')], index = items.indexOf(document.activeElement as HTMLButtonElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && items.length) { event.preventDefault(); const target = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index < 0 ? event.key === 'ArrowUp' ? items.length - 1 : 0 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; const item=items[target];item?.focus({preventScroll:true});const list=panel.current?.querySelector<HTMLElement>('[role="listbox"]');if(item&&list){const bounds=item.getBoundingClientRect(),viewport=list.getBoundingClientRect();if(bounds.top<viewport.top)list.scrollTop-=viewport.top-bounds.top;else if(bounds.bottom>viewport.bottom)list.scrollTop+=bounds.bottom-viewport.bottom;} }
    }}>
      {searchable && <label className={styles.menuSearch}><IconSearch size={16}/><input aria-label={`搜索${label}`} placeholder="搜索组织名称" value={search} onChange={event => setSearch(event.target.value)}/></label>}
      <div id={id} role="listbox" aria-label={label} className={styles.selectOptions}>{visible.map(option => <button type="button" key={option.value} role="option" tabIndex={-1} aria-selected={option.value === value} disabled={option.disabled} onClick={() => { onChange(option.value); close(); }}>
        <span>{renderOption?.(option) ?? option.label}</span>{option.value === value && <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>}
      </button>)}</div>{!visible.length && <p className={styles.hint}>没有匹配的组织</p>}
    </div>, trigger.current?.closest('dialog') ?? document.body)}
  </div>;
}

export function OrganizationSection({ title, children, actions, count, defaultOpen = true, className = '', disabled = false, collapsible = true, scrollable = false }: { title: string; children: ReactNode; actions?: ReactNode; count?: number; defaultOpen?: boolean; className?: string; disabled?: boolean; collapsible?: boolean; scrollable?: boolean }) {
  const [open, setOpen] = useState(defaultOpen), id = useId();
  return <section className={`${styles.section} ${className}`} data-organization-section>
    <div className={styles.sectionTitle}><h2>{title}{count !== undefined && <span className={styles.sectionCount}>{count}</span>}</h2><div className={styles.sectionActions}>{actions}{collapsible&&<button type="button" className={styles.collapseButton} aria-expanded={open} aria-controls={id} aria-label={`${open ? '收起' : '展开'}${title}`} disabled={disabled} onClick={() => setOpen(value => !value)}><IconChevronDown size={16}/><span>{open ? '收起' : '展开'}</span></button>}</div></div>
    <div id={id} hidden={collapsible&&!open} className={`${styles.sectionBody} ${scrollable?styles.panelScroll:''}`} role={scrollable?'region':undefined} aria-label={scrollable?`${title}内容`:undefined} tabIndex={scrollable?0:undefined}>{children}</div>
  </section>;
}

export function OrganizationCopyField({ label, value, compact = false }: { label: string; value: string; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null), [status, setStatus] = useState('');
  useEffect(() => { setStatus(''); }, [value]);
  return <div className={`${styles.copyField} ${compact ? styles.compactCopyField : ''}`} data-copy-field={label}><label>{label}<input ref={input} aria-label={label} readOnly value={value} onFocus={event => event.currentTarget.select()}/></label><button type="button" className={styles.secondary} data-module-button="secondary" aria-label={`复制${label}`} onClick={() => { setStatus(''); void copyOrganizationText(value).then(() => setStatus('已复制')).catch(cause => { input.current?.focus(); input.current?.select(); setStatus(cause instanceof Error ? cause.message : '请手动复制'); }); }}>复制</button>{status && <span role="status" className={styles.copyStatus}>{status}</span>}</div>;
}

export function OrganizationDateTime({ label, value, onChange, name, disabled = false }: { label: string; value: string; onChange: (value: string) => void; name?: string; disabled?: boolean }) {
  const [date = '', time = ''] = value.split('T');
  return <div className={styles.dateTime}><fieldset disabled={disabled} aria-label={label}><JournalDatePicker label={`${label}日期`} value={date} onChange={date => onChange(date ? `${date}T${time || '09:00'}` : '')}/><JournalTimePicker value={time || null} onChange={time => onChange(date ? `${date}T${time || '00:00'}` : '')}/></fieldset>{name && <input type="hidden" name={name} value={value}/>}</div>;
}

import { lockBodyScroll } from '@/lib/scrollLock';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowLeft, IconArrowRight, IconCalendar, IconCheck, IconChevronDown, IconClose, IconPlus } from '@/components/Icons';
import { ledgerDay, ledgerFilterSchema } from '@orulink/shared';
import { monthRange } from './model';
import styles from './LedgerPage.module.css';

export function LedgerModal({ title, description, children, onClose, busy = false, compact = false }: { title: string; description?: string; children: ReactNode; onClose: () => void; busy?: boolean; compact?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current; dialog?.showModal();
    const unlock = lockBodyScroll();
    return () => { dialog?.close(); unlock(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return createPortal(<dialog data-module-dialog ref={ref} className={`${styles.modal} ${compact ? styles.compactModal : ''}`} aria-labelledby={id} aria-describedby={description ? `${id}-desc` : undefined}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div className={styles.modalHeader}><div><h2 id={id}>{title}</h2>{description && <p id={`${id}-desc`}>{description}</p>}</div>
      <button type="button" className={styles.iconButton} aria-label="关闭弹框" onClick={onClose} disabled={busy}><IconClose /></button></div>
    {children}
  </dialog>, document.body);
}

function useOutside(open: boolean, close: () => void, ref: React.RefObject<HTMLDivElement | null>) {
  const closeRef = useRef(close); closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const handler = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) closeRef.current(); };
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [open, ref]);
}
export interface LedgerOption { value: string; label: string; displayLabel?: string; disabled?: boolean }
export function LedgerSelect({ label, value, options, onChange, disabled = false }: { label: string; value: string; options: LedgerOption[]; onChange: (value: string) => void; disabled?: boolean }) {
  const [open,setOpen]=useState(false);const [position,setPosition]=useState<CSSProperties>({position:'fixed',visibility:'hidden'});const ref=useRef<HTMLDivElement>(null);const menu=useRef<HTMLDivElement>(null);const trigger=useRef<HTMLButtonElement>(null);const id=useId();
  const selected = options.find(option => option.value === value);
  const displayLabel = selected?.displayLabel ?? selected?.label ?? '请选择';
  const contains=(node:EventTarget|null)=>node instanceof Node&&(ref.current?.contains(node)||menu.current?.contains(node));
  useLayoutEffect(()=>{if(!open)return;const place=()=>{const r=trigger.current?.getBoundingClientRect();if(!r)return;const width=Math.min(Math.max(180,r.width),innerWidth-24);const height=Math.min(260,options.length*44+16);const top=innerHeight-r.bottom>height?r.bottom+5:Math.max(12,r.top-height-5);setPosition({position:'fixed',left:Math.max(12,Math.min(r.left,innerWidth-width-12)),top,width,maxHeight:Math.min(height,innerHeight-top-12)});};place();window.addEventListener('resize',place);window.addEventListener('scroll',place,true);return()=>{window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};},[open,options.length]);
  useEffect(() => {
    if (!open) return;
    if (disabled) { setOpen(false); return; }
    const outside = (event: PointerEvent) => { if (!contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    // Position the portal before moving focus, and retain the page's scroll position.
    const focusFrame = requestAnimationFrame(() => {
      const list = menu.current;
      const option = list?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)')
        ?? list?.querySelector<HTMLButtonElement>('[role="option"]:not(:disabled)');
      option?.focus({ preventScroll: true });
      if (list && option) {
        const top = option.offsetTop, bottom = top + option.offsetHeight;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
      }
    });
    return () => { cancelAnimationFrame(focusFrame); document.removeEventListener('pointerdown', outside); };
  }, [open, disabled]);
  return <div ref={ref} className={styles.controlPopover} data-long-value={displayLabel.length > 10 || undefined} onBlur={event=>{if(!contains(event.relatedTarget))setOpen(false);}}>
    <button ref={trigger} type="button" className={styles.selectTrigger} data-module-field disabled={disabled} aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(value => !value)} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); } }}>
      <span title={selected?.label}>{displayLabel}</span><IconChevronDown size={16} />
    </button>
    {open && createPortal(<div ref={menu} id={id} className={styles.selectMenu} data-campus-popup style={position} role="listbox" aria-label={label} onBlur={event=>{if(!contains(event.relatedTarget))setOpen(false);}} onKeyDown={event => {
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')]; const current = items.indexOf(document.activeElement as HTMLButtonElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; items[index]?.focus(); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>{options.map(option => <button key={option.value} type="button" role="option" aria-selected={option.value === value} disabled={option.disabled} onClick={() => { onChange(option.value); setOpen(false); trigger.current?.focus(); }}>
      <span>{option.label}</span>{option.value === value && <IconCheck size={16} />}
    </button>)}</div>,trigger.current?.closest('dialog')??document.body)}
  </div>;
}

const monthOf = (value: string) => value.slice(0, 7);
const monthShift = (month: string, delta: number) => { const [year = 0, number = 0] = month.split('-').map(Number); return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7); };
export function LedgerDatePicker({ label, value, onChange, min = '2000-01-01', max = '2100-12-31' }: { label: string; value: string; onChange: (value: string) => void; min?: string; max?: string }) {
  const [open, setOpen] = useState(false); const [month, setMonth] = useState(monthOf(value)); const [cursor, setCursor] = useState(value);
  const [monthView, setMonthView] = useState(false); const ref = useRef<HTMLDivElement>(null); const trigger = useRef<HTMLButtonElement>(null); const id = useId();
  useOutside(open, () => setOpen(false), ref);
  useEffect(() => { if (open && !monthView) ref.current?.querySelector<HTMLButtonElement>(`[data-day="${cursor}"]`)?.focus(); }, [open, cursor, month, monthView]);
  const [year = 0, number = 0] = month.split('-').map(Number);
  const weekday = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7; const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const select = (date: string) => { onChange(date); setOpen(false); trigger.current?.focus(); };
  return <div ref={ref} className={styles.controlPopover} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => { setMonth(monthOf(value)); setCursor(value); setMonthView(false); setOpen(v => !v); }}>
      <IconCalendar size={17} /><span>{value.replaceAll('-', ' / ')}</span><IconChevronDown size={15} />
    </button>
    {open && <div id={id} role="dialog" aria-label={`${label}日历`} className={styles.calendar} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}><div className={styles.calendarHeader}>
      <button type="button" className={styles.iconButton} aria-label={monthView ? '上一年' : '上个月'} disabled={monthView ? year <= 2000 : month <= monthOf(min)} onClick={() => setMonth(monthShift(month, monthView ? -12 : -1))}><IconArrowLeft size={16} /></button>
      <button type="button" onClick={() => setMonthView(v => !v)} aria-label="选择月份">{year} 年{!monthView && ` ${number} 月`}<IconChevronDown size={14} /></button>
      <button type="button" className={styles.iconButton} aria-label={monthView ? '下一年' : '下个月'} disabled={monthView ? year >= 2100 : month >= monthOf(max)} onClick={() => setMonth(monthShift(month, monthView ? 12 : 1))}><IconArrowRight size={16} /></button>
    </div>
      {monthView ? <div className={styles.monthGrid}>{Array.from({ length: 12 }, (_, index) => { const m = `${year}-${String(index + 1).padStart(2, '0')}`; return <button type="button" key={m} disabled={m < monthOf(min) || m > monthOf(max)} onClick={() => { const date = monthOf(value) === m ? value : `${m}-01`; setMonth(m); setCursor(date < min ? min : date > max ? max : date); setMonthView(false); }} className={m === monthOf(value) ? styles.daySelected : ''}>{index + 1} 月</button>; })}</div> : <>
        <div className={styles.weekdays}>{['一','二','三','四','五','六','日'].map(day => <span key={day}>{day}</span>)}</div>
        <div className={styles.dayGrid} role="group" aria-label={`${year}年${number}月`} onKeyDown={event => {
          if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
          event.preventDefault(); const active = (document.activeElement as HTMLElement).dataset.day; if (active) {
            const w = (new Date(active).getUTCDay() + 6) % 7; const delta = event.key === 'Home' ? -w : event.key === 'End' ? 6 - w : ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string,number>)[event.key] ?? 0;
            const date = new Date(Date.parse(active) + delta * 86_400_000).toISOString().slice(0,10); if (date >= min && date <= max) { setCursor(date); setMonth(monthOf(date)); }
          }
        }}>
          {Array.from({ length: weekday }, (_, index) => <span key={`blank-${index}`} />)}
          {Array.from({ length: days }, (_, index) => { const date = `${month}-${String(index + 1).padStart(2, '0')}`; return <button type="button" key={date} data-day={date} aria-label={date} aria-pressed={date === value} disabled={date < min || date > max} className={`${date === value ? styles.daySelected : ''} ${date === ledgerDay(new Date().toISOString()) ? styles.today : ''}`} onFocus={() => setCursor(date)} onClick={() => select(date)}>{index + 1}</button>; })}
        </div></>}
      <div className={styles.calendarFooter}><span>周一为一周起点</span><button type="button" onClick={() => { const today = ledgerDay(new Date().toISOString()); if (today >= min && today <= max) select(today); }} disabled={ledgerDay(new Date().toISOString()) < min || ledgerDay(new Date().toISOString()) > max}>今天</button></div>
    </div>}
  </div>;
}

export function LedgerPeriodPicker({startDate,endDate,onChange,label='选择账本期间'}:{startDate:string;endDate:string;onChange:(start:string,end:string)=>void;label?:string}) {
  const [open,setOpen]=useState(false);const [start,setStart]=useState(startDate);const [end,setEnd]=useState(endDate);const [error,setError]=useState('');const ref=useRef<HTMLDivElement>(null);const trigger=useRef<HTMLButtonElement>(null);
  useOutside(open,()=>setOpen(false),ref);
  useEffect(()=>{setStart(startDate);setEnd(endDate);setError('');},[startDate,endDate]);
  return <div ref={ref} className={styles.controlPopover} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus();}}}>
    <button ref={trigger} type="button" className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={()=>setOpen(value=>!value)}><IconCalendar size={18}/><span>{startDate.replaceAll('-','.')} — {endDate.slice(5).replace('-','.')}</span><IconChevronDown size={16}/></button>
    {open&&<div className={styles.periodPanel} data-campus-popup role="dialog" aria-label="自定义账本期间"><div className={styles.periodPresets}>{([['本月',0],['上月',-1]] as const).map(([name,offset])=><button type="button" key={name} className={styles.textButton} onClick={()=>{const range=monthRange(offset);onChange(range[0],range[1]);setOpen(false);trigger.current?.focus();}}>{name}</button>)}</div><div className={styles.formGrid}><LedgerField label="开始日期"><LedgerDatePicker label="筛选开始日期" value={start} onChange={setStart}/></LedgerField><LedgerField label="结束日期"><LedgerDatePicker label="筛选结束日期" value={end} onChange={setEnd}/></LedgerField></div>{error&&<p className={styles.formError} role="alert">{error}</p>}<div className={styles.periodActions}><button type="button" className={styles.secondaryButton} data-module-button="secondary" onClick={()=>{setOpen(false);trigger.current?.focus();}}>取消</button><button type="button" className={styles.primaryButton} data-module-button="primary" onClick={()=>{const parsed=ledgerFilterSchema.safeParse({startDate:start,endDate:end});if(!parsed.success){setError(parsed.error.issues[0]?.message??'请核对日期');return;}onChange(start,end);setOpen(false);trigger.current?.focus();}}>应用期间</button></div></div>}
  </div>;
}

export function LedgerField({ label, hint, children, wide = false }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return <div className={`${styles.field} ${wide ? styles.fieldWide : ''}`}><span className={styles.fieldLabel}>{label}</span>{children}{hint && <span className={styles.fieldHint}>{hint}</span>}</div>;
}
export function LedgerTags({ value, onChange, suggestions = [], label = '标签' }: { value: string[]; onChange: (value: string[]) => void; suggestions?: string[]; label?: string }) {
  const [draft, setDraft] = useState(''); const [error, setError] = useState('');
  const add = (text = draft) => {
    const tag = text.trim().replace(/^#+\s*/,''); if (!tag) return;
    if (tag.length > 20 || value.length >= 10) { setError('标签最多 10 个，每个不超过 20 字'); return; }
    if (!value.includes(tag)) onChange([...value, tag]); setDraft(''); setError('');
  };
  return <div className={styles.tagControl}><div className={styles.tagInput}>
    {value.map(tag => <span key={tag} className={styles.tag}>{tag.replace(/^#+\s*/,'')}<button type="button" aria-label={`移除标签${tag}`} onClick={() => onChange(value.filter(v => v !== tag))}><IconClose size={12} /></button></span>)}
    <input aria-label={label} value={draft} placeholder={value.length ? '继续添加' : '输入标签，回车添加'} maxLength={21} onChange={e => { setDraft(e.target.value); setError(''); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
    <button type="button" aria-label="添加标签" onClick={() => add()}><IconPlus size={16} /></button>
  </div>{error && <span className={styles.error} role="alert">{error}</span>}
    <div className={styles.tagSuggestions}>{[...new Set(suggestions)].filter(tag => !value.includes(tag)).slice(0, 8).map(tag => <button key={tag} type="button" onClick={() => add(tag)}>+ {tag}</button>)}</div>
  </div>;
}

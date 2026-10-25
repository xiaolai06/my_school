import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { journalToday } from '@orulink/shared';
import { IconArrowLeft, IconArrowRight, IconCalendar, IconCheck, IconChevronDown, IconClose } from '@/components/Icons';
import styles from './JournalPage.module.css';

export interface JournalOption { value: string; label: string }
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLDivElement | null>) {
  const latest = useRef(close); latest.current = close;
  useEffect(() => {
    if (!open) return;
    const listener = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) latest.current(); };
    document.addEventListener('pointerdown', listener);
    return () => document.removeEventListener('pointerdown', listener);
  }, [open, ref]);
}
// Fixed panels escape the independently scrolling calendar and editor rails.
function useFloatingPanel(open: boolean, anchor: React.RefObject<HTMLElement | null>, width: number, preferredHeight = 330) {
  const [position, setPosition] = useState<React.CSSProperties>({});
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const bounds = anchor.current?.getBoundingClientRect(); if (!bounds) return;
      const panelWidth = Math.min(width || Math.max(280, bounds.width), window.innerWidth - 32);
      const below = window.innerHeight - bounds.bottom - 22, above = bounds.top - 22;
      const upwards = below < preferredHeight && above > below;
      const height = Math.min(preferredHeight, Math.max(160, upwards ? above : below));
      const top = upwards ? Math.max(16, bounds.top - height - 6) : bounds.bottom + 6;
      setPosition({ position: 'fixed', left: Math.max(16, Math.min(bounds.left, window.innerWidth - panelWidth - 16)), right: 'auto', top,
        width: panelWidth, minWidth: 0, maxWidth: panelWidth, maxHeight: Math.max(160, Math.min(height, window.innerHeight - top - 16)) });
    };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, anchor, width, preferredHeight]);
  return position;
}
export function JournalSelect({ label, value, options, onChange, placeholder = '请选择', columns = 1, searchable = false, searchPlaceholder = '输入文字，快速查找', disabled = false }: {
  label: string; value: string; options: JournalOption[]; onChange: (value: string) => void; placeholder?: string; columns?: number; searchable?: boolean; searchPlaceholder?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false); const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null); const trigger = useRef<HTMLButtonElement>(null); const id = useId();
  const floating = useFloatingPanel(open, trigger, columns > 1 ? columns > 3 ? 260 : 230 : 0);
  useDismiss(open, () => setOpen(false), ref);
  const visible = options.filter(option => !search || option.label.includes(search));
  useEffect(() => {
    if (!open) return;
    if (searchable) ref.current?.querySelector<HTMLInputElement>('input')?.focus();
    else ref.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, searchable]);
  return <div ref={ref} className={styles.controlPopover} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
    <button ref={trigger} type="button" className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
      onClick={() => { setSearch(''); setOpen(current => !current); }} onKeyDown={event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setOpen(true); } }}>
      <span>{options.find(option => option.value === value)?.label ?? placeholder}</span><IconChevronDown size={16} />
    </button>
    {open ? <div className={styles.selectPanel} data-campus-popup style={floating}>
      {searchable ? <input aria-label={`搜索${label}`} placeholder={searchPlaceholder} inputMode={label === '选择年份' ? 'numeric' : 'text'} value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); ref.current?.querySelector<HTMLButtonElement>('[role="option"]')?.focus(); }
      }} /> : null}
      <div id={id} className={styles.selectMenu} data-campus-popup role="listbox" aria-label={label} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} onKeyDown={event => {
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')]; const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step || event.key === 'Home' || event.key === 'End') { event.preventDefault(); items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length]?.focus(); }
      }}>{visible.map(option => <button key={option.value} type="button" role="option" aria-selected={value === option.value} onClick={() => { onChange(option.value); setOpen(false); trigger.current?.focus(); }}>
        <span>{option.label}</span>{value === option.value && columns === 1 ? <IconCheck size={16} /> : null}
      </button>)}</div>{!visible.length ? <p className={styles.hint}>没有匹配的选项</p> : null}
    </div> : null}
  </div>;
}
const yearOptions = Array.from({ length: 101 }, (_, i) => ({ value: String(2000 + i), label: `${2000 + i} 年` }));
const monthOptions = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1).padStart(2, '0'), label: `${i + 1} 月` }));
export function JournalMonthNavigation({ month, onChange }: { month: string; onChange: (month: string) => void }) {
  const year = month.slice(0, 4); const number = month.slice(5);
  const move = (delta: number) => onChange(new Date(Date.UTC(Number(year), Number(number) - 1 + delta, 1)).toISOString().slice(0, 7));
  return <div className={styles.monthNavigation}>
    <button type="button" className={styles.iconButton} disabled={month <= '2000-01'} aria-label="上个月" onClick={() => move(-1)}><IconArrowLeft size={16} /></button>
    <JournalSelect label="选择年份" value={year} options={yearOptions} searchable searchPlaceholder="输入年份，快速定位" columns={3} onChange={value => onChange(`${value}-${number}`)} />
    <JournalSelect label="选择月份" value={number} options={monthOptions} columns={3} onChange={value => onChange(`${year}-${value}`)} />
    <button type="button" className={styles.iconButton} disabled={month >= '2100-12'} aria-label="下个月" onClick={() => move(1)}><IconArrowRight size={16} /></button>
  </div>;
}
export function JournalDatePicker({ label = '日期', value, onChange }: { label?: string; value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false); const [month, setMonth] = useState(value.slice(0, 7) || journalToday().slice(0, 7));
  const ref = useRef<HTMLDivElement>(null); const trigger = useRef<HTMLButtonElement>(null); const id = useId();
  const floating = useFloatingPanel(open, trigger, 350, 460);
  useDismiss(open, () => setOpen(false), ref);
  const [year = 2026, number = 1] = month.split('-').map(Number);
  const offset = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7; const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const choose = (date: string) => { onChange(date); setOpen(false); trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => (ref.current?.querySelector<HTMLButtonElement>(`[data-day="${value || journalToday()}"]`) ?? ref.current?.querySelector<HTMLButtonElement>('[data-day]'))?.focus({ preventScroll:true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return <div ref={ref} className={styles.controlPopover} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => { setMonth(value.slice(0, 7) || journalToday().slice(0, 7)); setOpen(v => !v); }}><IconCalendar size={17} /><span>{value ? value.replaceAll('-', ' / ') : '选择日期'}</span><IconChevronDown size={15} /></button>
    {open ? <div id={id} className={styles.datePanel} data-campus-popup style={floating} role="dialog" aria-label={`${label}日历`} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}><JournalMonthNavigation month={month} onChange={setMonth} />
      <div className={styles.calendarGrid} role="group" aria-label={`${year}年${number}月`} onKeyDown={event => {
        const active = (document.activeElement as HTMLElement).dataset.day;
        if (!active || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); const weekday = (new Date(`${active}T00:00:00Z`).getUTCDay() + 6) % 7;
        const delta = event.key === 'Home' ? -weekday : event.key === 'End' ? 6 - weekday : ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key] ?? 0;
        const next = new Date(Date.parse(`${active}T00:00:00Z`) + delta * 86400000).toISOString().slice(0, 10);
        if (next < '2000-01-01' || next > '2100-12-31') return;
        setMonth(next.slice(0, 7)); requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus());
      }}>{['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day} className={styles.weekday}>{day}</span>)}
        {Array.from({ length: offset }, (_, i) => <span key={`blank-${i}`} />)}
        {Array.from({ length: days }, (_, i) => { const date = `${month}-${String(i + 1).padStart(2, '0')}`; return <button type="button" key={date} data-day={date} aria-label={date} aria-pressed={value === date} className={`${value === date ? styles.selectedDay : ''} ${date === journalToday() ? styles.today : ''}`} onClick={() => choose(date)}>{i + 1}</button>; })}
      </div><div className={styles.calendarFoot}><button type="button" onClick={() => choose(journalToday())}>回到今天</button><button type="button" onClick={() => choose('')}>清除日期</button></div>
    </div> : null}
  </div>;
}
export function JournalTimePicker({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const [hours = '', minutes = ''] = (value ?? '').split(':');
  return <div className={styles.timePicker}>
    <JournalSelect label="选择小时" value={hours} placeholder="时" columns={4} options={Array.from({ length: 24 }, (_, i) => ({ value: String(i).padStart(2, '0'), label: String(i).padStart(2, '0') }))} onChange={hour => onChange(`${hour}:${minutes || '00'}`)} />
    <span>:</span><JournalSelect label="选择分钟" value={minutes} placeholder="分" columns={5} options={Array.from({ length: 60 }, (_, i) => ({ value: String(i).padStart(2, '0'), label: String(i).padStart(2, '0') }))} onChange={minute => onChange(`${hours || '00'}:${minute}`)} />
    <button className={styles.iconButton} type="button" aria-label="清除时间" onClick={() => onChange(null)}><IconClose size={14} /></button>
  </div>;
}
export function JournalWeather({ value, onChange, options }: { value: string | null; onChange: (value: string | null) => void; options: readonly string[] }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null); const input = useRef<HTMLInputElement>(null); const id = useId();
  const floating = useFloatingPanel(open, input, 180);
  useDismiss(open, () => setOpen(false), ref);
  return <div ref={ref} className={styles.controlPopover} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <div className={styles.weatherInput}><input ref={input} aria-label="天气" value={value ?? ''} maxLength={50} placeholder="选择或自己填写" onChange={event => onChange(event.target.value || null)} onFocus={() => setOpen(true)} onKeyDown={event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('[role="option"]')?.focus()); }
      if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
    }} /><button type="button" aria-label="选择天气" aria-haspopup="listbox" aria-controls={open ? id : undefined} aria-expanded={open} onClick={() => setOpen(v => !v)}><IconChevronDown size={16} /></button></div>
    {open ? <div className={styles.selectPanel} data-campus-popup style={floating}><div id={id} role="listbox" aria-label="天气选项" className={styles.selectMenu} data-campus-popup onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); input.current?.focus(); }
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]; const index = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
    }}>{['', ...options].map(weather => <button type="button" key={weather} role="option" aria-selected={(value ?? '') === weather} onClick={() => { onChange(weather || null); setOpen(false); }}>{weather || '不记录天气'}{(value ?? '') === weather ? <IconCheck size={16} /> : null}</button>)}</div></div> : null}
  </div>;
}

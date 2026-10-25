import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { IconCheck, IconChevronDown, IconFolder } from './Icons';
import styles from './Choice.module.css';

export interface ChoiceOption { value: string; label: string; disabled?: boolean; group?:string; groupId?:string; searchText?:string }
/** Portal escapes container-query/scroll clipping, but remains in a modal's accessible top layer. */
export function Choice({ label, value, options, onChange, disabled = false, id: triggerId, describedBy, invalid = false, searchable = false, onOpen, appearance='rounded' }: {
  label: string; value: string; options: ChoiceOption[]; onChange: (value: string) => void; disabled?: boolean; onOpen?:()=>void;
  id?: string; describedBy?: string; invalid?: boolean; searchable?: boolean; appearance?:'underline'|'rounded'|'compact'|'robot';
}) {
  const ref = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  const [open, setOpen] = useState(false), [position, setPosition] = useState<CSSProperties>({}), [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const filtered = options.filter(option => !searchable || `${option.label} ${option.searchText??''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const groups=[...new Set(filtered.map(option=>option.groupId??option.group??''))];
  const contains = (node: EventTarget | null) => node instanceof Node && (ref.current?.contains(node) || menu.current?.contains(node));
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  const focusItem = (node: HTMLElement | null | undefined) => {
    node?.focus({ preventScroll: true });
    const panel = menu.current;
    if (!node || !panel || !panel.contains(node)) return;
    const item = node.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
    if (item.top < bounds.top + 8) panel.scrollTop -= bounds.top + 8 - item.top;
    else if (item.bottom > bounds.bottom - 8) panel.scrollTop += item.bottom - bounds.bottom + 8;
  };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = trigger.current?.getBoundingClientRect(); if (!r) return;
      const groupCount=new Set(options.filter(option=>option.group).map(option=>option.groupId??option.group)).size;
      const width = Math.min(appearance === 'rounded' || appearance === 'robot' ? r.width : Math.max(280, r.width), innerWidth - 32), height = Math.min(360, Math.max(120, options.length * 46 + groupCount * 34 + (searchable ? 68 : 16)));
      const below = innerHeight - r.bottom - 22, above = r.top - 22;
      const upwards = below < height && above > below;
      const availableHeight = Math.min(height, Math.max(120, upwards ? above : below));
      const top = upwards ? Math.max(16, r.top - availableHeight - 6) : r.bottom + 6;
      setPosition({ position: 'fixed', left: Math.max(16, Math.min(r.left, innerWidth - width - 16)), top, width, maxHeight: Math.min(availableHeight, innerHeight - top - 16) });
    };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, options.length, searchable, appearance]);
  useEffect(() => {
    if (!open) { setQuery(''); return; }
    if (disabled) { setOpen(false); return; }
    const pointer = (event: PointerEvent) => { if (!contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', pointer);
    const frame = requestAnimationFrame(() => focusItem(searchable ? search.current : menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)') ?? menu.current?.querySelector<HTMLButtonElement>('[role="option"]:not(:disabled)')));
    return () => { cancelAnimationFrame(frame); document.removeEventListener('pointerdown', pointer); };
  }, [open, disabled, searchable]);
  const dismissOnBlur = (next: EventTarget | null) => { if (!contains(next)) setOpen(false); };
  return <div ref={ref} className={styles.choice} data-choice-appearance={appearance} onBlur={event => dismissOnBlur(event.relatedTarget)} onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <button type="button" id={triggerId} ref={trigger} className={styles.trigger} data-module-field={appearance==='underline'?true:undefined} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid || undefined} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
      onClick={() => {if(!open)onOpen?.();setOpen(current => !current);}} onKeyDown={event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault();if(!open)onOpen?.();setOpen(true); } }}>
      <span>{options.find(option => option.value === value)?.label ?? '请选择'}</span><IconChevronDown size={16}/>
    </button>
    {open && createPortal(<div ref={menu} className={styles.menu} data-campus-popup data-choice-popup={appearance} style={position} onBlur={event => dismissOnBlur(event.relatedTarget)} onKeyDown={event => {
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')], index = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Tab') { setOpen(false); trigger.current?.focus({ preventScroll: true }); }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        if (event.target === search.current && ['Home', 'End'].includes(event.key)) return;
        event.preventDefault(); if (!items.length) return;
        focusItem(items[event.key === 'Home' || (index < 0 && event.key === 'ArrowDown') ? 0 : event.key === 'End' || index < 0 ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]);
      }
    }}>{searchable && <input ref={search} className={styles.search} data-module-search type="search" aria-label={`${label}搜索`} placeholder="搜索选项…" value={query} onChange={event => setQuery(event.target.value)}/>}
      <div id={id} role="listbox" aria-label={label}>{groups.map(group=>{const name=filtered.find(option=>(option.groupId??option.group??'')===group)?.group;return <div key={group} role={name?'group':undefined} aria-label={name||undefined}>{name?<div className={styles.groupLabel}><IconFolder size={15}/>{name}</div>:null}{filtered.filter(option=>(option.groupId??option.group??'')===group).map(option => <button type="button" key={option.value} role="option" tabIndex={-1} aria-selected={value === option.value} disabled={disabled || option.disabled} onClick={() => { onChange(option.value); close(); }}>
      <span>{option.label}</span>{value === option.value && <IconCheck size={16}/>}</button>)}</div>;})}</div>
      {!filtered.length && <p className={styles.empty} role="status">没有匹配的选项</p>}
    </div>, trigger.current?.closest('dialog') ?? document.body)}
  </div>;
}

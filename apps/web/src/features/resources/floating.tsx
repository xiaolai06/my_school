import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './ResourcesPage.module.css';

const Owners = createContext<string[]>([]);
/** Panels escape scroll rails, but stay inside the current native dialog's accessible top layer. */
export function useArchivePopover(width = 0, preferredHeight = 320) {
  const id = useId(), parents = useContext(Owners), root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [position, setPosition] = useState<CSSProperties>({});
  const contains = (node: EventTarget | null) => node instanceof Node && Boolean(root.current?.contains(node) || panel.current?.contains(node)
    || (node instanceof Element && node.closest('[data-archive-owners]')?.getAttribute('data-archive-owners')?.split(' ').includes(id)));
  const close = () => { setOpen(false); if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect(); if (!rect) return;
      const panelWidth = Math.min(width || Math.max(220, rect.width), innerWidth - 24);
      const below = innerHeight - rect.bottom - 18, above = rect.top - 18;
      const toBottom = below >= Math.min(280, preferredHeight) || below >= above;
      const height = Math.max(80, Math.min(preferredHeight, toBottom ? below : above));
      const actual = Math.min(panel.current?.scrollHeight || height, height);
      const top = toBottom ? rect.bottom + 6 : Math.max(12, rect.top - actual - 6);
      const next: CSSProperties = { position: 'fixed', top, left: Math.max(12, Math.min(rect.left, innerWidth - panelWidth - 12)), width: panelWidth, maxHeight: height };
      setPosition(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    place(); const observer = new ResizeObserver(place); if (panel.current) observer.observe(panel.current);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, width, preferredHeight]);
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => { if (!contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', pointer);
    return () => document.removeEventListener('pointerdown', pointer);
  }, [open]);
  return { id, root, trigger, panel, open, setOpen, close, contains, position, owners: [...parents, id] };
}
export type ArchivePopover = ReturnType<typeof useArchivePopover>;
export function ArchivePanel({ popover, children, role = 'listbox', label, className = '', multi = false }: { popover: ArchivePopover; children: ReactNode; role?: 'listbox' | 'dialog'; label: string; className?: string; multi?: boolean }) {
  if (!popover.open) return null;
  return createPortal(<Owners.Provider value={popover.owners}><div data-campus-popup ref={popover.panel} id={popover.id} role={role} aria-label={label} aria-multiselectable={role === 'listbox' && multi ? true : undefined}
    data-archive-owners={popover.owners.join(' ')} className={`${styles.popoverPanel} ${className}`} style={popover.position}
    onBlur={event => { if (event.relatedTarget && !popover.contains(event.relatedTarget)) popover.setOpen(false); }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); popover.close(); }
      if (role !== 'listbox' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')];
      if (!buttons.length) return;
      event.preventDefault(); const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>{children}</div></Owners.Provider>, popover.trigger.current?.closest('dialog') ?? document.body);
}

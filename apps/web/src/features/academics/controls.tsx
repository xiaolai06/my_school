import { lockBodyScroll } from '@/lib/scrollLock';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconClose } from '@/components/Icons';
import { Choice, type ChoiceOption } from '@/components/Choice';
import { JournalDatePicker, JournalSelect } from '@/features/journal/JournalControls';
import styles from './AcademicsPage.module.css';


/** A styled, semantic dialog keeps native focus containment, never an OS alert/confirm. */
export function AcademicDialog({ title, children, onClose, busy = false, wide = false, closeLabel = '关闭编辑窗口', kind = 'editor' }: {
  title: string; children: ReactNode; onClose: () => void; busy?: boolean; wide?: boolean; closeLabel?: string; kind?: 'editor' | 'detail' | 'confirm' | 'settings';
}) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  useEffect(() => {
    const dialog = ref.current, previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    const unlock = lockBodyScroll();
    return () => { dialog?.close(); unlock(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog data-module-dialog ref={ref} className={`${styles.dialog} ${wide ? styles.wideDialog : ''} ${kind === 'confirm' ? styles.confirmDialog : ''}`} data-academic-dialog={kind} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className={styles.dialogHeader}><h2 id={titleId}>{title}</h2><button className={styles.iconButton} type="button" disabled={busy} aria-label={closeLabel} onClick={onClose}><IconClose size={21} /></button></header>
    <div className={styles.dialogBody}>{children}</div>
  </dialog>;
}

export function AcademicSelect({ name, ...props }: { name?: string; label: string; value: string; options: ChoiceOption[]; onChange: (value: string) => void; disabled?: boolean }) {
  return <><Choice {...props} />{name ? <input type="hidden" name={name} value={props.value} /> : null}</>;
}

export function AcademicDate({ label, name, value, onChange, disabled = false }: { label: string; name?: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return <div className={styles.controlField}><fieldset disabled={disabled}><JournalDatePicker label={label} value={value} onChange={onChange} /></fieldset>{name ? <input type="hidden" name={name} value={value} /> : null}</div>;
}

const hours = Array.from({ length: 24 }, (_, i) => ({ value: String(i).padStart(2, '0'), label: String(i).padStart(2, '0') }));
const minutes = Array.from({ length: 60 }, (_, i) => ({ value: String(i).padStart(2, '0'), label: String(i).padStart(2, '0') }));
export function AcademicTime({ label, name, value, onChange, disabled = false }: { label: string; name?: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const [hour = '', minute = ''] = value.split(':');
  return <div className={styles.timeControl}><JournalSelect label={`${label}小时`} value={hour} options={hours} columns={4} placeholder="时" disabled={disabled} onChange={next => onChange(`${next}:${minute || '00'}`)} /><span>:</span><JournalSelect label={`${label}分钟`} value={minute} options={minutes} columns={5} placeholder="分" disabled={disabled} onChange={next => onChange(`${hour || '00'}:${next}`)} />{name ? <input type="hidden" name={name} value={value} /> : null}</div>;
}

/** All stored task/project deadlines remain Beijing-time instants. */
export function AcademicDateTime({ label, name, value, onChange, disabled = false }: { label: string; name?: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const [date = '', time = ''] = value.split('T');
  return <div className={styles.dateTimeControl}><AcademicDate label={`${label}日期`} value={date} onChange={next => onChange(next ? `${next}T${time || '09:00'}` : '')} disabled={disabled} /><AcademicTime label={label} value={time} onChange={next => onChange(date ? `${date}T${next}` : '')} disabled={disabled || !date} />{name ? <input type="hidden" name={name} value={value} /> : null}</div>;
}

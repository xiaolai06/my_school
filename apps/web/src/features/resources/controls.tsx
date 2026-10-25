import { lockBodyScroll } from '@/lib/scrollLock';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowLeft, IconArrowRight, IconCalendar, IconCheck, IconChevronDown, IconClose, IconPlus, IconLock } from '@/components/Icons';
import { RESOURCE_MAX_IMAGES, resourceDateSchema } from '@orulink/shared';
import { archiveApi, archiveKey, uploadArchiveImage, type ArchiveImageTask } from './api';
import { ArchivePanel, useArchivePopover } from './floating';
import styles from './ResourcesPage.module.css';

export interface ArchiveOption { value: string; label: string; disabled?: boolean; group?: string }
export function ArchiveSelect({ label, value, options, onChange, disabled = false }: { label: string; value: string; options: ArchiveOption[]; onChange: (value: string) => void; disabled?: boolean }) {
  const popover = useArchivePopover();
  const selected = options.find(option => option.value === value)?.label ?? (value || '选择选项');
  useEffect(() => {
    if (!popover.open) return;
    if (disabled) { popover.setOpen(false); return; }
    (popover.panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)') ?? popover.panel.current?.querySelector<HTMLButtonElement>('[role="option"]:not(:disabled)'))?.focus({ preventScroll: true });
  }, [popover.open, disabled]);
  let group: string | undefined;
  return <div ref={popover.root} className={styles.controlPopover} data-long-value={selected.length > 10 || undefined}>
    <button ref={popover.trigger} type="button" className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="listbox" aria-expanded={popover.open} aria-controls={popover.open ? popover.id : undefined} disabled={disabled}
      onClick={() => popover.setOpen(open => !open)} onKeyDown={event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); popover.setOpen(true); } }}><span>{selected}</span><IconChevronDown size={17} /></button>
    <ArchivePanel popover={popover} label={label}>{options.map(option => {
      const heading = option.group && option.group !== group ? option.group : undefined; group = option.group;
      return <div key={option.value}>{heading && <p className={styles.optionGroup}>{heading}</p>}<button type="button" role="option" aria-selected={option.value === value} disabled={disabled || option.disabled} className={styles.selectOption} onClick={() => { if (popover.trigger.current?.matches(':disabled')) return; onChange(option.value); popover.close(); }}><span>{option.label}</span>{option.value === value && <IconCheck size={17} />}</button></div>;
    })}</ArchivePanel>
  </div>;
}
export function ArchiveCreateSelect({ label, value, common, saved, onChange, maxLength = 40, allowClear = false, normalize = (value: string) => value.trim() }: { label: string; value: string; common: readonly string[]; saved: readonly string[]; onChange: (value: string) => void; maxLength?: number; allowClear?: boolean; normalize?: (value: string) => string }) {
  const popover = useArchivePopover(0, 380), [draft, setDraft] = useState(''), [error, setError] = useState('');
  const own = [...new Set([...saved, value].filter(Boolean))].filter(item => !common.includes(item));
  useEffect(() => { if (popover.open) popover.panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true }); }, [popover.open]);
  const choose = (item: string) => { if (popover.trigger.current?.matches(':disabled')) return; onChange(item); setError(''); setDraft(''); popover.close(); };
  const create = () => { const item = normalize(draft); if (!item || item.length > maxLength) { setError(`请填写 1—${maxLength} 字的${label}`); return; } choose(item); };
  return <div ref={popover.root} className={styles.controlPopover}>
    <button type="button" ref={popover.trigger} className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="listbox" aria-expanded={popover.open} aria-controls={popover.open ? popover.id : undefined} onClick={() => popover.setOpen(open => !open)} onKeyDown={e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); popover.setOpen(true); } }}><span>{value || `选择${label}`}</span><IconChevronDown size={17} /></button>
    <ArchivePanel popover={popover} label={label}>{allowClear && <button type="button" role="option" className={styles.selectOption} aria-selected={!value} onClick={() => choose('')}>不记录{label}{!value && <IconCheck size={17} />}</button>}{[[`常用${label}`, common], [`我的${label}`, own]].map(([heading, values]) => <div key={heading as string}>{(values as readonly string[]).length > 0 && <p className={styles.optionGroup}>{heading as string}</p>}{(values as readonly string[]).map(item => <button key={item} type="button" role="option" className={styles.selectOption} aria-selected={value === item} onClick={() => choose(item)}><span>{item}</span>{value === item && <IconCheck size={17} />}</button>)}</div>)}<div className={styles.optionCreate}><label><span>自定义{label}</span><input aria-label={`新${label}名称`} value={draft} maxLength={maxLength} placeholder={`输入新的${label}`} onChange={e => { setDraft(e.target.value); setError(''); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); create(); } }} /></label><button type="button" className={styles.primaryButton} data-module-button="primary" onClick={create}><IconPlus size={15} />添加并选择</button>{error && <p className={styles.fieldError} role="alert">{error}</p>}</div></ArchivePanel>
  </div>;
}
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const shiftMonth = (month: string, delta: number) => { const [year = 2026, number = 1] = month.split('-').map(Number); return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7); };
export function ArchiveDatePicker({ label, value, onChange, optional = false, min = '2000-01-01', max = '2100-12-31' }: { label: string; value: string; onChange: (value: string) => void; optional?: boolean; min?: string; max?: string }) {
  const popover = useArchivePopover(326, 430), [month, setMonth] = useState(value.slice(0, 7) || today().slice(0, 7)), [view, setView] = useState<'days' | 'months' | 'years'>('days'), [yearDraft, setYearDraft] = useState(''), [error, setError] = useState(''), [cursor, setCursor] = useState(value || today());
  const [year = 2026, number = 1] = month.split('-').map(Number), offset = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7, days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  useEffect(() => {
    if (!popover.open) return;
    if (view === 'years') popover.panel.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    else if (view === 'days') popover.panel.current?.querySelector<HTMLButtonElement>(`[data-day="${cursor}"]`)?.focus({ preventScroll: true });
  }, [popover.open, view, month, cursor]);
  const open = () => { let date = value || today(); if (date < min) date = min; if (date > max) date = max; setMonth(date.slice(0, 7)); setCursor(date); setView('days'); setError(''); popover.setOpen(!popover.open); };
  const choose = (date: string) => { if (popover.trigger.current?.matches(':disabled')) return; if (date && (!resourceDateSchema.safeParse(date).success || date < min || date > max)) return; onChange(date); popover.close(); };
  const changeMonth = (next: string) => { setMonth(next); setCursor(`${next}-01` < min ? min : `${next}-01`); setView('days'); };
  const applyYear = (text = yearDraft) => { if (!/^\d{4}$/.test(text) || Number(text) < Number(min.slice(0, 4)) || Number(text) > Number(max.slice(0, 4))) { setError(`年份范围 ${min.slice(0, 4)}—${max.slice(0, 4)}`); return; } let next = `${text}-${month.slice(5)}`; if (next < min.slice(0, 7)) next = min.slice(0, 7); else if (next > max.slice(0, 7)) next = max.slice(0, 7); changeMonth(next); setError(''); };
  const yearStart = Math.max(2000, Math.min(2089, Math.floor(year / 10) * 10));
  return <div ref={popover.root} className={styles.controlPopover}><button ref={popover.trigger} type="button" className={styles.selectTrigger} data-module-field aria-label={label} aria-haspopup="dialog" aria-expanded={popover.open} aria-controls={popover.open ? popover.id : undefined} onClick={open}><IconCalendar size={18} /><span>{value ? value.replaceAll('-', ' / ') : '未设置'}</span><IconChevronDown size={17} /></button>
    <ArchivePanel popover={popover} role="dialog" label={`${label}日历`} className={styles.calendarPanel} data-campus-popup><div className={styles.calendarHeader}><button type="button" className={styles.iconButton} aria-label="上个月" disabled={month <= min.slice(0, 7)} onClick={() => changeMonth(shiftMonth(month, -1))}><IconArrowLeft size={16} /></button><div><button type="button" aria-label="选择年份" onClick={() => { setYearDraft(String(year)); setView(view === 'years' ? 'days' : 'years'); setError(''); }}>{year} 年<IconChevronDown size={14} /></button><button type="button" aria-label="选择月份" onClick={() => setView(view === 'months' ? 'days' : 'months')}>{number} 月<IconChevronDown size={14} /></button></div><button type="button" className={styles.iconButton} aria-label="下个月" disabled={month >= max.slice(0, 7)} onClick={() => changeMonth(shiftMonth(month, 1))}><IconArrowRight size={16} /></button></div>
      {view === 'years' && <><div className={styles.yearEntry}><input aria-label="输入年份" inputMode="numeric" value={yearDraft} maxLength={4} onChange={e => { setYearDraft(e.target.value); setError(''); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyYear(); } }} /><button type="button" className={styles.primaryButton} data-module-button="primary" onClick={() => applyYear()}>应用年份</button></div><div className={styles.yearGrid}>{Array.from({ length: 12 }, (_, i) => yearStart + i).filter(y => y <= 2100).map(y => <button type="button" key={y} aria-pressed={year === y} disabled={y < Number(min.slice(0, 4)) || y > Number(max.slice(0, 4))} onClick={() => applyYear(String(y))}>{y}</button>)}</div><div className={styles.calendarFooter}><button type="button" disabled={year <= 2000} onClick={() => { const y = Math.max(2000, year - 10); setMonth(`${y}-${month.slice(5)}`); setYearDraft(String(y)); }}>前十年</button><span>也可直接输入年份</span><button type="button" disabled={year >= 2100} onClick={() => { const y = Math.min(2100, year + 10); setMonth(`${y}-${month.slice(5)}`); setYearDraft(String(y)); }}>后十年</button></div></>}{view === 'months' && <div className={styles.monthGrid}>{Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).map((date, i) => <button key={date} type="button" disabled={date < min.slice(0, 7) || date > max.slice(0, 7)} aria-pressed={date === month} onClick={() => changeMonth(date)}>{i + 1} 月</button>)}</div>}{view === 'days' && <><div className={styles.weekdays}>{['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day}>{day}</span>)}</div><fieldset className={styles.dayGrid} aria-label={`${year}年${number}月`} onKeyDown={e => {
        const date = (document.activeElement as HTMLElement).dataset.day; if (!date || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault(); const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7, delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday } as Record<string, number>)[e.key] ?? 0;
        const next = new Date(Date.parse(`${date}T00:00:00Z`) + delta * 86400000).toISOString().slice(0, 10); if (next >= min && next <= max) { setCursor(next); setMonth(next.slice(0, 7)); }
      }}>{Array.from({ length: offset }, (_, i) => <span key={`empty-${i}`} />)}{Array.from({ length: days }, (_, i) => { const date = `${month}-${String(i + 1).padStart(2, '0')}`; return <button key={date} type="button" data-day={date} aria-label={date} aria-pressed={date === value} disabled={date < min || date > max} tabIndex={date === cursor ? 0 : -1} data-today={date === today() || undefined} onFocus={() => setCursor(date)} onClick={() => choose(date)}><span>{i + 1}</span>{date === value && <IconCheck size={10} className={styles.dayCheck} />}</button>; })}</fieldset><div className={styles.calendarFooter}><button type="button" disabled={today() < min || today() > max} onClick={() => choose(today())}>今天</button><span>周一为一周起点</span>{optional && <button type="button" onClick={() => choose('')}>清除日期</button>}</div></>}{error && <p className={styles.fieldError} role="alert">{error}</p>}
    </ArchivePanel>
  </div>;
}
export function ArchiveTags({ value, onChange, suggestions = [], label = '标签' }: { value: string[]; onChange: (tags: string[]) => void; suggestions?: string[]; label?: string }) {
  const [draft, setDraft] = useState(''), [error, setError] = useState('');
  const add = (text = draft) => {
    const incoming = text.split(/[,，;；\n]/).map(item => item.trim().replace(/^#/, '')).filter(Boolean), tags = [...new Set([...value, ...incoming])];
    if (!incoming.length) return;
    if (incoming.some(tag => tag.length > 20) || tags.length > 10) { setError('最多 10 个标签，每个不超过 20 字'); return; }
    onChange(tags); setDraft(''); setError('');
  };
  return <div className={styles.tagControl}><div className={styles.tagInput}>{value.map(tag => <span key={tag}>#{tag}<button type="button" aria-label={`移除标签${tag}`} onClick={() => onChange(value.filter(item => item !== tag))}><IconClose size={13} /></button></span>)}<input aria-label={label} value={draft} maxLength={220} placeholder="输入标签，回车或逗号添加" onChange={e => { setDraft(e.target.value); setError(''); }} onBlur={() => add()} onKeyDown={e => { if (e.key === 'Enter' || e.key === ',' || e.key === '，') { e.preventDefault(); add(); } if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1)); }} onPaste={e => { const text = e.clipboardData.getData('text'); if (/[,，;；\n]/.test(text)) { e.preventDefault(); add(draft ? `${draft},${text}` : text); } }} /><button type="button" className={styles.iconButton} aria-label="添加标签" onClick={() => add()}><IconPlus size={17} /></button></div><div className={styles.tagFooter}><span>{value.length} / 10</span>{error ? <p className={styles.fieldError} role="alert">{error}</p> : <small>可粘贴多个标签；重复内容会合并。</small>}</div>{suggestions.some(tag => !value.includes(tag)) && <div className={styles.tagSuggestions}>{[...new Set(suggestions)].filter(tag => !value.includes(tag)).slice(0, 8).map(tag => <button type="button" key={tag} onClick={() => add(tag)}>+ {tag}</button>)}</div>}</div>;
}
export function ArchiveDialog({ title, description, wide = false, children, busy = false, onClose }: { title: string; description?: string; wide?: boolean; children: ReactNode; busy?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null, dialog = ref.current;
    dialog?.showModal(); const unlock = lockBodyScroll();
    return () => { dialog?.close(); unlock(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return createPortal(<dialog data-module-dialog ref={ref} className={`${styles.dialog} ${wide ? styles.exhibitDialog : ''}`} aria-labelledby={id} aria-describedby={description ? `${id}-description` : undefined} onKeyDown={e => { if (busy && e.key === 'Escape') e.preventDefault(); }} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }} onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}><div className={styles.dialogSurface}><header className={styles.dialogHeader}><div><h2 id={id}>{title}</h2>{description && <p id={`${id}-description`}>{description}</p>}</div><button type="button" aria-label="关闭弹框" className={styles.iconButton} disabled={busy} onClick={onClose}><IconClose /></button></header><div className={styles.dialogBody}>{children}</div></div></dialog>, document.body);
}
export function ArchiveField({ label, hint, children, wide = false }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) { return <div className={`${styles.field} ${wide ? styles.wideField : ''}`}><span className={styles.fieldLabel}>{label}</span>{children}{hint && <small>{hint}</small>}</div>; }
export function ArchiveSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) { return <section className={styles.formSection} aria-label={title}><header><h3>{title}</h3>{hint && <p>{hint}</p>}</header>{children}</section>; }
export function PrivateImage({ id, alt, className = '', revision = 0 }: { id: string; alt: string; className?: string; revision?: number }) {
  const [url, setUrl] = useState(''), [error, setError] = useState(false);
  useEffect(() => {
    let objectUrl = ''; const controller = new AbortController(), timeout = setTimeout(() => controller.abort(new DOMException('图片读取超时', 'TimeoutError')), 15000); setUrl(''); setError(false);
    void archiveApi.image(id, controller.signal).then(blob => { if (!controller.signal.aborted) { if (blob.type !== 'image/webp') throw new Error('图片格式无效'); objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); } }).catch(() => { if (!controller.signal.aborted || controller.signal.reason?.name === 'TimeoutError') setError(true); }).finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [id, revision]);
  return url ? <img className={className} src={url} alt={alt} loading="lazy" /> : <span className={`${styles.imagePending} ${className}`} role="img" aria-label={error ? `${alt}：图片读取失败` : `${alt}：图片读取中`}>{error ? '图片暂不可用' : '正在读取图片…'}</span>;
}
export function ArchiveImages({ value, onChange, disabled = false, onPending }: { value: string[]; onChange: (ids: string[]) => void; disabled?: boolean; onPending: (pending: boolean) => void }) {
  const [tasks, setTasks] = useState<Array<{ task: ArchiveImageTask; error: string; busy: boolean }>>([]), input = useRef<HTMLInputElement>(null), active = useRef(new Set<AbortController>()), alive = useRef(true), current = useRef(value), change = useRef(onChange); current.current = value; change.current = onChange;
  useEffect(() => { alive.current = true; return () => { alive.current = false; for (const controller of active.current) controller.abort(); }; }, []);
  useEffect(() => { onPending(tasks.length > 0); }, [tasks, onPending]);
  const upload = async (task: ArchiveImageTask) => {
    const controller = new AbortController(); active.current.add(controller); const timeout = setTimeout(() => controller.abort(new DOMException('图片上传超时', 'TimeoutError')), 15000); setTasks(old => old.map(row => row.task === task ? { ...row, busy: true, error: '' } : row));
    try { const id = await uploadArchiveImage(task, controller.signal); if (alive.current && !controller.signal.aborted) { const ids = [...new Set([...current.current, id])]; current.current = ids; change.current(ids); setTasks(old => old.filter(row => row.task !== task)); } }
    catch (error) { let message = '图片上传失败'; if (error instanceof Error) message = error.message; if (error instanceof Error && error.name === 'TimeoutError') message = '上传超时，重试会沿用原上传记录'; if (alive.current) setTasks(old => old.map(row => row.task === task ? { ...row, busy: false, error: message } : row)); }
    finally { active.current.delete(controller); clearTimeout(timeout); }
  };
  const choose = (files: FileList | null) => {
    if (!files) return; const available = RESOURCE_MAX_IMAGES - value.length - tasks.length, selected = [...files].slice(0, Math.max(0, available)).map(file => ({ task: { file, reserveKey: archiveKey(), completeKey: archiveKey() }, busy: true, error: '' })); setTasks(old => [...old, ...selected]);
    void (async () => { for (const row of selected) { if (!alive.current) break; await upload(row.task); } })(); if (input.current) input.current.value = '';
  };
  return <div className={styles.imagePicker}><div className={styles.imagePickerHeader}><div><strong>展示图片 <span>{value.length} / 8</span></strong><p>样例、截图或证书图片；第一张为封面，原资料不会上传。</p></div><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={disabled || value.length + tasks.length >= RESOURCE_MAX_IMAGES || tasks.some(task => task.busy)} onClick={() => input.current?.click()}><IconPlus size={16} />添加图片</button></div><input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="选择展示图片" onChange={e => choose(e.target.files)} />
    {!!value.length && <div className={styles.imagePickerGrid}>{value.map((id, index) => <div key={id} className={styles.imageChoice}><PrivateImage id={id} alt={`展示图片 ${index + 1}`} /><span>{index === 0 ? '封面' : `图片 ${index + 1}`}</span><div><button type="button" disabled={disabled || index === 0} onClick={() => onChange([id, ...value.filter(item => item !== id)])}>设为封面</button><button type="button" disabled={disabled} aria-label={`移除图片${index + 1}`} onClick={() => onChange(value.filter(item => item !== id))}><IconClose size={15} /></button></div></div>)}</div>}
    {tasks.map(row => <div key={row.task.reserveKey} className={styles.uploadStatus} role={row.error ? 'alert' : 'status'}><span>{row.task.file.name} · {row.busy ? '排队或校验上传中…' : row.error}</span>{!row.busy && <div><button type="button" onClick={() => void upload(row.task)}>重试上传</button><button type="button" onClick={() => setTasks(old => old.filter(item => item.task !== row.task))}>移除</button></div>}</div>)}{!value.length && !tasks.length && <p className={styles.imageHelp}><IconLock size={14} />可选图片；无图显示类型图标。静态 JPG / PNG / WebP，每张最多 8 MB。</p>}
  </div>;
}

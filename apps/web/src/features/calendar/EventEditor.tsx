import { useRef, useState, type FormEvent } from 'react';
import { academicLocalParts, academicUtc, addAcademicDays, calendarEventCreate, type CalendarEvent } from '@orulink/shared';
import { AcademicDate, AcademicDateTime, AcademicSelect } from '@/features/academics/controls';
import academicStyles from '@/features/academics/AcademicsPage.module.css';
import styles from './EventEditor.module.css';
export function EventEditor({ event, date, typeNames = [], important = false, busy, onSave }: { event?: CalendarEvent; date: string; typeNames?: string[]; important?: boolean; busy: boolean; onSave: (body: Record<string, unknown>, key: string) => Promise<void> }) {
  const timing = event?.timing;
  const local = (value: string) => { const p = academicLocalParts(value); return `${p.date}T${p.time}`; };
  const [allDay, setAllDay] = useState(timing ? timing.kind === 'all_day' : important);
  const [selectedType, setSelectedType] = useState(event?.typeName ? `custom:${event.typeName}` : event?.category ?? 'personal');
  const [newType, setNewType] = useState('');
  const customTypes = [...new Set([...typeNames, event?.typeName].filter((value): value is string => !!value))];
  const [showInMonth, setShowInMonth] = useState(event?.showInMonth ?? important);
  const [start, setStart] = useState(timing?.kind === 'timed' ? local(timing.time.startsAt) : `${date}T09:00`);
  const [end, setEnd] = useState(timing?.kind === 'timed' ? local(timing.time.endsAt) : `${date}T10:00`);
  const [firstDay, setFirstDay] = useState(timing?.kind === 'all_day' ? timing.startDate : date), [lastDay, setLastDay] = useState(timing?.kind === 'all_day' ? addAcademicDays(timing.endDateExclusive, -1) : date);
  const [error, setError] = useState(''); const retry = useRef({ fingerprint: '', key: '' });
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); if (busy) return;
    const form = new FormData(e.currentTarget), value = (key: string) => String(form.get(key) ?? '');
    try {
      setError('');
      if (allDay ? firstDay > lastDay : start >= end) throw new Error('结束时间须晚于开始时间，全天日程结束日期不得早于开始日期');
      const typeName = selectedType === 'new' ? newType.trim() : selectedType.startsWith('custom:') ? selectedType.slice(7) : '';
      if (selectedType === 'new' && !typeName) throw new Error('请为自定义类型起一个名称');
      const category = selectedType === 'life' ? 'life' : 'personal';
      const body = calendarEventCreate.parse({ title: value('title'), description: value('description'), location: value('location'), category, typeName, showInMonth, timing: allDay ? { kind: 'all_day', startDate: firstDay, endDateExclusive: addAcademicDays(lastDay, 1), timezone: 'Asia/Shanghai' } : { kind: 'timed', time: { startsAt: academicUtc(start.slice(0, 10), start.slice(11, 16), 'Asia/Shanghai'), endsAt: academicUtc(end.slice(0, 10), end.slice(11, 16), 'Asia/Shanghai'), timezone: 'Asia/Shanghai' } } });
      const input = { ...body, ...(event ? { expectedVersion: event.version } : {}) }, fingerprint = JSON.stringify(input);
      if (retry.current.fingerprint !== fingerprint) retry.current = { fingerprint, key: `calendar_${crypto.randomUUID()}` };
      await onSave(input, retry.current.key);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '日程保存失败，输入已保留'); }
  };
  return <form className={`${academicStyles.form} ${styles.editor}`} onSubmit={e => void submit(e)}>
    {error ? <p role="alert" className={academicStyles.error}>{error}（输入已保留）</p> : null}
    <fieldset className={styles.fields} disabled={busy}>
      <label className={styles.field}>日程名称<input aria-label="日程名称" name="title" defaultValue={event?.title} required maxLength={200} placeholder="例如：图书馆复习、社团准备" /></label>
      <div className={styles.typeRow}>
        <div className={styles.field}><span>日程类型</span><AcademicSelect label="日程类型" value={selectedType} options={[{ value: 'personal', label: '个人日程' }, { value: 'life', label: '生活安排' }, ...customTypes.map(name => ({ value: `custom:${name}`, label: name })), { value: 'new', label: '＋自定义类型' }]} onChange={setSelectedType} /></div>
        {selectedType === 'new' ? <label className={styles.field}>自定义类型名称<input aria-label="自定义类型名称" value={newType} maxLength={50} required onChange={e => setNewType(e.target.value)} placeholder="例如：运动、实验、社团筹备" /></label> : null}
      </div>
      <div className={styles.options}>
        <label><input type="checkbox" checked={allDay} onChange={e => setAllDay(e.target.checked)} />全天日程</label>
        <label><input type="checkbox" checked={showInMonth} onChange={e => setShowInMonth(e.target.checked)} />在月历中标记为重要事项</label>
      </div>
      <div className={styles.timeRow}>
        {allDay ? <><div className={styles.field}><span>开始日期</span><AcademicDate label="开始日期" value={firstDay} onChange={setFirstDay} /></div><div className={styles.field}><span>结束日期（包含当天）</span><AcademicDate label="结束日期" value={lastDay} onChange={setLastDay} /></div></> : <><div className={styles.field}><span>开始时间</span><AcademicDateTime label="开始时间" value={start} onChange={setStart} /></div><div className={styles.field}><span>结束时间</span><AcademicDateTime label="结束时间" value={end} onChange={setEnd} /></div></>}
      </div>
      <label className={styles.field}>地点<input aria-label="日程地点" name="location" defaultValue={event?.location} maxLength={200} placeholder="选填" /></label>
      <label className={styles.field}>备注<textarea aria-label="日程备注" name="description" defaultValue={event?.description} maxLength={5000} rows={3} placeholder="补充这次安排的内容…" /></label>
    </fieldset>
    <footer className={styles.footer}><p>按北京时间保存</p><button className={academicStyles.primaryButton} type="submit" disabled={busy}>{busy ? '正在保存…' : '保存日程'}</button></footer>
  </form>;
}

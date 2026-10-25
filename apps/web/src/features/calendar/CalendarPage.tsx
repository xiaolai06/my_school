import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { academicDate, academicLocalParts, academicMonday, addAcademicDays, type CalendarEvent, type CalendarOccurrence, type CalendarSource, type CalendarWindow, type Term, type Task } from '@orulink/shared';
import { IconCheck, IconPlus } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { apiRequest } from '@/lib/http';
import { academicList, academicWrite } from '@/features/academics/api';
import { AcademicDate, AcademicDialog, AcademicSelect } from '@/features/academics/controls';
import academicStyles from '@/features/academics/AcademicsPage.module.css';
import { EventEditor } from './EventEditor';
import { MonthView, Timeline, DayView, Agenda } from './views';
import { campusZone, clockMinutes, conflicts, daysFrom, onDate, sourceLabels, timeLabel } from './model';
import { academicDisplayText } from '@/features/academics/presentation';
import styles from './CalendarPage.module.css';

const tabs = [{ id: 'week', label: '周课表' }, { id: 'day', label: '日清单' }, { id: 'month', label: '月历' }, { id: 'agenda', label: '日程列表' }] as const;
const ranges = [{ id: 'day', label: '当日' }, { id: 'week', label: '本周' }, { id: 'month', label: '当月' }] as const;
type View = typeof tabs[number]['id'];
type Editor = { event?: CalendarEvent; date?: string; important?: boolean };
const sources: CalendarSource[] = ['course', 'task', 'project', 'activity', 'life', 'personal'];
const statusLabels = { open: '待开始', in_progress: '进行中', submitted: '待验收', done: '已完成', cancelled: '已取消' };
export function CalendarPage() {
  const { user } = useAuth(), userId = user?.id ?? '', [params, setParams] = useSearchParams();
  const view: View = tabs.some(tab => tab.id === params.get('view')) ? params.get('view') as View : 'week';
  const [today, setToday] = useState(() => academicLocalParts(new Date(), campusZone).date);
  const [date, setDate] = useState(() => academicDate.safeParse(params.get('date')).success ? params.get('date')! : academicLocalParts(new Date(), campusZone).date);
  const agendaScope = ranges.some(range => range.id === params.get('range')) ? params.get('range') as typeof ranges[number]['id'] : 'week';
  const month = date.slice(0, 7), monthFrom = academicMonday(`${month}-01`), weekFrom = academicMonday(date);
  const nextMonth = new Date(`${month}-01T00:00:00Z`); nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const range = view === 'agenda' ? agendaScope : view;
  const from = view === 'month' ? monthFrom : range === 'month' ? `${month}-01` : range === 'day' ? date : weekFrom;
  const to = view === 'month' ? addAcademicDays(from, 42) : range === 'month' ? nextMonth.toISOString().slice(0, 10) : addAcademicDays(from, range === 'day' ? 1 : 7);
  const rangeDays = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  const [termId, setTermId] = useState(''), [filters, setFilters] = useState<CalendarSource[]>(sources), [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ userId: string; key: string; data: CalendarWindow; terms: Term[]; typeNames: string[] } | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null), [detail, setDetail] = useState<CalendarOccurrence | null>(null), [quickTask, setQuickTask] = useState(false), [cancel, setCancel] = useState(false);
  const lifetime = useRef(new AbortController()), lock = useRef(false), taskRetry = useRef({ fingerprint: '', key: '' });
  const taskChannel = useRef<BroadcastChannel | null>(null);
  const queryKey = `${from}:${to}:${termId}`, current = snapshot?.userId === userId && snapshot.key === queryKey ? snapshot : null;
  const viewBody = useRef<HTMLDivElement>(null), sidebarBody = useRef<HTMLDivElement>(null);
  const previousWindow = useRef({ view, from, key: `${view}:${queryKey}`, date });
  useEffect(() => {
    if (loading || !current) return;
    const previous = previousWindow.current, key = `${view}:${queryKey}`;
    const viewDirection = tabs.findIndex(tab => tab.id === view) - tabs.findIndex(tab => tab.id === previous.view);
    const direction = Math.sign(viewDirection || from.localeCompare(previous.from));
    previousWindow.current = { view, from, key, date };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animations: Animation[] = [];
    if (previous.key !== key && viewBody.current) animations.push(viewBody.current.animate([
      { opacity: 0.5, transform: `translateX(${direction * 10}px)` },
      { opacity: 1, transform: 'translateX(0)' },
    ], { duration: 220, easing: 'cubic-bezier(.23, 1, .32, 1)' }));
    if (previous.date !== date && sidebarBody.current) animations.push(sidebarBody.current.animate([
      { opacity: 0.5, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 220, easing: 'cubic-bezier(.23, 1, .32, 1)' }));
    return () => animations.forEach(animation => animation.cancel());
  }, [view, from, queryKey, date, loading, current]);
  const items = current?.data.items ?? [], tasks = current?.data.tasks ?? [], terms = snapshot?.userId === userId ? snapshot.terms : [];
  const changeView = (next: View) => { const value = new URLSearchParams(params); value.set('view', next); setParams(value, { replace: true }); };
  const selectDate = (next: string) => { setDate(next); setDetail(null); const value = new URLSearchParams(params); value.set('date', next); setParams(value, { replace: true }); };
  useEffect(() => {
    lifetime.current.abort(); lifetime.current = new AbortController(); lock.current = false; setBusy(false); setSnapshot(null); setEditor(null); setDetail(null); setQuickTask(false); setNotice(''); setTermId('');
    return () => lifetime.current.abort();
  }, [userId]);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    void Promise.all([apiRequest<CalendarWindow>(`/api/v1/calendar/window?${new URLSearchParams({ from, to, timezone: campusZone, ...(termId ? { termId } : {}) })}`, { signal }), academicList<Term>('/api/v1/terms', signal), apiRequest<{ items: string[] }>('/api/v1/calendar/event-types', { signal })]).then(([data, terms, types]) => {
      if (!controller.signal.aborted) setSnapshot({ userId, key: queryKey, data, terms, typeNames: types.items });
    }).catch(cause => { if (!controller.signal.aborted) { setSnapshot(null); setError(cause instanceof Error ? cause.message : '日历读取失败'); } }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [userId, queryKey, revision]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) { setToday(academicLocalParts(new Date(), campusZone).date); setRevision(value => value + 1); } };
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); window.clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('orulink:tasks-changed'); taskChannel.current = channel;
    channel.onmessage = event => { if (event.data?.userId === userId && !lock.current) setRevision(value => value + 1); };
    return () => { channel.close(); taskChannel.current = null; };
  }, [userId]);
  useEffect(() => { const next = params.get('date'); if (next && academicDate.safeParse(next).success) setDate(next); }, [params]);
  const filtered = useMemo(() => items.filter(item => filters.includes(item.source)), [items, filters]);
  const dayItems = items.filter(item => onDate(item, date)), dayCourses = dayItems.filter(item => item.source === 'course'), otherItems = dayItems.filter(item => !['course', 'task'].includes(item.source));
  const dayTasks = tasks.filter(task => task.status !== 'cancelled' && (task.plannedDate === date || task.startsAt && academicLocalParts(task.startsAt, campusZone).date === date || task.dueAt && academicLocalParts(task.dueAt, campusZone).date === date));
  const overlaps = useMemo(() => conflicts(items, date), [items, date]);
  const createOnDate = (next: string, important = false) => { selectDate(next); setError(''); setEditor({ date: next, important }); };
  const changeRange = (next: typeof ranges[number]['id']) => { const value = new URLSearchParams(params); value.set('range', next); setParams(value, { replace: true }); };
  const act = async (run: (signal: AbortSignal) => Promise<void>, notifyTasks = false) => {
    if (lock.current) return; lock.current = true; setBusy(true); const signal = lifetime.current.signal;
    try { await run(signal); if (!signal.aborted) { if (notifyTasks) taskChannel.current?.postMessage({ userId }); setRevision(value => value + 1); } }
    finally { if (!signal.aborted) { lock.current = false; setBusy(false); } }
  };
  const open = (item: CalendarOccurrence) => { setDetail(item); setCancel(false); setError(''); };
  const edit = async () => {
    if (!detail) return;
    try { await act(async signal => { const event = await apiRequest<CalendarEvent>(`/api/v1/calendar-events/${encodeURIComponent(detail.sourceId)}`, { signal }); if (!signal.aborted) { setDetail(null); setEditor({ event }); } }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '日程读取失败'); }
  };
  const complete = async (task: Task) => {
    try { await act(async signal => { await academicWrite(`/api/v1/tasks/${encodeURIComponent(task.id)}/complete`, { expectedVersion: task.version }, 'POST', `calendar_task_${crypto.randomUUID()}`, signal); if (!signal.aborted) setNotice(`「${academicDisplayText(task.title)}」已完成，课程模块同步更新。`); }, true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '任务完成失败'); }
  };
  return <div className={styles.page} data-calendar-workspace>
    
    <div className={styles.layout}>
      <section className={styles.workspace} data-module-surface aria-label="校园日历课表">
        <header className={styles.toolbar} data-module-toolbar data-module-control-bar>
          <div className={styles.tabs} data-module-tabs="filled" role="tablist" aria-label="日历视图">{tabs.map(tab => <button type="button" role="tab" id={`calendar-tab-${tab.id}`} aria-controls="calendar-panel" aria-selected={view === tab.id} tabIndex={view === tab.id ? 0 : -1} key={tab.id} onClick={() => changeView(tab.id)} onKeyDown={event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const index = tabs.findIndex(tab => tab.id === view), next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; changeView(tabs[next]!.id); document.getElementById(`calendar-tab-${tabs[next]!.id}`)?.focus(); }}>{tab.label}</button>)}</div>
          <div className={styles.navigationTools}>
            <div className={styles.termSelect}><AcademicSelect label="日历学期" value={termId} options={[{ value: '', label: '全部学期' }, ...terms.map(term => ({ value: term.id, label: term.name }))]} onChange={setTermId} /></div>
            <div className={styles.dateSelect}><AcademicDate label="跳转日期" value={date} onChange={value => { if (value) selectDate(value); }} /></div>
            <button className={styles.primary} data-module-button="primary" disabled={busy} onClick={() => createOnDate(date, view === 'month')}><IconPlus size={16} />新建日程</button>
          </div>
        </header>
        {error ? <div role="alert" className={styles.error}>{error}<button disabled={loading || busy} onClick={() => { setDetail(null); setRevision(value => value + 1); }}>重新读取</button></div> : null}
        {notice ? <div role="status" className={styles.notice}>{notice}<button aria-label="关闭提示" onClick={() => setNotice('')}>×</button></div> : null}
        <div id="calendar-panel" role="tabpanel" aria-labelledby={`calendar-tab-${view}`} aria-busy={loading || !current && !error} data-window-from={current?.data.from} data-window-to={current?.data.to} className={styles.panel}>
          {view==='month'||view==='agenda' ? <div className={styles.contentTools}>
            {view === 'agenda' ? <div className={styles.ranges} role="group" aria-label="日程列表范围">{ranges.map(option => <button key={option.id} aria-pressed={agendaScope === option.id} onClick={() => changeRange(option.id)}>{option.label}</button>)}</div> : null}
            <div className={styles.legend} aria-label="按来源筛选">{sources.filter(source => view !== 'month' || ['project', 'task', 'life', 'personal'].includes(source)).map(source => <button key={source} aria-pressed={filters.includes(source)} onClick={() => setFilters(values => values.includes(source) ? values.filter(value => value !== source) : [...values, source])}><span className={styles.dot} data-source={source} />{view === 'month' && source === 'task' ? '考试' : sourceLabels[source]}</button>)}</div>
          </div> : null}
          <div ref={viewBody} className={styles.viewBody}>
            {loading ? <div role="status" className={styles.empty}>正在同步课表与安排…</div> : current ? view === 'month' ? <MonthView days={daysFrom(from, 42)} month={month} items={filtered} selected={date} today={today} onSelect={selectDate} onCreate={next => createOnDate(next, true)} onOpen={open} /> : view === 'agenda' ? <Agenda days={daysFrom(from, rangeDays)} items={filtered} selected={date} onSelect={selectDate} onOpen={open} /> : view === 'day' ? <DayView date={date} items={items} onOpen={open} /> : <Timeline days={daysFrom(from, 7)} items={items} selected={date} today={today} onSelect={selectDate} onOpen={open} /> : !error ? <div className={styles.empty}>日历暂不可用，请重新读取。</div> : null}
          </div>
          {current && !loading && ['day', 'week'].includes(view) && !items.some(item => item.source === 'course') ? <p className={styles.emptyHint}>本时段暂无课程。<Link to="/app/courses?view=courses">去设置课程课表</Link></p> : null}
        </div>
      </section>
      <aside className={styles.sidebar} aria-label="当日安排与快捷操作">
        <header className={styles.sidebarHeader} data-module-control-bar><div><h2>{Number(date.slice(5, 7))}月{Number(date.slice(8))}日 <span>{['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(date).getUTCDay()]}</span></h2><p>{date.slice(0,4)}年 · {date === today ? '今日安排' : '当日安排'}</p></div><button className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={() => createOnDate(date, view === 'month')} aria-label="为选中日期新建日程"><IconPlus size={14} />新建</button></header>
        <div ref={sidebarBody} className={styles.sidebarBody}>
          <section className={styles.sideSection}><header><h3>当天课程</h3><span>{dayCourses.filter(item => !item.cancelled).length} 节</span></header>{loading ? <p className={styles.muted}>正在读取…</p> : current ? dayCourses.length ? <div className={styles.dayList}>{dayCourses.map(item => <button onClick={() => open(item)} key={item.occurrenceId} className={item.cancelled ? styles.cancelled : ''} style={{ '--event-color': item.color } as CSSProperties}><div><span>{timeLabel(item, date)}{item.cancelled ? ' · 已停课' : ''}</span><strong>{academicDisplayText(item.title)}</strong><small>{[item.location, item.teacher].filter(Boolean).map(academicDisplayText).join(' · ') || '地点待定'}</small></div></button>)}</div> : <p className={styles.muted}>当天没有课程。</p> : <p className={styles.muted}>读取失败，无法确认当天课程。</p>}</section>
          <section className={styles.sideSection}><header><h3>当天任务</h3><button className={styles.textButton} disabled={busy} onClick={() => { setError(''); setQuickTask(true); }}>＋快捷添加</button></header>{current && !loading ? dayTasks.length ? <><p className={styles.subheading}>{dayTasks.filter(task => task.status === 'done').length}/{dayTasks.length} 已完成</p><div className={styles.taskList}>{dayTasks.map(task => <div key={task.id}><button className={styles.taskCheck} disabled={busy || !['open', 'in_progress'].includes(task.status) || task.requiresReview || task.assigneeId !== userId && task.ownerUserId !== userId} aria-label={`完成任务 ${academicDisplayText(task.title)}`} aria-pressed={task.status==='done'} onClick={() => void complete(task)}>{task.status === 'done' ? <IconCheck size={15}/> : null}</button><button className={styles.taskTitle} onClick={() => { const item = items.find(item => item.source === 'task' && item.sourceId === task.id && onDate(item, date)); if (item) open(item); }}><strong className={task.status === 'done' ? styles.done : ''}>{academicDisplayText(task.title)}</strong><small>{statusLabels[task.status]}{task.dueAt ? ` · ${academicLocalParts(task.dueAt, campusZone).date === date ? '' : `${academicLocalParts(task.dueAt, campusZone).date.slice(5)} `}${academicLocalParts(task.dueAt, campusZone).time} 截止` : task.startsAt ? ` · ${academicLocalParts(task.startsAt, campusZone).time} 开始` : ''}</small></button></div>)}</div></> : <p className={styles.muted}>当天没有任务，可以添加一项。</p> : <p className={styles.muted}>{loading ? '正在读取任务…' : '任务暂不可用'}</p>}</section>
          <section className={styles.sideSection}><header><h3>其他安排</h3><span>{otherItems.filter(item => !item.cancelled).length} 项</span></header>{current && !loading ? otherItems.length ? <div className={styles.dayList}>{otherItems.map(item => <button key={item.occurrenceId} onClick={() => open(item)} className={item.cancelled ? styles.cancelled : ''} style={{ '--event-color': item.color } as CSSProperties}><div><span>{timeLabel(item, date)}{item.cancelled ? ' · 已取消' : ''}{item.showInMonth ? ' · 重要' : ''}</span><strong>{academicDisplayText(item.title)}</strong><small>{[item.location, item.typeName || sourceLabels[item.source]].filter(Boolean).map(academicDisplayText).join(' · ')}</small></div></button>)}</div> : <p className={styles.muted}>当天没有其他安排。</p> : <p className={styles.muted}>{loading ? '正在读取…' : '安排暂不可用'}</p>}</section>
          {current && !loading && overlaps.length ? <section className={styles.conflictList} aria-label="时间冲突提醒"><strong>{overlaps.length} 处时间重叠</strong>{overlaps.slice(0, 3).map(pair => <button key={`${pair.first.occurrenceId}:${pair.second.occurrenceId}`} onClick={() => open(pair.first)}><span>{clockMinutes(pair.start)}–{clockMinutes(pair.end)}</span>{pair.first.title} 与 {pair.second.title}</button>)}</section> : null}
        </div>
      </aside>
    </div>
    {editor ? <AcademicDialog title={editor.event ? '编辑个人日程' : '新建日程'} busy={busy} onClose={() => setEditor(null)}><EventEditor date={editor.date ?? date} typeNames={snapshot?.userId === userId ? snapshot.typeNames : []} event={editor.event} important={editor.important} busy={busy} onSave={(body, key) => act(async signal => { await academicWrite(`/api/v1/calendar-events${editor.event ? `/${encodeURIComponent(editor.event.id)}` : ''}`, body, editor.event ? 'PATCH' : 'POST', key, signal); if (!signal.aborted) { setEditor(null); setNotice('日程已保存'); } })} /></AcademicDialog> : null}
    {quickTask ? <AcademicDialog title="添加当天任务" busy={busy} onClose={() => setQuickTask(false)}><form className={academicStyles.form} onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget), title = String(form.get('title') ?? '').trim(); if (!title) return; const body = { title, plannedDate: date }, fingerprint = JSON.stringify(body); if (taskRetry.current.fingerprint !== fingerprint) taskRetry.current = { fingerprint, key: `calendar_task_${crypto.randomUUID()}` }; void act(async signal => { await academicWrite('/api/v1/tasks', body, 'POST', taskRetry.current.key, signal); if (!signal.aborted) { setQuickTask(false); setNotice('任务已添加，与课程模块使用同一条任务记录'); taskRetry.current = { fingerprint: '', key: '' }; } }, true).catch(cause => setError(cause instanceof Error ? cause.message : '任务保存失败')); }}><label>任务名称<input aria-label="任务名称" name="title" required maxLength={200} disabled={busy} placeholder="今天想完成什么？" /></label><p>计划日期：{date}</p>{error ? <p role="alert" className={styles.error}>{error}（输入已保留）</p> : null}<button className={styles.primary} data-module-button="primary" disabled={busy} type="submit">{busy ? '正在保存…' : '保存任务'}</button></form></AcademicDialog> : null}
    {detail ? <AcademicDialog title={academicDisplayText(detail.title)} kind="detail" busy={busy} onClose={() => { setDetail(null); setCancel(false); }}><div className={styles.detail}><p className={styles.detailType}>{detail.typeName || sourceLabels[detail.source]}{detail.cancelled ? ' · 已取消' : ''}{detail.showInMonth ? ' · 月历重要事项' : ''}</p><dl><dt>日期与时间</dt><dd>{detail.startDate}{detail.endDateExclusive > addAcademicDays(detail.startDate, 1) ? ` 至 ${addAcademicDays(detail.endDateExclusive, -1)}` : ''} · {timeLabel(detail)}</dd>{detail.teacher ? <><dt>任课老师</dt><dd>{academicDisplayText(detail.teacher)}</dd></> : null}{detail.location ? <><dt>地点</dt><dd>{academicDisplayText(detail.location)}</dd></> : null}{detail.description ? <><dt>备注</dt><dd>{detail.description}</dd></> : null}</dl>{error ? <p className={styles.error} role="alert">{error}</p> : null}{detail.editable ? cancel ? <div className={styles.confirm}><p>确认取消「{academicDisplayText(detail.title)}」？取消后保留记录，并从月历重要标记和时间冲突中移除。</p><button className={styles.danger} data-module-button="danger" disabled={busy} onClick={() => { void act(async signal => { await academicWrite(`/api/v1/calendar-events/${encodeURIComponent(detail.sourceId)}/cancel`, { expectedVersion: detail.sourceVersion }, 'POST', `calendar_cancel_${crypto.randomUUID()}`, signal); if (!signal.aborted) { setDetail(null); setNotice('日程已取消'); } }).catch(cause => setError(cause instanceof Error ? cause.message : '取消失败')); }}>确认取消</button><button className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={() => setCancel(false)}>保留日程</button></div> : <div className={styles.detailActions}><button className={styles.primary} data-module-button="primary" disabled={busy} onClick={() => void edit()}>编辑日程</button><button className={styles.danger} data-module-button="danger" disabled={busy} onClick={() => setCancel(true)}>取消日程</button></div> : detail.sourceUrl ? <><p className={styles.muted}>请在来源模块修改，日历会同步更新。</p><Link className={styles.secondary} data-module-button="secondary" to={detail.sourceUrl}>打开{sourceLabels[detail.source]}详情</Link></> : null}</div></AcademicDialog> : null}
  </div>;
}






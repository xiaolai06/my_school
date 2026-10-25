import { useEffect, useMemo, useRef, useState } from 'react';
import {useSearchParams} from 'react-router-dom';
import { JOURNAL_COMMON_TAGS, JOURNAL_MOODS, journalMoodLabel, journalMoodEmoji, journalToday, journalWeekRange, type JournalEntry, type JournalOverview } from '@orulink/shared';
import { IconArrowRight, IconCalendar, IconCheck, IconClose, IconJournal, IconPlus, IconSearch, IconTrash } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { journalApi, journalKey } from './api';
import { JournalDialog } from './JournalDialog';
import { JournalEditor } from './JournalEditor';
import { JournalMarkdown, PrivateJournalImage } from './Markdown';
import { QuickNote } from './QuickNote';
import { TagManager } from './TagManager';
import { JournalMonthNavigation, JournalSelect } from './JournalControls';
import { useJournalSync } from './useJournalSync';
import styles from './JournalPage.module.css';

type Tab = 'calendar' | 'notes' | 'timeline';
const tabs: Array<{ value: Tab; label: string }> = [{ value: 'calendar', label: '日历日记' }, { value: 'notes', label: '随手记' }, { value: 'timeline', label: '回顾时间线' }];
const formatMonth = (month: string) => `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5))} 月`;
const formatDate = (date: string) => `${formatMonth(date.slice(0, 7))} ${Number(date.slice(8))} 日`;
type WeekRange = ReturnType<typeof journalWeekRange>;
type Period = 'today' | 'week' | 'month';
const periodOptions: Array<{ value: Period; label: string }> = [{ value: 'today', label: '今日' }, { value: 'week', label: '本周' }, { value: 'month', label: '本月' }];
const formatWeek = ({ dateFrom, dateTo }: WeekRange) => `${formatDate(dateFrom)} — ${dateFrom.slice(0, 4) === dateTo.slice(0, 4) ? `${Number(dateTo.slice(5, 7))} 月 ${Number(dateTo.slice(8))} 日` : formatDate(dateTo)}`;
const excerpt = (content: string) => content.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '')
  .replace(/```[\s\S]*?```/g, ' [代码片段] ').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/\[[ xX]\]/g, '').replace(/[#*`>~|]/g, ' ').replace(/[-:]{2,}/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
const message = (cause: unknown) => cause instanceof Error ? cause.message : '读取失败，请稍后重试';

export function JournalPage() {
  const { user } = useAuth();
  return user ? <JournalWorkspace key={user.id} ownerId={user.id} /> : null;
}
function Calendar({ month, selected, week, period, overview, onMonth, onDate, onPeriod }: {
  month: string; selected: string | null; week: WeekRange | null; period: Period | null; overview: JournalOverview | null;
  onMonth: (month: string) => void; onDate: (date: string | null) => void; onPeriod: (period: Period) => void;
}) {
  const year = Number(month.slice(0, 4)); const number = Number(month.slice(5));
  const first = new Date(Date.UTC(year, number - 1, 1)); const offset = (first.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const counts = new Map(overview?.days.map(day => [day.date, day]) ?? []);
  return <section className={styles.calendar} aria-label="日记日历">
    <div className={styles.calendarHeading}><h3><IconCalendar size={17} />日记日历</h3><span><i className={styles.dayDot} />有记录</span></div>
    <JournalMonthNavigation month={month} onChange={onMonth} />
    <div className={styles.calendarGrid}>{['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day} className={styles.weekday}>{day}</span>)}
      {Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, cell) => {
        const number = cell - offset + 1;
        if (number < 1 || number > length) return <span key={cell} aria-hidden="true" />;
        const date = `${month}-${String(number).padStart(2, '0')}`; const day = counts.get(date); const count = day ? day.diaryCount + day.noteCount : 0;
        const inWeek = !!week && date >= week.dateFrom && date <= week.dateTo;
        return <button type="button" key={cell} className={`${date === journalToday() ? styles.today : ''} ${selected === date ? styles.selectedDay : ''} ${inWeek ? styles.weekDay : ''}`} aria-pressed={selected === date || inWeek}
          aria-label={`${date}${count ? `，${count} 条记录` : '，暂无记录'}`} title={count ? `${day?.diaryCount} 篇日记 · ${day?.noteCount} 条随手记` : '暂无记录'} onClick={() => onDate(selected === date ? null : date)}><span>{number}</span><i className={count ? styles.dayDot : ''} aria-hidden="true" /></button>;
      })}</div>
    <div className={styles.periodButtons} role="group" aria-label="日记快捷时间范围">{periodOptions.map(item => <button type="button" key={item.value} aria-pressed={period === item.value} onClick={() => onPeriod(item.value)}>{period === item.value ? <IconCheck size={13} /> : null}{item.label}</button>)}</div>
  </section>;
}
function EntryMeta({ entry }: { entry: JournalEntry }) {
  return <div className={styles.entryMeta} data-journal-meta>
    <div className={styles.entryMoment} aria-label="记录日期与时间">
      <time dateTime={entry.journalDate} data-journal-date><IconCalendar size={16} />{formatDate(entry.journalDate)}</time>
      {entry.localTime ? <span className={styles.entryTime} aria-label={`记录时间 ${entry.localTime}`} data-journal-clock>{entry.localTime}</span> : null}
      <span className={styles.entryKind}>{entry.kind === 'note' ? '随手记' : '日记'}</span>
    </div>
    {entry.mood || entry.location || entry.weather ? <div className={styles.entryContext} aria-label="当时的心情与环境">
      {entry.mood ? <span className={`${styles.contextFact} ${styles.moodBadge}`} data-journal-fact="mood"><span aria-hidden="true">{journalMoodEmoji(entry.mood)}</span><span className={styles.factLabel}>心情</span><span className={styles.factValue}>{journalMoodLabel(entry.mood)}</span></span> : null}
      {entry.location ? <span className={styles.contextFact} data-journal-fact="location" title={entry.location}><span className={styles.factLabel}>地点</span><span className={styles.factValue}>{entry.location}</span></span> : null}
      {entry.weather ? <span className={styles.contextFact} data-journal-fact="weather" title={entry.weather}><span className={styles.factLabel}>天气</span><span className={styles.factValue}>{entry.weather}</span></span> : null}
    </div> : null}
  </div>;
}
function EntryCard({ entry, onOpen }: { entry: JournalEntry; onOpen: () => void }) {
  return <article className={`${styles.entryCard} ${entry.kind === 'note' ? styles.noteCard : ''}`} data-journal-entry={entry.id}>
    {entry.coverMediaId && !entry.deletedAt ? <button type="button" className={styles.coverButton} aria-label={`查看 ${entry.title || '无标题记录'} 的图片`} onClick={onOpen}><PrivateJournalImage id={entry.coverMediaId} alt={entry.title || '记录封面'} /></button> : null}
    <div className={styles.entryCopy}><EntryMeta entry={entry} /><h3><button type="button" onClick={onOpen}>{entry.title || (entry.kind === 'note' ? '此刻的想法' : '无标题日记')}</button></h3><p>{excerpt(entry.content)}</p>
      {entry.tags.length ? <div className={styles.tags}>{entry.tags.map(tag => <span key={tag} data-sample={tag === '示例存档'}>{tag}</span>)}</div> : null}
      <button type="button" className={styles.readMore} onClick={onOpen}>{entry.deletedAt ? '查看 / 恢复' : '阅读全文'}<IconArrowRight size={15} /></button></div>
  </article>;
}
function exportMarkdown(entry: JournalEntry) {
  const metadata = [`date: ${entry.journalDate}`, `time: ${JSON.stringify(entry.localTime)}`, `location: ${JSON.stringify(entry.location)}`, `weather: ${JSON.stringify(entry.weather)}`, `mood: ${JSON.stringify(entry.mood ? journalMoodLabel(entry.mood) : null)}`, `tags: ${JSON.stringify(entry.tags)}`].join('\n');
  const url = URL.createObjectURL(new Blob([`---\n${metadata}\n---\n\n${entry.title ? `# ${entry.title}\n\n` : ''}${entry.content}\n`], { type: 'text/markdown;charset=utf-8' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${entry.journalDate}-${(entry.title || '随手记').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 50)}.md`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function JournalWorkspace({ ownerId }: { ownerId: string }) {
  const [params,setParams]=useSearchParams(),requestedEntry=params.get('entry');
  const [tab, setTab] = useState<Tab>('calendar'); const [month, setMonth] = useState(journalToday().slice(0, 7));
  const [selectedDate, setSelectedDate] = useState<string | null>(null); const [tag, setTag] = useState(''); const [mood, setMood] = useState(''); const [allDates, setAllDates] = useState(false);
  const [weekRange, setWeekRange] = useState<WeekRange | null>(null);
  const [search, setSearch] = useState(''); const [queryText, setQueryText] = useState(''); const [trash, setTrash] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [revision, setRevision] = useState(0); const [overview, setOverview] = useState<JournalOverview | null>(null); const [overviewError, setOverviewError] = useState('');
  const notifyChanged = useJournalSync(ownerId, () => setRevision(value => value + 1));
  const [list, setList] = useState<{ key: string; items: JournalEntry[]; cursor: string | null }>({ key: '', items: [], cursor: null });
  const [loading, setLoading] = useState(true); const [moreBusy, setMoreBusy] = useState(false); const [listError, setListError] = useState('');
  const [notice, setNotice] = useState(''); const [actionError, setActionError] = useState(''); const [actionBusy, setActionBusy] = useState(false);
  const [reader, setReader] = useState<JournalEntry | null>(null); const [editor, setEditor] = useState<{ entry: JournalEntry | null; kind: 'diary' | 'note' } | null>(null);
  const [confirm, setConfirm] = useState<{ entry: JournalEntry; restore: boolean } | null>(null); const [manager, setManager] = useState(false); const [image, setImage] = useState<string | null>(null);
  const lifetime = useRef(new AbortController()); const listController = useRef<AbortController | null>(null); const actionKeys = useRef(new Map<string, string>());
  useEffect(() => { lifetime.current = new AbortController(); return () => lifetime.current.abort(); }, []);
  useEffect(()=>{if(!requestedEntry)return;const c=new AbortController();void journalApi.get(requestedEntry,c.signal).then(entry=>{if(c.signal.aborted)return;if(entry.deletedAt){setActionError('这篇记录在回收站中，请先恢复。');return;}setReader(entry);setParams(previous=>{const next=new URLSearchParams(previous);next.delete('entry');return next;},{replace:true});}).catch(cause=>{if(!c.signal.aborted)setActionError(cause instanceof Error?cause.message:'无法打开这篇记录');});return()=>c.abort();},[requestedEntry,setParams]);

  useEffect(() => { const timer = setTimeout(() => setQueryText(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  const query = useMemo(() => new URLSearchParams({ limit: '20', kind: trash || tab === 'timeline' || (tab === 'calendar' && (tag || mood)) ? 'all' : tab === 'notes' ? 'note' : 'diary',
    deleted: String(trash), ...(queryText ? { q: queryText } : {}), ...(tag ? { tag } : {}), ...(mood ? { mood } : {}),
    ...(!trash && !allDates ? weekRange ? weekRange : { month, ...(selectedDate ? { date: selectedDate } : {}) } : {}) }), [tab, trash, queryText, tag, mood, allDates, month, selectedDate, weekRange]);
  const queryString = query.toString(); const listKey = `${queryString}:${revision}`;
  useEffect(() => {
    const controller = new AbortController(); setOverviewError('');
    void journalApi.overview(month, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])).then(result => { if (!controller.signal.aborted) setOverview(result); })
      .catch(cause => { if (!controller.signal.aborted) { setOverview(null); setOverviewError(message(cause)); } });
    return () => controller.abort();
  }, [month, revision]);
  useEffect(() => {
    const controller = new AbortController(); listController.current = controller; setLoading(true); setListError(''); setMoreBusy(false);
    void journalApi.list(new URLSearchParams(queryString), AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])).then(page => {
      if (!controller.signal.aborted) setList({ key: listKey, items: page.items, cursor: page.nextCursor });
    }).catch(cause => { if (!controller.signal.aborted) setListError(message(cause)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [queryString, listKey]);
  async function more() {
    if (moreBusy || !list.cursor || list.key !== listKey) return;
    const controller = listController.current; if (!controller) return;
    setMoreBusy(true); setListError('');
    try {
      const params = new URLSearchParams(queryString); params.set('cursor', list.cursor);
      const page = await journalApi.list(params, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
      if (!controller.signal.aborted) setList(previous => previous.key !== listKey ? previous : { ...previous, items: [...previous.items, ...page.items.filter(entry => !previous.items.some(old => old.id === entry.id))], cursor: page.nextCursor });
    } catch (cause) { if (!controller.signal.aborted) setListError(message(cause)); }
    finally { if (!controller.signal.aborted) setMoreBusy(false); }
  }
  const items = list.key === listKey ? list.items : [];
  const currentOverview = overview?.month === month ? overview : null;
  const suggestions = [...new Set([...(currentOverview?.preferences.favoriteTags ?? []), ...(currentOverview?.tags.map(item => item.tag) ?? []), ...JOURNAL_COMMON_TAGS])];
  const knownMoods = currentOverview?.moods?.map(item => item.mood) ?? [];
  const moodOptions = [...new Set([...JOURNAL_MOODS.map(item => item.value), ...knownMoods, ...(mood ? [mood] : [])])].map(value => ({ value, label: `${journalMoodEmoji(value)} ${journalMoodLabel(value)}` }));
  const groups = new Map<string, JournalEntry[]>();
  for (const entry of items) { const group = tab === 'timeline' ? entry.journalDate.slice(0, 7) : entry.journalDate; groups.set(group, [...groups.get(group) ?? [], entry]); }
  const period: Period | null = trash || allDates ? null : weekRange ? 'week' : selectedDate === journalToday() ? 'today' : !selectedDate && month === journalToday().slice(0, 7) ? 'month' : null;
  const heading = trash ? '回收站' : allDates ? '全部存档' : weekRange ? formatWeek(weekRange) : selectedDate ? formatDate(selectedDate) : formatMonth(month);
  const headingLabel = trash ? '给记录留一点余地' : weekRange && !allDates ? '本周 · 周一至周日' : selectedDate && !allDates ? selectedDate === journalToday() ? '今日' : '这一天' : allDates ? tabs.find(item => item.value === tab)?.label : '这个月';
  function choosePeriod(value: Period) {
    const today = journalToday(); setMonth(today.slice(0, 7)); setTrash(false); setAllDates(false);
    setSelectedDate(value === 'today' ? today : null); setWeekRange(value === 'week' ? journalWeekRange(today) : null);
  }
  function switchTab(value: Tab) { setTab(value); setTrash(false); setTag(''); setMood(''); setSelectedDate(null); setWeekRange(null); setAllDates(value !== 'calendar'); setNotice(''); }
  function chooseTag(value: string) { setTag(value); setAllDates(true); setSelectedDate(null); setWeekRange(null); setTrash(false); }
  function chooseMood(value: string) { setMood(value); setTrash(false); }
  function saved(entry: JournalEntry) {
    setEditor(null); setReader(null); setTrash(false); setMonth(entry.journalDate.slice(0, 7)); setSelectedDate(null); setWeekRange(null); setTag(''); setMood(''); setSearch(''); setQueryText('');
    setTab(entry.kind === 'note' ? 'notes' : 'calendar'); setAllDates(entry.kind === 'note'); setRevision(value => value + 1); notifyChanged(); setNotice('记录已保存到你的账号');
  }
  async function open(entry: JournalEntry) {
    if (actionBusy) return;
    setActionBusy(true); setActionError('');
    try { const current = await journalApi.get(entry.id, AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(10000)])); if (!lifetime.current.signal.aborted) setReader(current); }
    catch (cause) { if (!lifetime.current.signal.aborted) setActionError(message(cause)); }
    finally { if (!lifetime.current.signal.aborted) setActionBusy(false); }
  }
  async function apply() {
    if (!confirm || actionBusy) return;
    setActionBusy(true); setActionError('');
    const operation = `${confirm.restore}:${confirm.entry.id}:${confirm.entry.version}`;
    const key = actionKeys.current.get(operation) ?? journalKey(); actionKeys.current.set(operation, key);
    try {
      const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(15000)]);
      if (confirm.restore) await journalApi.restore(confirm.entry, key, signal); else await journalApi.delete(confirm.entry, key, signal);
      if (lifetime.current.signal.aborted) return;
      setConfirm(null); setReader(null); setRevision(value => value + 1); notifyChanged(); setNotice(confirm.restore ? '记录已恢复' : '记录已移入回收站，可在 30 天内恢复');
    } catch (cause) { if (!lifetime.current.signal.aborted) setActionError(message(cause)); }
    finally { if (!lifetime.current.signal.aborted) setActionBusy(false); }
  }
  return <div className={styles.page}>
    
    <section className={styles.workspace} data-module-surface aria-label="私人日记内容" data-journal-workspace data-view={trash ? 'trash' : tab}>
      <div className={styles.workspaceToolbar} data-module-toolbar><nav className={styles.tabs} data-module-tabs="filled" aria-label="日记视图">{tabs.map(item => <button type="button" key={item.value} aria-pressed={tab === item.value && !trash} onClick={() => switchTab(item.value)}>{item.value === 'calendar' ? <IconCalendar size={18} /> : item.value === 'notes' ? <IconJournal size={18} /> : null}{item.label}</button>)}</nav>
        <div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" onClick={() => setEditor({ entry: null, kind: 'note' })}>写随手记</button><button type="button" className={styles.primary} data-module-button="primary" onClick={() => setEditor({ entry: null, kind: 'diary' })}><IconPlus size={17} />写日记</button></div>
        <label className={styles.search} data-module-search><IconSearch size={17} /><input type="search" aria-label="搜索日记" placeholder="搜索标题、正文、地点…" value={search} maxLength={100} onChange={event => setSearch(event.target.value)} /></label></div>
      <div className={styles.workspaceGrid}><aside className={styles.sidebar} aria-label="日记筛选与统计" data-mobile-open={mobileFiltersOpen}>
        <button type="button" className={styles.mobileFilters} aria-expanded={mobileFiltersOpen} onClick={() => setMobileFiltersOpen(value => !value)}>日历 / 心情 / 标签<span>{mobileFiltersOpen ? '收起 ↑' : '展开 ↓'}</span></button>
        <Calendar month={month} selected={allDates || trash ? null : selectedDate} week={allDates || trash ? null : weekRange} period={period} overview={currentOverview}
          onPeriod={choosePeriod} onMonth={value => { setMonth(value); setSelectedDate(null); setWeekRange(null); setTrash(false); setAllDates(false); }}
          onDate={value => { setSelectedDate(value); setWeekRange(null); setAllDates(false); setTrash(false); }} />
        {overviewError ? <div className={styles.error} role="alert">日历统计读取失败：{overviewError}<button type="button" onClick={() => setRevision(value => value + 1)}>重试</button></div> : null}
        <section className={styles.statistics} aria-label="本月记录统计"><h3>本月记录</h3><div><span><strong>{currentOverview?.diaryCount ?? '—'}</strong>篇日记</span><span><strong>{currentOverview?.noteCount ?? '—'}</strong>条随手记</span><span><strong>{currentOverview?.recordedDays ?? '—'}</strong>个记录日</span></div></section>
        <section className={styles.moodSidebar} aria-label="心情筛选"><div className={styles.sectionHeading}><h3>心情检索</h3><span className={styles.sidebarCaption}>全部存档</span></div>
          <JournalSelect label="筛选心情" value={mood} searchable searchPlaceholder="搜索心情…" options={[{ value: '', label: '全部心情' }, ...moodOptions]} onChange={chooseMood} />
          <div className={styles.tagCloud}>{currentOverview?.moods?.map(item => <button type="button" key={item.mood} aria-label={`筛选心情 ${journalMoodLabel(item.mood)}`} aria-pressed={mood === item.mood} onClick={() => chooseMood(mood === item.mood ? '' : item.mood)}>{mood === item.mood ? <IconCheck size={14} /> : <span aria-hidden="true">{journalMoodEmoji(item.mood)}</span>}{journalMoodLabel(item.mood)}<span>{item.count}</span></button>)}</div>
          {!knownMoods.length ? <p className={styles.sidebarHint}>记录心情，在这里回看自己的起伏。</p> : null}
        </section>
        <section className={styles.tagSidebar}><div className={styles.sectionHeading}><h3>我的标签</h3><button type="button" disabled={!currentOverview} onClick={() => setManager(true)}>管理常用</button></div>
          <div className={styles.tagCloud}>{suggestions.map(value => <button type="button" aria-pressed={tag === value} key={value} onClick={() => tag === value ? setTag('') : chooseTag(value)}>{tag === value ? <IconCheck size={14} /> : null}{value}<span>{currentOverview?.tags.find(item => item.tag === value)?.count ?? 0}</span></button>)}</div></section>
        <button type="button" className={styles.trashCard} aria-label="回收站" aria-pressed={trash} onClick={() => { setTrash(value => !value); setTag(''); setMood(''); }}>
          <span className={styles.trashIcon}><IconTrash size={21} /></span><span className={styles.trashCopy}><strong>回收站</strong><span>删除的记录，30 天内可恢复</span></span><IconArrowRight size={17} />
        </button>
      </aside><div className={styles.main}>
        <div className={`${styles.listHeading} ${trash ? styles.trashHeading : ''}`}><div><span className={styles.headingLabel}>{headingLabel}</span><h2>{heading}</h2><p>{trash ? '记录会在这里保留 30 天，恢复后重新回到你的日历。' : tag || mood ? '按标签和心情寻找片段，继续搜索可以进一步缩小范围。' : tab === 'notes' ? '不必成篇，一闪而过的想法也值得收藏。' : '每一个平凡的日子，都值得被记住。'}</p></div>{trash ? <IconTrash size={32} /> : null}</div>
        {tag || mood ? <div className={styles.activeFilters} aria-label="当前筛选条件">{tag ? <button type="button" aria-label="清除标签筛选" onClick={() => setTag('')}>标签 · {tag}<IconClose size={14} /></button> : null}{mood ? <button type="button" aria-label="清除心情筛选" onClick={() => setMood('')}>心情 · {journalMoodLabel(mood)}<IconClose size={14} /></button> : null}<button type="button" className={styles.clearFilters} onClick={() => { setTag(''); setMood(''); }}>清除筛选</button></div> : null}
        {notice ? <p className={styles.notice} role="status">{notice}<button type="button" aria-label="关闭提示" onClick={() => setNotice('')}>×</button></p> : null}
        {actionError && !confirm ? <p className={styles.error} role="alert">{actionError}</p> : null}
        {tab === 'notes' && !trash && !editor ? <QuickNote ownerId={ownerId} date={selectedDate ?? journalToday()} onExpand={() => setEditor({ entry: null, kind: 'note' })} onSaved={saved} /> : null}
        {tab === 'timeline' && !trash && currentOverview?.memories.length ? <section className={styles.memories} aria-label="往年今日"><h3>往年今日</h3><div>{currentOverview.memories.map(entry => <button type="button" key={entry.id} onClick={() => void open(entry)}><time>{entry.journalDate}</time><strong>{entry.title || excerpt(entry.content).slice(0, 24)}</strong></button>)}</div></section> : null}
        {loading ? <p className={styles.loading} role="status">正在读取你的记录…</p> : null}
        {listError ? <div className={styles.error} role="alert">{listError}<button type="button" onClick={() => setRevision(value => value + 1)}>重新读取</button></div> : null}
        {!loading && !listError && !items.length ? <div className={styles.empty}>{trash ? <IconTrash size={32} /> : <IconJournal size={32} />}<h3>{trash ? '回收站是空的' : search || tag || mood ? '没有找到匹配的记录' : '这里还没有记录'}</h3><p>{trash ? '这里暂时没有需要恢复的记录。' : search || tag || mood ? '试试其他关键词、心情或标签，也可以切换到回顾时间线。' : '从一篇日记、一张照片，或一句随手记开始。'}</p>{trash ? <button type="button" className={styles.secondary} data-module-button="secondary" onClick={() => setTrash(false)}>返回日记</button> : <button type="button" className={styles.primary} data-module-button="primary" onClick={() => setEditor({ entry: null, kind: tab === 'notes' ? 'note' : 'diary' })}>写下第一条记录</button>}</div> : null}
        <div className={tab === 'timeline' ? styles.timeline : styles.entryList}>{[...groups].map(([group, entries]) => <section className={styles.entryGroup} key={group} aria-label={`${group}的记录`}><h3 className={styles.groupDate}>{tab === 'timeline' ? formatMonth(group) : group}<span>{entries.length} 条</span></h3>{entries.map(entry => <EntryCard key={entry.id} entry={entry} onOpen={() => void open(entry)} />)}</section>)}</div>
        {list.key === listKey && list.cursor ? <button type="button" className={styles.loadMore} disabled={moreBusy} onClick={() => void more()}>{moreBusy ? '读取中…' : '加载更早的记录'}</button> : null}
      </div></div>
    </section>
    {editor ? <JournalEditor ownerId={ownerId} entry={editor.entry} kind={editor.kind} date={selectedDate ?? journalToday()} initialTag={tag || undefined} suggestions={suggestions} knownMoods={knownMoods} onClose={() => setEditor(null)} onSaved={saved} /> : null}
    {reader ? <JournalDialog title={reader.title || (reader.kind === 'note' ? '此刻的想法' : '无标题日记')} wide onClose={() => setReader(null)}><article className={styles.reader}>
      <EntryMeta entry={reader} /><div className={styles.tags}>{reader.tags.map(value => <button type="button" key={value} onClick={() => { setReader(null); chooseTag(value); }}>{value}</button>)}</div>
      {reader.deletedAt ? <p className={styles.notice}>这条记录已删除；恢复后才能查看图片或编辑。</p> : null}
      <JournalMarkdown content={reader.content} mediaIds={reader.deletedAt ? [] : reader.mediaIds} onImage={setImage} />
      {!reader.deletedAt && reader.mediaIds.length ? <div className={styles.readerGallery}>{reader.mediaIds.map((id, index) => <PrivateJournalImage key={id} id={id} alt={`日记图片 ${index + 1}`} onOpen={setImage} />)}</div> : null}
      <footer className={styles.readerFooter}><span className={styles.hint}>v{reader.version} · 更新于 {new Date(reader.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</span><div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" onClick={() => exportMarkdown(reader)}>导出 MD</button>
        {reader.deletedAt ? <button type="button" className={styles.primary} data-module-button="primary" onClick={() => { setActionError(''); setConfirm({ entry: reader, restore: true }); }}>恢复记录</button>
          : <><button type="button" className={styles.danger} data-module-button="danger" onClick={() => { setActionError(''); setConfirm({ entry: reader, restore: false }); }}>移入回收站</button><button type="button" className={styles.primary} data-module-button="primary" onClick={() => { setEditor({ entry: reader, kind: reader.kind }); setReader(null); }}>编辑记录</button></>}</div></footer>
    </article></JournalDialog> : null}
    {confirm ? <JournalDialog title={confirm.restore ? '恢复这条记录？' : '移入回收站？'} onClose={() => { if (!actionBusy) { setConfirm(null); setActionError(''); } }}><div className={styles.confirmation}><p>{confirm.restore ? '恢复后会重新出现在日历、标签和时间线中。' : '记录及图片不会立即清除，你可以在 30 天内恢复。'}</p>{actionError ? <p className={styles.error} role="alert">{actionError}</p> : null}<div className={styles.actions}><button type="button" className={styles.secondary} data-module-button="secondary" disabled={actionBusy} onClick={() => { setConfirm(null); setActionError(''); }}>取消</button><button type="button" className={confirm.restore ? styles.primary : styles.danger} disabled={actionBusy} onClick={() => void apply()}>{actionBusy ? '处理中…' : confirm.restore ? '确认恢复' : '确认移入回收站'}</button></div></div></JournalDialog> : null}
    {manager && currentOverview ? <TagManager preferences={currentOverview.preferences} onClose={() => setManager(false)} onSaved={() => { setManager(false); setRevision(value => value + 1); notifyChanged(); setNotice('常用标签已保存'); }} /> : null}
    {image ? <JournalDialog title="查看图片" wide onClose={() => setImage(null)}><div className={styles.lightbox}><PrivateJournalImage id={image} alt="日记图片大图" /></div></JournalDialog> : null}
  </div>;
}

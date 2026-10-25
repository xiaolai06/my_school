import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import { academicLocalParts, addAcademicDays, taskUrgency, type AcademicSnapshot, type Course, type CourseOccurrence, type Project, type Task, type Term, type AcademicPerson } from '@orulink/shared';
import { IconArrowRight, IconBook, IconCalendar, IconFolder, IconPlus, IconSearch, IconTasks, IconUsers } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { useDataRefresh } from '@/lib/useDataRefresh';
import { academicSnapshot, academicOccurrences, academicWrite, projectPeople } from './api';
import { CourseEditor, ProjectEditor, TermEditor } from './Editors';
import { TaskEditor, type TaskPreset } from './TaskEditor';
import { AcademicDialog, AcademicSelect } from './controls';
import { CollaborationPanel } from './CollaborationPanel';
import { academicDateLabel, fixedRuleDate } from './schedule';
import { academicDisplayText, academicDisplayTags } from './presentation';
import { WorkSearchBar } from './WorkSearchBar';
import { workDateWindow, workTaskMatches, type WorkDateQuery } from './work-filters';
import styles from './AcademicsPage.module.css';

const tabs = [{ id: 'courses', label: '课程' }, { id: 'projects', label: '项目' }, { id: 'work', label: '作业与考试' }] as const;
type View = typeof tabs[number]['id'];
const empty: AcademicSnapshot = { terms: [], courses: [], rules: [], projects: [], tasks: [], people: [], organizations: [], contacts: [], invitations: [] };
const weekdays = ['周一','周二','周三','周四','周五','周六','周日'];
const statusName: Record<Task['status'],string> = { open: '待开始', in_progress: '进行中', submitted: '待验收', done: '已完成', cancelled: '已取消' };
const kindName: Record<Task['kind'],string> = { task: '独立任务', project_task: '项目子任务', assignment: '作业', exam: '考试' };
const dateText = (value: string | null, timezone = 'Asia/Shanghai') => { if (!value) return '未设置'; const p = academicLocalParts(value, timezone); return `${academicDateLabel(p.date, p.date.slice(0,4)!==academicLocalParts(new Date()).date.slice(0,4))} ${p.time}`; };
const activeTask = (task: Task) => !['done','cancelled'].includes(task.status);
const progress = (tasks: Task[]) => { const parents = new Set(tasks.filter(task => task.source.kind === 'task').map(task => task.source.id)); const leaves = tasks.filter(task => !parents.has(task.id) && task.status !== 'cancelled'); return { total: leaves.length, done: leaves.filter(task => task.status === 'done').length, percent: leaves.length ? Math.round(leaves.filter(task => task.status === 'done').length / leaves.length * 100) : 0 }; };
type Editor = { kind: 'course'; entity?: Course } | { kind: 'project'; entity?: Project } | { kind: 'task'; entity?: Task; preset?: TaskPreset };
type Aux = { kind: 'term'; entity?: Term } | { kind: 'people' };
type Confirmation = { title: string; description: string; label: string; danger?: boolean; perform: () => Promise<void> };

export function AcademicsPage() {
  const { user } = useAuth(); const userId = user?.id ?? '';
  const [params,setParams] = useSearchParams();
  const view: View = tabs.some(tab => tab.id === params.get('view')) ? params.get('view') as View : 'courses';
  const [snapshot,setSnapshot] = useState<{ userId: string; data: AcademicSnapshot } | null>(null);
  const data = snapshot?.userId === userId ? snapshot.data : empty;
  const [loading,setLoading] = useState(true), [error,setError] = useState(''), [busy,setBusy] = useState(false), [notice,setNotice] = useState('');
  const [termId,setTermId] = useState(''), [search,setSearch] = useState('');
  const [workFilter,setWorkFilter] = useState('school');
  const [workToday,setWorkToday] = useState(() => academicLocalParts(new Date()).date);
  const [workQuery,setWorkQuery] = useState<WorkDateQuery & { courseId: string }>(() => { const date=academicLocalParts(new Date()).date; return {courseId:'',period:'all',date,from:date,to:date}; });
  const [nextClasses,setNextClasses] = useState<CourseOccurrence[]>([]);
  const [calendarLoading,setCalendarLoading] = useState(false), [calendarError,setCalendarError] = useState('');
  const [roster,setRoster] = useState<AcademicPerson[]>([]);
  const [editor,setEditor] = useState<Editor | null>(null), [aux,setAux] = useState<Aux | null>(null);
  const [confirmation,setConfirmation] = useState<Confirmation | null>(null), [confirmationError,setConfirmationError] = useState(''), [confirmationBusy,setConfirmationBusy] = useState(false);
  const alive = useRef(true), actionLock = useRef(false), confirmationLock = useRef(false), generation = useRef(0), loadController = useRef<AbortController | null>(null), createSeen = useRef('');
  const lifetime = useRef(new AbortController());
  const write = <T,>(path: string, body: unknown, method: 'POST'|'PATCH'|'DELETE' = 'POST', key?: string) => academicWrite<T>(path,body,method,key,lifetime.current.signal);
  const term = data.terms.find(value => value.id === termId);
  const course = data.courses.find(value => value.id === params.get('course'));
  const project = data.projects.find(value => value.id === params.get('project'));
  const termCourses = data.courses.filter(course => !termId || course.termId === termId);
  const visibleCourses = termCourses.filter(course => `${course.name} ${course.teacherNote} ${course.location}`.toLowerCase().includes(search.toLowerCase()));
  const visibleProjects = data.projects.filter(project => (!termId || !project.courseId || termCourses.some(course=>course.id===project.courseId)) && `${project.name} ${project.description} ${project.tags.join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  const chooseTerm = (id: string) => { setTermId(id); setWorkQuery(previous=>({...previous,courseId:''})); };
  const workDates = { ...workQuery, today: workToday };
  const workWindow = workDateWindow(workDates);
  const scopedWork = data.tasks.filter(task => workTaskMatches(task,workFilter,workQuery.courseId,workDates) && (!termId || !task.courseId || termCourses.some(course=>course.id===task.courseId)) && `${task.title} ${task.description}`.toLowerCase().includes(search.toLowerCase()));
  const resetWork = () => { const date=academicLocalParts(new Date()).date; setWorkToday(date); setSearch(''); setWorkFilter('school'); setWorkQuery({courseId:'',period:'all',date,from:date,to:date}); };
  const people = useMemo(() => new Map([...data.people,...roster].map(person => [person.id,person.name])), [data.people,roster]);
  const refresh = async () => {
    loadController.current?.abort(); const controller = new AbortController(); loadController.current = controller; const current = generation.current;
    const result = await academicSnapshot(AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])).catch(cause => { if (controller.signal.aborted) return null; throw cause; });
    if (!result || !alive.current || current !== generation.current || controller.signal.aborted) return;
    setSnapshot({ userId, data: result });
    setTermId(previous => result.terms.some(term => term.id === previous) ? previous : '');
    setWorkQuery(previous=>result.courses.some(course=>course.id===previous.courseId)?previous:{...previous,courseId:''});
    setError('');
    return result;
  };
  useEffect(() => {
    lifetime.current.abort(); lifetime.current = new AbortController();
    alive.current = true; const current = ++generation.current; actionLock.current = false; setBusy(false); setSnapshot(null); setTermId(''); resetWork(); setLoading(true); setError(''); setEditor(null); setAux(null); setConfirmation(null); setConfirmationError(''); setConfirmationBusy(false); setRoster([]); setNextClasses([]);
    void refresh().catch(cause => { if (alive.current && generation.current === current) setError(cause instanceof Error ? cause.message : '读取失败'); }).finally(() => { if (alive.current && generation.current === current) setLoading(false); });
    return () => { alive.current = false; generation.current++; lifetime.current.abort(); loadController.current?.abort(); };
  }, [userId]);
  useEffect(() => { const update = () => { if(document.visibilityState==='visible')setWorkToday(academicLocalParts(new Date()).date); }; const timer=window.setInterval(update,60000); window.addEventListener('focus',update); document.addEventListener('visibilitychange',update); return()=>{window.clearInterval(timer);window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);}; },[]);
  useDataRefresh(userId, () => {
    if (loading || actionLock.current) return;
    const current = generation.current;
    void refresh().catch(cause => {
      if (alive.current && current === generation.current && !loadController.current?.signal.aborted) setError(cause instanceof Error ? cause.message : '读取失败');
    });
  });
  useEffect(() => {
    const create = params.get('create') ?? '';
    if (!loading && create && create !== createSeen.current) { createSeen.current = create; if (create === 'course' || create === 'project' || create === 'task') setEditor({ kind: create }); }
  }, [loading,params]);
  useEffect(() => {
    if (!snapshot || snapshot.userId !== userId) return;
    const controller = new AbortController(); setCalendarLoading(true); setCalendarError('');
    void academicOccurrences(academicLocalParts(new Date()).date,addAcademicDays(academicLocalParts(new Date()).date,60),termId,controller.signal).then(values => { if (!controller.signal.aborted) setNextClasses(values); }).catch(cause => { if (!controller.signal.aborted) { setNextClasses([]); setCalendarError(cause instanceof Error ? cause.message : '课表读取失败'); } }).finally(() => { if (!controller.signal.aborted) setCalendarLoading(false); });
    return () => controller.abort();
  }, [snapshot,termId,userId]);
  useEffect(() => {
    const controller = new AbortController(); setRoster([]);
    if (project) void projectPeople(project.id,controller.signal).then(values => { if (!controller.signal.aborted) setRoster(values); }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '成员读取失败'); });
    return () => controller.abort();
  }, [project?.id,snapshot]);
  const select = (next: View, id?: string) => { if (next !== view) setSearch(''); const query = new URLSearchParams(); query.set('view',next); if (id && next === 'courses') query.set('course',id); if (id && next === 'projects') query.set('project',id); setParams(query); };
  const closeEditor = () => { if (busy) return; setEditor(null); const next = new URLSearchParams(params); next.delete('create'); setParams(next,{ replace: true }); createSeen.current = ''; };
  const mutate = async <T,>(operation: () => Promise<T>): Promise<T> => {
    if (actionLock.current) throw new Error('正在处理上一项操作');
    actionLock.current = true; setBusy(true); setNotice('');
    const current = generation.current;
    try { const result = await operation(); if (alive.current && current === generation.current) { await refresh(); setNotice('已保存，课程、项目、任务和日历已同步刷新。'); } return result; }
    finally { if (current === generation.current) { actionLock.current = false; if (alive.current) setBusy(false); } }
  };
  const act = async (operation: () => Promise<unknown>) => { const current = generation.current; try { await mutate(operation); } catch (cause) { if (alive.current && generation.current === current) setError(cause instanceof Error ? cause.message : '操作失败'); } };
  const saveEditor = async (body: Record<string,unknown>, key: string) => {
    if (!editor) return;
    const path = `/api/v1/${editor.kind === 'course' ? 'courses' : editor.kind === 'project' ? 'projects' : 'tasks'}`;
    const entity = editor.entity, current = generation.current;
    const result = await mutate(() => write<Course | Project | Task>(path + (entity ? `/${entity.id}` : ''),body,entity ? 'PATCH' : 'POST',key));
    if (!alive.current || current !== generation.current) return;
    setEditor(null); createSeen.current = '';
    const query = new URLSearchParams(params); query.delete('create'); setParams(query,{ replace: true });
    if (!entity && editor.kind === 'course') select('courses');
    if (!entity && editor.kind === 'project') select('projects');
    if ('title' in result && result.kind === 'task' && view === 'work') setWorkFilter('all');
  };
  const reloadDraftVersion = async () => {
    if (!editor?.entity || busy) return;
    const entityId = editor.entity.id, kind = editor.kind;
    try {
      const latest = await refresh(); if (!latest || !alive.current) return;
      const record = (kind === 'course' ? latest.courses : kind === 'project' ? latest.projects : latest.tasks).find(value => value.id === entityId);
      if (!record) throw new Error('该记录已被删除，请复制草稿后另建内容');
      setEditor(current => {
        if (!current?.entity || current.entity.id !== entityId) return current;
        if (current.kind === 'course') return { ...current, entity: { ...current.entity, version: record.version } };
        if (current.kind === 'project') return { ...current, entity: { ...current.entity, version: record.version } };
        return { ...current, entity: { ...current.entity, version: record.version } };
      });
      setNotice(`最新版本 ${record.version} 已读取，草稿未替换，请核对后再保存。`);
    } catch (cause) { throw cause instanceof Error ? cause : new Error('最新版本读取失败'); }
  };
  const confirm = (value: Confirmation) => { setConfirmationError(''); setConfirmation(value); };
  const applyConfirmation = async () => {
    if (!confirmation || busy || confirmationLock.current) return;
    confirmationLock.current = true; setConfirmationBusy(true); const current = generation.current;
    try { setConfirmationError(''); await confirmation.perform(); if (alive.current && current === generation.current) setConfirmation(null); }
    catch (cause) { if (alive.current && current === generation.current) setConfirmationError(cause instanceof Error ? cause.message : '操作失败，请重试'); }
    finally { confirmationLock.current = false; if (alive.current && current === generation.current) setConfirmationBusy(false); }
  };
  const remove = (kind: 'courses'|'projects'|'tasks', value: Course|Project|Task) => confirm({
    title: `删除「${academicDisplayText('name' in value ? value.name : value.title)}」？`, description: '删除会同步影响各入口。有课程作业、项目或子任务等关联时，服务器会阻止删除，请先处理关联记录。', label: '确认删除', danger: true,
    perform: async () => { await mutate(() => write(`/api/v1/${kind}/${value.id}`,{ expectedVersion: value.version },'DELETE')); if (value.id === course?.id || value.id === project?.id) select(view); },
  });
  const taskAction = (task: Task, action: string) => void act(() => write(`/api/v1/tasks/${task.id}/${action}`,{ expectedVersion: task.version }));
  const sourceName = (task: Task) => task.source.kind === 'project' ? `项目 · ${academicDisplayText(data.projects.find(p => p.id === task.projectId)?.name ?? '关联项目')}` : task.source.kind === 'course' ? `课程 · ${academicDisplayText(data.courses.find(c => c.id === task.courseId)?.name ?? '关联课程')}` : task.source.kind === 'task' ? `父任务 · ${academicDisplayText(data.tasks.find(p => p.id === task.source.id)?.title ?? '关联任务')}` : '独立任务';
  const taskList = (items: Task[], compact = false) => <div className={styles.taskList}>{items.length ? items.map(task => {
    const owner = task.ownerUserId === userId || data.projects.find(p => p.id === task.projectId)?.ownerUserId === userId;
    const canProgress = owner || task.assigneeId === userId;
    const urgency = taskUrgency(task);
    const overdue = urgency.overdue;
    return <article className={`${styles.taskItem} ${task.status === 'done' ? styles.completedTask : ''}`} key={task.id} data-task-id={task.id}>
      <div className={styles.taskHeading}><span className={`${styles.typeBadge} ${task.kind === 'exam' ? styles.examBadge : ''}`}>{kindName[task.kind]}</span><h4>{academicDisplayText(task.title)}</h4><span className={styles.statusBadge}>{statusName[task.status]}</span></div>
      <p className={styles.taskSource}>{sourceName(task)}</p>
      {task.description && !compact ? <p className={styles.description}>{academicDisplayText(task.description)}</p> : null}
      <div className={styles.taskMeta}>
        <span><IconUsers size={15} />{task.assigneeId || task.assigneeName ? <strong className={styles.keyValue}>{task.assigneeId ? people.get(task.assigneeId) ?? '成员暂不可用' : task.assigneeName}</strong> : '尚未分配'}</span>
        <time className={overdue ? styles.overdue : ''} dateTime={task.dueAt ?? undefined}><IconCalendar size={15} />{task.dueAt ? <strong className={styles.keyValue}>{dateText(task.dueAt)}</strong> : '未设置'}{overdue ? ' · 已逾期' : ''}</time>
        <span>开始：{task.startsAt ? <strong className={styles.keyValue}>{dateText(task.startsAt)}</strong> : '未设置'}</span>
        <span title={urgency.reason}><strong className={styles.keyValue}>{urgency.label}</strong>优先级 · {task.priorityMode === 'manual' ? '手动' : '自动'}</span>
        {task.references.length ? <span>含参考内容</span> : null}
        {task.plannedDate ? <span>计划：<strong className={styles.keyValue}>{academicDateLabel(task.plannedDate)}</strong></span> : null}
      </div>
      {!compact ? <div className={styles.taskActions}>
        {canProgress && task.status === 'open' ? <button disabled={busy} onClick={() => taskAction(task,'start')}>开始</button> : null}
        {canProgress && ['open','in_progress'].includes(task.status) ? <button disabled={busy} onClick={() => taskAction(task,'complete')}>完成</button> : null}
        {canProgress && ['done','cancelled'].includes(task.status) ? <button disabled={busy} onClick={() => taskAction(task,'restore')}>重开</button> : null}
        {canProgress && activeTask(task) ? <button disabled={busy} onClick={() => taskAction(task,'cancel')}>取消任务</button> : null}
        {owner ? <><button disabled={busy} onClick={() => setEditor({ kind:'task',entity:task })}>编辑</button><button disabled={busy} onClick={() => setEditor({ kind:'task',preset:{ parentId:task.id } })}>＋子任务</button><button disabled={busy} onClick={() => void remove('tasks',task)}>删除</button></> : null}
      </div> : null}
    </article>;
  }) : <Empty title="还没有相关任务" description="新建后会自动关联课程或项目，并在日历与近期安排中显示。" />}</div>;
  const courseCard = (value: Course) => {
    const next = nextClasses.find(item => item.courseId === value.id && !item.cancelled && item.time.startsAt >= new Date().toISOString());
    return <article className={styles.courseCard} key={value.id} data-course-id={value.id} style={{ '--course-color': value.color } as CSSProperties}>
      <button className={styles.cardMain} onClick={() => select('courses',value.id)}><div className={styles.courseTitle}><span className={styles.courseIcon}><IconBook size={23} /></span><h3>{academicDisplayText(value.name)}</h3></div><dl className={styles.courseInfo}><div><dt>任课老师</dt><dd>{academicDisplayText(value.teacherNote)}</dd></div><div><dt>上课地点</dt><dd>{academicDisplayText(value.location)}</dd></div><div><dt>下一节课</dt><dd data-emphasis={Boolean(next)}>{next ? dateText(next.time.startsAt, next.time.timezone) : calendarLoading ? '正在读取课表…' : '查询范围内暂无安排'}</dd></div></dl></button>
      <div className={styles.cardFooter}><button className={styles.textButton} onClick={() => select('courses',value.id)}><IconTasks size={17} />查看作业与考试</button><button className={styles.secondaryButton} data-module-button="secondary" aria-label={`编辑课程：${academicDisplayText(value.name)}`} disabled={busy} onClick={() => setEditor({kind:'course',entity:value})}>编辑课程</button></div>
    </article>;
  };
  const projectCard = (value: Project) => { const info = progress(data.tasks.filter(task => task.projectId === value.id)); return <article className={`${styles.projectCard} ${project?.id === value.id ? styles.selectedCard : ''}`} key={value.id} data-project-id={value.id}>
    <button className={styles.cardMain} onClick={() => select('projects',value.id)}><div className={styles.projectTitle}><span className={styles.projectIcon}><IconFolder size={23} /></span><h3>{academicDisplayText(value.name)}</h3><span className={styles.statusBadge}>{value.status === 'active' ? '进行中' : value.status === 'completed' ? '已完成' : '已归档'}</span></div><p className={styles.projectIntro}>{academicDisplayText(value.description) || '尚未填写项目介绍'}</p><div className={styles.progressLine}><progress max={100} value={info.percent} /><strong>{info.total ? `${info.percent}%` : '暂无任务'}</strong></div><div className={styles.tags}>{academicDisplayTags(value.tags).map(tag => <span key={tag}>{tag}</span>)}</div><div className={styles.projectMeta}><span><IconUsers size={15} /><strong>{value.memberIds.length}</strong> 位成员</span><span><IconCalendar size={15} />{value.dueAt ? <strong>{academicDateLabel(academicLocalParts(value.dueAt).date)}</strong> : '未设截止'}</span></div></button><div className={styles.cardFooter}><button className={styles.textButton} onClick={() => select('projects',value.id)}>查看项目<IconArrowRight size={15} /></button>{value.ownerUserId === userId ? <button className={styles.secondaryButton} data-module-button="secondary" aria-label={`编辑项目：${academicDisplayText(value.name)}`} disabled={busy} onClick={() => setEditor({kind:'project',entity:value})}>编辑项目</button> : null}</div>
  </article>; };
  const incomingCount = data.contacts.filter(contact=>contact.recipientUserId===userId&&contact.state==='pending').length;
  return <div className={styles.page}>
    
    <section className={styles.workspace} data-module-surface aria-label="课程与项目工作区" data-academic-workspace><div className={styles.toolbar} data-module-toolbar data-module-control-bar><div className={styles.tabs} data-module-tabs="filled" role="tablist" aria-label="课程与项目视图">{tabs.map((tab,index) => <button id={`academic-tab-${tab.id}`} key={tab.id} type="button" role="tab" aria-selected={view === tab.id} aria-controls="academic-panel" tabIndex={view === tab.id ? 0 : -1} onClick={() => select(tab.id)} onKeyDown={event => { if (!['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) return; event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; select(tabs[next]!.id); document.getElementById(`academic-tab-${tabs[next]!.id}`)?.focus(); }}>{tab.id === 'courses' ? <IconBook size={17} /> : tab.id === 'projects' ? <IconFolder size={17} /> : <IconTasks size={17} />}{tab.label}</button>)}</div><div className={styles.toolbarTools}>{view!=='work' ? <label className={styles.search} data-module-search><IconSearch size={18} /><input type="search" aria-label="搜索课程项目任务" placeholder="搜索名称、老师、地点或标签" value={search} onChange={event => setSearch(event.target.value)} />{search ? <button type="button" aria-label="清除搜索" onClick={() => setSearch('')}>×</button> : null}</label> : null}<div className={styles.toolbarActions}><button className={styles.secondaryButton} data-module-button="secondary" aria-label="管理协作成员与申请" disabled={loading || busy} onClick={() => setAux({kind:'people'})}><IconUsers size={17} />协作成员{incomingCount ? <span className={styles.pendingCount} aria-label={`${incomingCount}条待我处理的协作申请`}>{incomingCount}</span> : null}</button>{view !== 'work' && <button className={styles.secondaryButton} data-module-button="secondary" disabled={loading || busy || !!error && !snapshot} onClick={() => setEditor({ kind:view === 'projects' ? 'project' : 'course' })}><IconPlus size={18} />{view === 'projects' ? '创建项目' : '创建课程'}</button>}</div><div className={styles.termTools} data-academic-term-tools><div className={styles.termChoice}><AcademicSelect label="课程学期" value={termId} onChange={chooseTerm} disabled={loading || busy} options={[{value:'',label:'课程学期'},...data.terms.map(term=>({value:term.id,label:academicDisplayText(term.name)}))]}/></div><button className={styles.textButton} data-module-tool onClick={() => setAux({kind:'term'})} disabled={busy || loading}>＋新建学期</button>{term ? <button className={styles.textButton} data-module-tool onClick={() => setAux({kind:'term',entity:term})} disabled={busy}>编辑学期</button> : null}</div></div></div>
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    {error ? <div className={styles.error} role="alert">{error}<button onClick={() => { setLoading(true); void refresh().catch(cause => setError(cause instanceof Error ? cause.message : '读取失败')).finally(() => setLoading(false)); }}>重新读取（不覆盖表单）</button></div> : null}
    {loading || error && !snapshot ? <p className={styles.loading} role="status">{loading ? '正在读取你的课程、项目与任务…' : '未能取得数据，请重新读取；不会把失败当作没有课程。'}</p> : <div id="academic-panel" role="tabpanel" aria-labelledby={`academic-tab-${view}`} className={styles.layout}>
        {view === 'courses' ? <section className={`${styles.panel} ${styles.contentColumn}`} aria-label="课程卡片" data-overview-column="courses">
          {calendarError ? <p className={styles.error} role="alert">{calendarError}</p> : null}<div className={styles.courseGrid}>{visibleCourses.length ? visibleCourses.map(courseCard) : <Empty title={search?'没有符合条件的课程':'还没有课程'} description={search?'试试其他名称、老师或地点，或清除搜索。':'建立学期后添加课程，已创建的课程也能随时编辑。'} action={() => search?setSearch(''):setEditor({kind:'course'})} label={search?'清除搜索':'创建第一门课程'}/>}</div>
        </section> : null}
        {view === 'projects' ? <section className={`${styles.panel} ${styles.contentColumn}`} aria-label="项目卡片" data-overview-column="projects"><div className={styles.projectGrid}>{visibleProjects.length ? visibleProjects.map(projectCard) : <Empty title={search?'没有符合条件的项目':'从一个想法开始'} description={search?'试试其他名称、介绍或标签，或清除搜索。':'添加自己的项目、介绍和标签，点击项目再查看详细内容。'} action={() => search?setSearch(''):setEditor({ kind:'project' })} label={search?'清除搜索':'创建第一个项目'} />}</div></section> : null}
        {view === 'work' ? <section className={`${styles.panel} ${styles.contentColumn}`} aria-label="作业与考试"><WorkSearchBar value={{...workDates,kind:workFilter}} courses={termCourses} search={search} busy={busy} onSearch={setSearch} onReset={resetWork} onChange={({kind,...patch})=>{if(kind!==undefined)setWorkFilter(kind);setWorkQuery(previous=>({...previous,...patch}));}} onCreate={kind=>setEditor({kind:'task',preset:{kind,courseId:workQuery.courseId||undefined}})}/>{!workWindow.valid ? <p className={styles.error} role="alert">{workQuery.period==='date'?'请选择有效的截止日期':'请选择完整时间段，开始日期不得晚于结束日期'}</p> : scopedWork.length ? taskList(scopedWork) : <Empty title="没有符合检索条件的任务" description="调整类型、课程、时间或关键词后再查看。" action={resetWork} label="清除检索"/>}</section> : null}
      {view === 'courses' && course ? <AcademicDialog title={academicDisplayText(course.name)} wide kind="detail" closeLabel="关闭课程详情" busy={busy} onClose={() => select('courses')}><section className={styles.courseDetail} data-course-detail>{error ? <p className={styles.error} role="alert">{error}</p> : null}<div className={styles.sectionHeading}><h3>课程信息</h3><button className={styles.primaryButton} data-module-button="primary" onClick={() => setEditor({kind:'course',entity:course})}>编辑课程</button></div><dl className={styles.detailInfo}><div><dt>任课老师</dt><dd>{academicDisplayText(course.teacherNote)}</dd></div><div><dt>上课地点</dt><dd>{academicDisplayText(course.location)}</dd></div><div><dt>所属学期</dt><dd>{academicDisplayText(data.terms.find(term => term.id === course.termId)?.name ?? '')}</dd></div></dl><h3>完整上课安排</h3><ul className={styles.ruleList}>{data.rules.filter(rule => rule.courseId === course.id).sort((a,b) => a.weekday-b.weekday || a.startLocalTime.localeCompare(b.startLocalTime)).map(rule => { const date = fixedRuleDate(rule,data.terms.find(term=>term.id===course.termId)); return <li key={rule.id}><strong>{date ? academicDateLabel(date,true) : weekdays[rule.weekday-1]} {rule.startLocalTime}–{rule.endLocalTime}</strong><span>{date ? '固定日期 · 仅这一天' : `第${rule.startWeek}–${rule.endWeek}周 · ${rule.weekParity==='all'?'每周':rule.weekParity==='odd'?'单周':'双周'}`} · {academicDisplayText(rule.location || course.location)}</span></li>; })}</ul><div className={styles.sectionHeading}><h3>课程作业与考试</h3><div className={styles.inlineActions}><button className={styles.secondaryButton} data-module-button="secondary" onClick={() => setEditor({kind:'task',preset:{courseId:course.id,kind:'assignment'}})}><IconPlus size={16}/>新建作业</button><button className={styles.secondaryButton} data-module-button="secondary" onClick={() => setEditor({kind:'task',preset:{courseId:course.id,kind:'exam'}})}><IconPlus size={16}/>新建考试</button></div></div>{taskList(data.tasks.filter(task => task.courseId === course.id && (!task.projectId || ['assignment','exam'].includes(task.kind))))}<footer className={styles.detailActions}><button className={styles.dangerButton} data-module-button="danger" disabled={busy} onClick={() => remove('courses',course)}>删除课程</button><button className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={() => select('courses')}>返回课程列表</button></footer></section></AcademicDialog> : null}
      {view === 'projects' && project ? <AcademicDialog title={academicDisplayText(project.name)} wide kind="detail" closeLabel="关闭项目详情" busy={busy} onClose={() => select('projects')}><section className={styles.projectDetail} data-project-detail>{error ? <p className={styles.error} role="alert">{error}</p> : null}<div className={styles.sectionHeading}><h3>项目信息</h3>{project.ownerUserId === userId ? <button className={styles.primaryButton} data-module-button="primary" onClick={() => setEditor({kind:'project',entity:project})}>编辑项目</button> : null}</div><p className={styles.description}>{academicDisplayText(project.description) || '尚未填写介绍'}</p><div className={styles.tags}>{academicDisplayTags(project.tags).map(tag => <span key={tag}>{tag}</span>)}</div><div className={styles.detailMeta}><span>截止：{dateText(project.dueAt)}</span><span>关联课程：{academicDisplayText(data.courses.find(course => course.id === project.courseId)?.name ?? (project.courseId ? '创建者的关联课程' : '未关联'))}</span></div><h3>项目成员</h3><div className={styles.memberChips}>{roster.map(person => <span key={person.id}>{person.name}{person.id === project.ownerUserId ? ' · 负责人' : ''}</span>)}</div><div className={styles.sectionHeading}><h3>项目要完成的事</h3><button className={styles.primaryButton} data-module-button="primary" disabled={busy || project.status !== 'active'} onClick={() => setEditor({kind:'task',preset:{projectId:project.id}})}><IconPlus size={17} />新建子任务</button></div>{taskList(data.tasks.filter(task => task.projectId === project.id))}{project.ownerUserId === userId ? <button className={styles.dangerButton} data-module-button="danger" disabled={busy} onClick={() => void remove('projects',project)}>删除项目</button> : null}<button className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={() => select('projects')}>返回项目列表</button></section></AcademicDialog> : null}
    </div>}</section>
    {editor ? <AcademicDialog key={`${editor.kind}-${editor.entity?.id ?? 'new'}`} title={`${editor.entity?'编辑':'新建'}${editor.kind==='course'?'课程':editor.kind==='project'?'项目':editor.entity?.kind === 'assignment' || editor.preset?.kind === 'assignment' ? '作业' : editor.entity?.kind === 'exam' || editor.preset?.kind === 'exam' ? '考试' : '任务'}`} wide={editor.kind!=='task'} busy={busy} onClose={closeEditor}>
      {editor.kind === 'course' ? <CourseEditor data={data} entity={editor.entity} termId={termId} busy={busy} onSave={saveEditor} onTerm={() => setAux({kind:'term'})} /> : editor.kind === 'project' ? <ProjectEditor data={data} userId={userId} entity={editor.entity} busy={busy} onSave={saveEditor} onPeople={() => setAux({kind:'people'})} /> : <TaskEditor academicPresentation data={data} userId={userId} entity={editor.entity} preset={editor.preset} busy={busy} onSave={saveEditor} />}
      {editor.entity ? <div className={styles.recovery}><p className={styles.hint}>保存失败保留输入；版本冲突时请先核对最新记录。</p><button className={styles.secondaryButton} data-module-button="secondary" type="button" disabled={busy} onClick={() => confirm({title:'读取最新版本并保留草稿？',description:'当前输入不会被替换。读取服务器最新版本后，请核对草稿，再保存你的修改。',label:'读取最新版本',perform:reloadDraftVersion})}>读取最新版本并保留草稿</button></div> : null}
    </AcademicDialog> : null}
    {aux ? <AcademicDialog key={aux.kind==='term'?aux.entity?.id??'new-term':'people'} title={aux.kind==='term'?aux.entity?'编辑学期':'设置学期':'协作成员与申请'} wide={aux.kind==='people'} kind="settings" busy={busy} closeLabel="关闭设置窗口" onClose={() => setAux(null)}>{aux.kind === 'term' ? <TermEditor entity={aux.entity} busy={busy} onSave={async (body,key) => { const current = generation.current; const entity = aux.entity; const saved = await mutate(() => write<Term>(`/api/v1/terms${entity?`/${entity.id}`:''}`,body,entity?'PATCH':'POST',key)); if (alive.current && current === generation.current) { setTermId(saved.id); setAux(null); } }} /> : <CollaborationPanel data={data} userId={userId} busy={busy} onConfirm={confirm} onRefresh={async()=>{if(!actionLock.current)await refresh();}} onAction={async (path,body,method = 'POST') => { await mutate(() => write(path,body,method)); }} />}</AcademicDialog> : null}
    {confirmation ? <AcademicDialog title={confirmation.title} kind="confirm" busy={busy || confirmationBusy} closeLabel="关闭确认窗口" onClose={() => { setConfirmation(null); setConfirmationError(''); }}><p className={styles.description}>{confirmation.description}</p>{confirmationError ? <p className={styles.error} role="alert">{confirmationError}</p> : null}<div className={styles.detailActions}><button className={styles.secondaryButton} data-module-button="secondary" disabled={busy || confirmationBusy} onClick={() => setConfirmation(null)}>取消</button><button className={confirmation.danger?styles.dangerButton:styles.primaryButton} disabled={busy || confirmationBusy} onClick={() => void applyConfirmation()}>{busy || confirmationBusy?'正在处理…':confirmation.label}</button></div></AcademicDialog> : null}
  </div>;
}
function Empty({ title,description,action,label }: { title: string; description: string; action?: () => void; label?: string }) { return <div className={styles.empty}><IconFolder size={32} /><h3>{title}</h3><p>{description}</p>{action ? <button className={styles.secondaryButton} data-module-button="secondary" onClick={action}>{label}</button> : null}</div>; }

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { academicLocalParts, academicUtc, addAcademicDays, taskCreate, taskPatch, taskUrgency, type AcademicSnapshot, type AcademicPerson, type Task, type OrganizationActivity, type TaskReference } from '@orulink/shared';
import { Choice, type ChoiceOption } from '@/components/Choice';
import { AcademicDate, AcademicDateTime } from './controls';
import { projectPeople } from './api';
import { academicDisplayText, academicSubmittedText } from './presentation';
import styles from './AcademicsPage.module.css';
export interface TaskPreset { projectId?: string; courseId?: string; parentId?: string; kind?: Task['kind']; organizationId?: string; activityId?: string }
const local = (utc: string | null | undefined) => { if (!utc) return ''; const parts = academicLocalParts(utc); return `${parts.date}T${parts.time}`; };
const toUtc = (value: string) => value ? academicUtc(value.slice(0,10), value.slice(11,16), 'Asia/Shanghai') : null;
// A text/priority edit must not round stored seconds or milliseconds off the hard deadline.
const inputInstant = (value: string, original?: string | null) => original && local(original) === value ? original : toUtc(value);
/** The same form and Task identity for all four module entries. References are text, never files. */
export function TaskEditor({ data, userId, entity, preset = {}, activities = [], busy, onSave, onCancel, academicPresentation = false }: { data: AcademicSnapshot; userId: string; entity?: Task; preset?: TaskPreset; activities?: OrganizationActivity[]; busy: boolean; onSave: (body: Record<string, unknown>, key: string) => Promise<void>; onCancel?: () => void; academicPresentation?: boolean }) {
  const organizationId = preset.organizationId ?? (entity?.scope.kind === 'organization' ? entity.scope.organizationId : '');
  const custom = !!organizationId;
  const displayText = (value: string) => academicPresentation ? academicDisplayText(value) : value;
  const initialParent = data.tasks.find(task => task.id === preset.parentId);
  const today = academicLocalParts(new Date()).date;
  const [mode,setMode] = useState<string>(entity?.source.kind === 'task' || preset.parentId ? 'parent' : entity?.kind ?? preset.kind ?? (preset.projectId ? 'project_task' : preset.courseId ? 'assignment' : 'task'));
  const [projectId,setProjectId] = useState(entity?.projectId ?? preset.projectId ?? ''), [courseId,setCourseId] = useState(entity?.courseId ?? preset.courseId ?? ''), [parentId,setParentId] = useState(entity?.source.kind === 'task' ? entity.source.id ?? '' : preset.parentId ?? '');
  const [activityId,setActivityId] = useState(entity?.activityId ?? preset.activityId ?? ''), [assignee,setAssignee] = useState(entity?.assigneeName && !entity.assigneeId ? '__custom__' : entity ? entity.assigneeId ?? '' : custom ? '' : userId);
  const [assigneeName,setAssigneeName] = useState(entity?.assigneeName ?? '');
  const [priority,setPriority] = useState<Task['priority']>(entity?.priority ?? 'normal'), [priorityMode,setPriorityMode] = useState<Task['priorityMode']>(entity?.priorityMode ?? 'auto');
  const [starts,setStarts] = useState(entity ? local(entity.startsAt) : initialParent?.startsAt && Date.parse(initialParent.startsAt) > Date.now() ? local(initialParent.startsAt) : local(new Date().toISOString()));
  const [deadline,setDeadline] = useState(entity ? local(entity.dueAt) : local(initialParent?.dueAt) || `${addAcademicDays(today,1)}T18:00`), [plannedDate,setPlannedDate] = useState(entity?.plannedDate ?? '');
  const [references,setReferences] = useState<TaskReference[]>(entity?.references ?? []);
  const [roster,setRoster] = useState<AcademicPerson[]>([]), [rosterLoading,setRosterLoading] = useState(false), [error,setError] = useState('');
  const retry = useRef({ fingerprint:'',key:'' });
  const parent = data.tasks.find(task => task.id === parentId), project = data.projects.find(project => project.id === (mode === 'parent' ? parent?.projectId : projectId));
  const hasChildren = !!entity && data.tasks.some(task => task.source.kind === 'task' && task.source.id === entity.id);
  useEffect(() => { const controller = new AbortController(); setRoster([]); if (!project) { setRosterLoading(false); return () => controller.abort(); } setRosterLoading(true); void projectPeople(project.id,controller.signal).then(people => { if (!controller.signal.aborted) setRoster(people); }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '成员读取失败'); }).finally(() => { if (!controller.signal.aborted) setRosterLoading(false); }); return () => controller.abort(); },[project?.id]);
  const people = project ? roster : custom ? data.people.filter(person => person.organizationIds.includes(organizationId)) : [data.people.find(person => person.id === userId)].filter((person): person is AcademicPerson => !!person);
  const changeMode = (value:string) => { setMode(value); setProjectId(''); setCourseId(''); setParentId(''); setAssignee(custom ? '' : userId); };
  const submit = async (event:FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (busy || rosterLoading) return;
    const form = new FormData(event.currentTarget), value = (name:string) => String(form.get(name) ?? '').trim();
    try {
      setError('');
      if (assignee === '__custom__' && !assigneeName.trim()) throw new Error('请填写自定义负责人姓名');
      if (mode === 'parent' && !parent) throw new Error('请选择父任务');
      if (mode === 'project_task' && !project) throw new Error('请选择项目');
      if (!entity && (!starts || !deadline)) throw new Error('新任务请填写开始时间和截止时间');
      const boundCourse = mode === 'parent' ? parent?.courseId ?? null : project?.courseId ?? (courseId || null), boundProject = mode === 'parent' ? parent?.projectId ?? null : mode === 'project_task' ? projectId : null, boundActivity = mode === 'parent' ? parent?.activityId ?? null : activityId || null;
      const kind:Task['kind'] = mode === 'parent' ? boundProject ? 'project_task' : 'task' : mode as Task['kind'];
      if (kind !== 'task' && !deadline) throw new Error('项目子任务、作业和考试必须填写截止时间');
      const scope = parent?.scope ?? project?.scope ?? (organizationId ? { kind:'organization',organizationId } : { kind:'personal',organizationId:null });
      const source = mode === 'parent' ? { kind:'task',id:parentId } : boundActivity ? { kind:'activity',id:boundActivity } : mode === 'project_task' ? { kind:'project',id:boundProject } : mode === 'assignment' || mode === 'exam' ? { kind:'course',id:boundCourse } : organizationId ? { kind:'organization',id:organizationId } : { kind:'manual',id:null };
      // Editing keeps an existing source even when its optional associations use a manual origin.
      const body = { title:academicPresentation?academicSubmittedText(value('title'),entity?.title):value('title'), description:academicPresentation?academicSubmittedText(value('description'),entity?.description):value('description'), category:value('category'), references, kind, projectId:boundProject, courseId:boundCourse, activityId:boundActivity, scope, assigneeId:assignee === '__custom__' ? null : assignee || null, assigneeName:assignee === '__custom__' ? assigneeName.trim() : '', plannedDate:plannedDate || null, startsAt:inputInstant(starts,entity?.startsAt), dueAt:inputInstant(deadline,entity?.dueAt), priority, priorityMode, requiresReview:false, source:entity && mode !== 'parent' && boundProject === entity.projectId && boundCourse === entity.courseId && boundActivity === entity.activityId ? entity.source : source, ...(entity ? { expectedVersion:entity.version } : {}) };
      if (body.startsAt && body.dueAt && Date.parse(body.startsAt) >= Date.parse(body.dueAt)) throw new Error('开始时间必须早于截止时间');
      const parsed = (entity ? taskPatch : taskCreate).safeParse(body); if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join('；'));
      const fingerprint = JSON.stringify(body); if (retry.current.fingerprint !== fingerprint) retry.current = { fingerprint,key:`task_${crypto.randomUUID()}` };
      await onSave(body,retry.current.key);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '任务保存失败'); }
  };
  const modes:ChoiceOption[] = [{value:'task',label:custom ? '组织任务' : '独立任务'},{value:'project_task',label:'项目子任务'},...(!custom ? [{value:'assignment',label:'课程作业'},{value:'exam',label:'课程考试'}] : []),{value:'parent',label:'现有任务 / 作业的子任务'}];
  const urgency = taskUrgency({ status:entity?.status ?? 'open', dueAt:inputInstant(deadline,entity?.dueAt), priority, priorityMode });
  const updateReference = (index:number, field:keyof TaskReference, value:string) => setReferences(rows => rows.map((row,i) => i === index ? {...row,[field]:value} : row));
  return <form noValidate onSubmit={event => void submit(event)} className={styles.form}>
    {error && <p className={styles.error} role="alert">{error}（输入内容已保留）</p>}
    <div className={styles.taskIdentityRow} data-task-identity-row><label>任务类型<Choice appearance="rounded" label="任务类型" value={mode} options={modes} onChange={changeMode} disabled={!!entity || busy}/></label>
    {mode === 'project_task' && <label>绑定项目<Choice appearance="rounded" label="绑定项目" value={projectId} options={[{value:'',label:'请选择项目'},...data.projects.filter(project => (!custom || project.scope.organizationId === organizationId) && (project.status === 'active' || project.id === projectId)).map(project => ({value:project.id,label:displayText(project.name)}))]} onChange={id => {setProjectId(id);setAssignee(custom ? '' : userId);}} disabled={busy || hasChildren}/></label>}
    {(mode === 'assignment' || mode === 'exam') && <label>绑定课程<Choice appearance="rounded" label="绑定课程" value={courseId} options={[{value:'',label:'请选择课程'},...data.courses.map(course => ({value:course.id,label:displayText(course.name)}))]} onChange={setCourseId} disabled={busy || hasChildren}/></label>}
    {mode === 'parent' && <label>绑定父任务<Choice appearance="rounded" label="绑定父任务" value={parentId} options={[{value:'',label:'请选择父任务'},...data.tasks.filter(task => task.id !== entity?.id && (!['done','cancelled'].includes(task.status) || task.id === parentId) && (custom ? task.scope.organizationId === organizationId : task.scope.kind === 'personal')).map(task => ({value:task.id,label:displayText(task.title)}))]} onChange={id => {setParentId(id);setAssignee(custom ? '' : userId);}} disabled={busy || hasChildren}/></label>}
    {custom && mode !== 'parent' && <label>关联活动（可选）<Choice appearance="rounded" label="任务关联活动" value={activityId} options={[{value:'',label:'不关联活动'},...activities.filter(activity => !['cancelled','completed'].includes(activity.status) || activity.id === activityId).map(activity => ({value:activity.id,label:displayText(activity.title)}))]} onChange={setActivityId} disabled={busy || hasChildren}/></label>}
    </div>
    {(project || parent) && <p className={styles.hint}>继承关联：{displayText(project?.name ?? parent?.title ?? '')}。子任务时间须在父任务范围内，同一记录同步所有入口。</p>}
    <label>任务名称<input name="title" aria-label="任务名称" maxLength={200} defaultValue={entity ? displayText(entity.title) : ''} placeholder="例如：完成第三章练习与学习笔记" disabled={busy}/></label>
    <label>任务内容<textarea name="description" aria-label="任务内容" rows={5} maxLength={5000} defaultValue={entity ? displayText(entity.description) : ''} placeholder="交付内容、分工说明与注意事项" disabled={busy}/></label>
    <div className={styles.formRow}><label>负责人<Choice appearance="rounded" label="任务负责人" value={assignee} options={[{value:'',label:'暂未分配'},{value:'__custom__',label:'自定义负责人'},...people.map(person => ({value:person.id,label:`${person.name}${person.id === userId ? '（我）' : ''}`}))]} onChange={setAssignee} disabled={busy || rosterLoading}/>{assignee === '__custom__' && <input aria-label="自定义负责人姓名" value={assigneeName} maxLength={150} placeholder="填写负责人姓名" disabled={busy} onChange={event=>setAssigneeName(event.target.value)}/>}</label><label>清单 / 分类<input name="category" aria-label="任务清单分类" maxLength={50} defaultValue={entity?.category} placeholder="例如：课程学习、考研计划" disabled={busy}/></label></div>
    <div className={styles.formRow}><div className={styles.field}><span>开始时间（北京时间）</span><AcademicDateTime label="任务开始" name="startsAt" value={starts} onChange={setStarts} disabled={busy}/></div><div className={styles.field}><span>截止时间（北京时间）</span><AcademicDateTime label="任务截止" name="dueAt" value={deadline} onChange={setDeadline} disabled={busy}/></div></div>
    <div className={styles.formRow}><div className={styles.field}><span>计划日期（可选，不改变截止）</span><AcademicDate label="任务计划日期" value={plannedDate} onChange={setPlannedDate} disabled={busy}/></div><label>优先级<Choice appearance="rounded" label="优先级模式" value={priorityMode} options={[{value:'auto',label:'按截止时间自动计算'},{value:'manual',label:'手动设置'}]} onChange={value => setPriorityMode(value as Task['priorityMode'])} disabled={busy}/>{priorityMode === 'manual' && <Choice appearance="rounded" label="任务优先级" value={priority} options={[{value:'normal',label:'普通'},{value:'high',label:'高优先级'},{value:'low',label:'低优先级'}]} onChange={value => setPriority(value as Task['priority'])} disabled={busy}/>}</label></div>
    <p className={styles.hint}>当前优先级：{urgency.label} · {urgency.reason}。自动规则：逾期紧急、24 小时内高、7 天内普通，其余低；完成后不参与紧急排序。</p>
    <div className={styles.referenceHeading}><strong>参考内容</strong><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy || references.length >= 12} onClick={() => setReferences(rows => [...rows,{title:'',note:'',url:''}])}>＋添加参考</button></div>
    {references.map((reference,index) => <fieldset className={styles.referenceCard} key={index} disabled={busy} aria-label={`参考内容${index+1}`}><label>名称<input aria-label={`参考${index+1}名称`} value={reference.title} maxLength={100} onChange={event => updateReference(index,'title',event.target.value)}/></label><label>说明 / 本地路径<textarea aria-label={`参考${index+1}说明`} value={reference.note} maxLength={2000} rows={2} placeholder="记录章节、材料说明或本机完整路径；不会读取原文件" onChange={event => updateReference(index,'note',event.target.value)}/></label><label>网页链接（可选）<input aria-label={`参考${index+1}链接`} value={reference.url} maxLength={2000} placeholder="https://…" onChange={event => updateReference(index,'url',event.target.value)}/></label><button type="button" className={styles.textButton} onClick={() => setReferences(rows => rows.filter((_,i) => i !== index))}>移除此参考</button></fieldset>)}
    <p className={styles.hint}>仅保存你填写的参考信息，不上传、读取或预览文件。提醒在任务详情单独设置，仅对本人生效。</p>
    <footer className={styles.formFooter}>{onCancel && <button className={styles.secondaryButton} data-module-button="secondary" type="button" disabled={busy} onClick={onCancel}>取消</button>}<button className={styles.primaryButton} data-module-button="primary" type="submit" disabled={busy || rosterLoading}>{busy ? '正在保存…' : entity ? '保存修改' : mode === 'assignment' ? '创建作业' : mode === 'exam' ? '创建考试' : '创建任务'}</button></footer>
  </form>;
}

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import { academicLocalParts, taskUrgency, type AcademicSnapshot, type Task, type OrganizationActivity, type TaskReminder } from '@orulink/shared';
import { Choice } from '@/components/Choice';
import { IconSearch, IconTasks, IconCheck, IconClose } from '@/components/Icons';
import { useAuth } from '@/features/auth/auth-context';
import { academicWrite } from '@/features/academics/api';
import { AcademicDialog } from '@/features/academics/controls';
import { TaskEditor, type TaskPreset } from '@/features/academics/TaskEditor';
import { apiRequest, ApiRequestError } from '@/lib/http';
import { reminderWrite, taskActivities, taskSnapshot } from './api';
import { ReminderForm, TaskDetails } from './TaskDetails';
import { taskKindLabels, taskOrigin, taskPermissions, taskStatusLabels, taskTime, taskTree, activeTask } from './model';
import { taskDate, taskDateWindow, taskDayHeading, taskInDateWindow, taskPeriodLabel, type TaskDateBasis, type TaskPeriod } from './dates';
import { TaskPeriodFilter, TaskRangeInputs, TaskDateNavigator, WeekSelector, MonthSelector } from './DateControls';
import { TaskStatusBadge } from './TaskStatus';
import { TaskDeadline } from './TaskDeadline';
import styles from './TasksPage.module.css';
const empty:AcademicSnapshot={terms:[],courses:[],rules:[],projects:[],tasks:[],people:[],organizations:[],contacts:[],invitations:[]};
interface Editor { entity?:Task; preset?:TaskPreset }
interface Confirmation { title:string; message:string; label:string; run:()=>Promise<void> }
export function TasksPage() { const {user}=useAuth(); return user?<TaskWorkspace key={user.id} userId={user.id}/>:null; }
function TaskWorkspace({userId}:{userId:string}) {
  const [data,setData]=useState(empty),[reminders,setReminders]=useState<TaskReminder[]>([]),[managers,setManagers]=useState(new Set<string>());
  const [ready,setReady]=useState(false),[loading,setLoading]=useState(false),[readError,setReadError]=useState(''),[actionError,setActionError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now());
  const [q,setQ]=useState(''),[category,setCategory]=useState(''),[source,setSource]=useState('all'),[status,setStatus]=useState('all'),[priority,setPriority]=useState('all'),[sort,setSort]=useState<'deadline'|'priority'>('deadline'),[collapsed,setCollapsed]=useState(new Set<string>());
  const view=status==='done'?'completed':status==='cancelled'?'cancelled':'all';
  const today=academicLocalParts(new Date(now)).date;
  const [period,setPeriod]=useState<TaskPeriod>('all'),[date,setDate]=useState(today),[basis,setBasis]=useState<TaskDateBasis>('due'),[rangeFrom,setRangeFrom]=useState(today),[rangeTo,setRangeTo]=useState(today);
  const [editor,setEditor]=useState<Editor|null>(null),[activities,setActivities]=useState<OrganizationActivity[]>([]),[activityReady,setActivityReady]=useState(true),[activityError,setActivityError]=useState(''),[reminderTask,setReminderTask]=useState<Task|null>(null),[confirmation,setConfirmation]=useState<Confirmation|null>(null),[conflict,setConflict]=useState(false);
  const [params,setParams]=useSearchParams(); const selectedId=params.get('task'),selected=data.tasks.find(task=>task.id===selectedId);
  const alive=useRef(true), lock=useRef(false), generation=useRef(0), readController=useRef<AbortController|null>(null), lifetime=useRef(new AbortController()), channel=useRef<BroadcastChannel|null>(null);
  const refresh=useCallback(async()=>{
    const current=++generation.current; readController.current?.abort(); const controller=new AbortController();readController.current=controller;setLoading(true);
    try { const value=await taskSnapshot(AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),userId);if(!alive.current||current!==generation.current)return;setData(value.data);setReminders(value.reminders);setManagers(value.managers);setReadError('');setReady(true);setNow(Date.now()); }
    catch(cause){if(alive.current&&current===generation.current&&!controller.signal.aborted)setReadError(cause instanceof Error?cause.message:'待办读取失败');}
    finally{if(alive.current&&current===generation.current)setLoading(false);}
  },[userId]);
  useEffect(()=>{alive.current=true;lifetime.current=new AbortController();void refresh();const onFocus=()=>{if(!lock.current)void refresh();};const timer=window.setInterval(()=>{setNow(Date.now());if(!lock.current&&document.visibilityState==='visible')void refresh();},30000);window.addEventListener('focus',onFocus);const currentChannel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('orulink:tasks-changed');channel.current=currentChannel;if(currentChannel)currentChannel.onmessage=event=>{if(event.data?.userId===userId&&!lock.current)void refresh();};return()=>{alive.current=false;generation.current++;readController.current?.abort();lifetime.current.abort();clearInterval(timer);window.removeEventListener('focus',onFocus);currentChannel?.close();channel.current=null;};},[refresh,userId]);
  useEffect(()=>{if(ready&&!busy&&!readError&&params.get('create')==='task'){setEditor({});setConflict(false);const next=new URLSearchParams(params);next.delete('create');next.delete('task');setParams(next,{replace:true});}},[ready,busy,readError,params,setParams]);
  const editorOrg=editor?.preset?.organizationId??(editor?.entity?.scope.kind==='organization'?editor.entity.scope.organizationId:'');
  useEffect(()=>{const controller=new AbortController();setActivities([]);setActivityError('');if(!editorOrg){setActivityReady(true);return()=>controller.abort();}setActivityReady(false);void taskActivities(editorOrg,AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])).then(rows=>{if(!controller.signal.aborted){setActivities(rows);setActivityReady(true);}}).catch(cause=>{if(!controller.signal.aborted)setActivityError(cause instanceof Error?cause.message:'活动读取失败');});return()=>controller.abort();},[editorOrg]);
  const run=async<T,>(operation:()=>Promise<T>)=>{if(lock.current)throw new Error('正在保存，请稍候');lock.current=true;setBusy(true);setActionError('');try {const result=await operation();if(alive.current){channel.current?.postMessage({userId});await refresh();}return result;}finally{lock.current=false;if(alive.current)setBusy(false);}};
  const open=(id:string)=>{const next=new URLSearchParams(params);next.set('task',id);setParams(next);};
  const close=()=>{const next=new URLSearchParams(params);next.delete('task');setParams(next);};
  const edit=(value:Editor)=>{setConflict(false);setActionError('');setEditor(value);};
  const save=async(body:Record<string,unknown>,key:string)=>{try {await run(()=>academicWrite(`/api/v1/tasks${editor?.entity?`/${encodeURIComponent(editor.entity.id)}`:''}`,body,editor?.entity?'PATCH':'POST',key,lifetime.current.signal));if(alive.current){setEditor(null);setConflict(false);setNotice('任务已保存，课程、项目与组织共用同一记录');}}catch(cause){if(cause instanceof ApiRequestError&&String(cause.code)==='VERSION_CONFLICT')setConflict(true);throw cause;}};
  const perform=async(task:Task,action:string)=>{try {await run(()=>academicWrite(`/api/v1/tasks/${encodeURIComponent(task.id)}/${action}`,{expectedVersion:task.version},'POST',`task_${crypto.randomUUID()}`,lifetime.current.signal));if(alive.current)setNotice(action==='complete'?'任务已完成':action==='restore'?'任务已重开；如需要请重新设置提醒':'任务状态已保存');}catch(cause){if(alive.current){setActionError(cause instanceof Error?cause.message:'状态保存失败');if(cause instanceof ApiRequestError&&String(cause.code)==='VERSION_CONFLICT')await refresh();}throw cause;}};
  const action=(task:Task,value:string)=>{if(value==='cancel')setConfirmation({title:'取消这项任务？',message:'保留任务及参考内容，可在“已取消”中重开。存在未结束子任务时，需先处理子任务。',label:'确认取消',run:async()=>{await perform(task,value);setConfirmation(null);}});else void perform(task,value).catch(()=>{});};
  const remove=(task:Task)=>setConfirmation({title:'删除这项任务？',message:`将删除“${task.title}”及其参考登记。存在子任务时后端会拒绝删除；不会删除任何本机文件。`,label:'确认删除',run:async()=>{await run(()=>academicWrite(`/api/v1/tasks/${encodeURIComponent(task.id)}`,{expectedVersion:task.version},'DELETE',`task_${crypto.randomUUID()}`,lifetime.current.signal));if(alive.current){setConfirmation(null);if(selectedId===task.id)close();setNotice('任务已删除');}}});
  const recover=async()=>{if(!editor?.entity)return;try{const latest=await apiRequest<Task>(`/api/v1/tasks/${encodeURIComponent(editor.entity.id)}`,{signal:AbortSignal.any([lifetime.current.signal,AbortSignal.timeout(10000)])});if(!alive.current)return;const original=editor.entity;setConfirmation({title:'核对最新版本后继续编辑',message:`服务器最新内容：${latest.title}；开始 ${taskTime(latest.startsAt)}；截止 ${taskTime(latest.dueAt)}；内容：${latest.description.slice(0,300)||'无'}；参考 ${latest.references.length} 项。继续会保留当前表单草稿，并使用版本 ${latest.version} 提交，不会自动保存。`,label:'使用最新版本继续',run:async()=>{if(JSON.stringify(latest.source)!==JSON.stringify(original.source)||latest.projectId!==original.projectId||latest.courseId!==original.courseId||latest.activityId!==original.activityId||JSON.stringify(latest.scope)!==JSON.stringify(original.scope))throw new Error('关联关系已改变，请先复制草稿，再关闭并重新打开编辑，避免写入错误关联');setEditor(previous=>previous?{...previous,entity:latest}:null);setConflict(false);setConfirmation(null);await refresh();}});}catch(cause){setActionError(cause instanceof Error?cause.message:'最新版本读取失败');}};
  const selectStatus=(next:string)=>{setStatus(next);if(next==='done'||next==='cancelled')setPriority('all');};
  const categories=[...new Set(data.tasks.map(task=>task.category).filter(Boolean))].sort();
  const dateWindow=taskDateWindow(period,date,rangeFrom,rangeTo);
  const tasksById=useMemo(()=>new Map(data.tasks.map(task=>[task.id,task])),[data.tasks]);
  const childrenByParent=useMemo(()=>{const map=new Map<string,Task[]>();for(const task of data.tasks)if(task.source.kind==='task'&&task.source.id){const children=map.get(task.source.id)??[];children.push(task);map.set(task.source.id,children);}return map;},[data.tasks]);
  const reminderByTask=useMemo(()=>new Map(reminders.filter(reminder=>reminder.state==='active').map(reminder=>[reminder.taskId,reminder])),[reminders]);
  useEffect(()=>setCollapsed(new Set()),[q,category,source,status,priority,view,period,date,basis,rangeFrom,rangeTo]);
  const baseMatches=useMemo(()=>data.tasks.filter(task=>{
    if(view==='completed'?task.status!=='done':view==='cancelled'?task.status!=='cancelled':!activeTask(task))return false;
    if(status!=='all'&&task.status!==status)return false;
    const urgency=taskUrgency(task,now);
    if(priority==='important'?!urgency.overdue&&!['urgent','high'].includes(urgency.level):priority==='urgent'?!urgency.overdue&&urgency.level!=='urgent':priority!=='all'&&urgency.level!==priority)return false;
    if(source==='mine'&&task.assigneeId!==userId||source==='personal'&&task.scope.kind!=='personal'||source==='course'&&!task.courseId||source==='project'&&!task.projectId||source==='organization'&&task.scope.kind!=='organization')return false;
    return !q||[task.title,task.description,task.category,taskOrigin(task,data),...task.references.flatMap(reference=>[reference.title,reference.note])].join(' ').toLocaleLowerCase().includes(q.trim().toLocaleLowerCase());
  }),[data,view,status,priority,source,q,userId,now]);
  const periodMatches=baseMatches.filter(task=>taskInDateWindow(task,basis,dateWindow));
  const categoryMatches=periodMatches.filter(task=>category==='__none'?!task.category:!category||task.category===category);
  const matches=period==='week'||period==='month'?categoryMatches.filter(task=>taskDate(task,basis)===date):categoryMatches;
  const dateCounts=new Map<string,number>();for(const task of categoryMatches){const day=taskDate(task,basis);if(day)dateCounts.set(day,(dateCounts.get(day)??0)+1);}
  const rows=taskTree(data.tasks,matches,collapsed,sort,now), dueReminders=reminders.filter(reminder=>reminder.state==='active'&&reminder.triggerAt&&Date.parse(reminder.triggerAt)<=now);
  const permissions=selected?taskPermissions(selected,userId,data,managers):null;
  const toggle=(id:string)=>setCollapsed(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;});
  const clear=()=>{setCategory('');setSource('all');setStatus(view==='completed'?'done':view==='cancelled'?'cancelled':'all');setPriority('all');setQ('');setPeriod('all');setBasis('due');};
  const taskRow=(task:Task,depth=0,context=false,treeChildren=0)=>{
    const urgency=taskUrgency(task,now), rights=taskPermissions(task,userId,data,managers), children=childrenByParent.get(task.id)??[], reminder=reminderByTask.get(task.id);
    const isChild=task.source.kind==='task',parent=isChild?tasksById.get(task.source.id??''):undefined;
    return <article className={`${styles.taskRow} ${context?styles.contextRow:''}`} data-task-id={task.id} data-depth={depth} data-parent-id={isChild?task.source.id??undefined:undefined} data-status={task.status} key={task.id} style={{'--task-depth':Math.min(depth,4),'--task-mobile-depth':Math.min(depth,2)} as CSSProperties}>
      <div className={styles.rowLead}>{treeChildren>0?<button type="button" className={styles.expand} aria-label={`${collapsed.has(task.id)?'展开':'收起'}子任务：${task.title}`} aria-expanded={!collapsed.has(task.id)} onClick={()=>toggle(task.id)}>{collapsed.has(task.id)?'›':'⌄'}</button>:<span className={styles.expandSpace}/>}<button type="button" className={styles.check} aria-label={`${task.status==='done'?'重开':'完成'}任务：${task.title}`} aria-pressed={task.status==='done'} disabled={busy||!rights.execute||task.status==='cancelled'||task.status==='submitted'} onClick={()=>action(task,task.status==='done'?'restore':'complete')}>{task.status==='done'?<IconCheck size={16}/>:null}</button></div>
      <button type="button" className={styles.rowMain} onClick={()=>open(task.id)}><span className={styles.taskTitleLine}>{(isChild||children.length>0)&&<span className={styles.hierarchyLabel}>{isChild?depth>0?`子任务 · ${depth}级`:'关联子任务':'主任务'}</span>}<strong className={task.status==='done'?styles.doneTitle:''}>{task.title}</strong></span><span className={styles.rowMeta}>{isChild&&<span className={styles.parentRelation} title={`父任务：${parent?.title??'关联任务'}`}>↳ {parent?.title??'关联父任务'}</span>}<span>{task.category||taskKindLabels[task.kind]}</span><span>{taskOrigin(task,data)}</span>{children.length>0&&<span title={`${children.filter(child=>child.status==='done').length}已完成，${children.filter(child=>child.status==='cancelled').length}已取消`}>子任务 {children.filter(child=>child.status==='done').length}/{children.length}</span>}{task.references.length>0&&<span>参考 {task.references.length}</span>}{reminder&&<span>♧ 提醒</span>}{context&&<span>父任务上下文</span>}</span></button>
      <div className={`${styles.rowTiming} ${urgency.overdue?styles.overdueChip:''}`} data-task-timing data-overdue={urgency.overdue}><div className={styles.deadlineHeading}><span>截止时间</span>{urgency.level!=='none'&&<span className={styles.priority} data-level={urgency.level} title={urgency.reason}>{urgency.overdue?'逾期':urgency.label}</span>}</div><TaskDeadline value={task.dueAt}/></div>
      <div className={styles.rowStatus}><TaskStatusBadge status={task.status}/></div><button type="button" className={styles.rowEdit} aria-label={`编辑任务：${task.title}`} disabled={busy||!rights.manage} onClick={()=>edit({entity:task})}>编辑</button>
    </article>;
  };
  return <section className={styles.page} aria-label="待办与计划工作区">
    
    <div className={styles.workspace} data-module-surface data-task-workspace data-period={period} data-date-basis={basis} data-syncing={loading}>
      <div className={styles.toolbar} data-module-toolbar data-module-control-bar data-task-filter-row data-range-active={period==='range'}>
        <div className={styles.filterCluster} role="group" aria-label="待办状态与来源筛选"><div data-filter-active={status!=='all'}><Choice label="任务状态筛选" value={status} options={[{value:'all',label:'全部状态'},...(['open','in_progress','submitted','done','cancelled'] as const).map(value=>({value,label:taskStatusLabels[value]}))]} onChange={selectStatus}/></div><div data-filter-active={priority!=='all'}><Choice label="优先级筛选" value={priority} options={[{value:'all',label:'全部优先级'},{value:'important',label:'重要紧急'},{value:'urgent',label:'紧急 / 逾期'},{value:'high',label:'高'},{value:'normal',label:'普通'},{value:'low',label:'低'}]} onChange={setPriority}/></div><div data-filter-active={source!=='all'}><Choice label="任务来源筛选" value={source} options={[{value:'all',label:'全部来源'},{value:'mine',label:'我负责的'},{value:'personal',label:'个人任务'},{value:'course',label:'课程学习'},{value:'project',label:'项目任务'},{value:'organization',label:'组织任务'}]} onChange={setSource}/></div><div data-filter-active={sort!=='deadline'}><Choice label="任务排序" value={sort} options={[{value:'deadline',label:'截止优先'},{value:'priority',label:'优先级优先'}]} onChange={value=>setSort(value as 'deadline'|'priority')}/></div></div>
        <div className={styles.categoryChoice}><Choice label="任务清单分类筛选" value={category} options={[{value:'',label:'全部分类'},...categories.map(value=>({value,label:value})),{value:'__none',label:'未分类'}]} onChange={setCategory}/></div>
        <TaskPeriodFilter period={period} basis={basis} onPeriod={setPeriod} onBasis={setBasis}/>{period==='range'&&<TaskRangeInputs from={rangeFrom} to={rangeTo} onFrom={setRangeFrom} onTo={setRangeTo}/>}<button type="button" className={styles.resetFilters} data-module-tool aria-label="重置待办筛选" title="重置筛选" onClick={clear}><IconClose size={17}/></button>
        <div className={styles.tools}>
          <label className={styles.search} data-module-search><IconSearch size={18}/><input type="search" aria-label="搜索待办" placeholder="搜索待办或参考" value={q} onChange={event=>setQ(event.target.value)}/>{q&&<button type="button" aria-label="清空待办搜索" onClick={()=>setQ('')}>×</button>}</label>
          <button className={styles.primary} data-module-button="primary" type="button" disabled={busy||!ready||!!readError} onClick={()=>edit({})}>＋新建待办</button>
        </div>
      </div>
      {notice&&<div className={styles.notice} role="status">{notice}<button type="button" aria-label="关闭保存反馈" onClick={()=>setNotice('')}>×</button></div>}
      {actionError&&<p className={styles.error} role="alert">{actionError}</p>}
      {dueReminders.length>0&&!readError&&<div className={styles.reminderInbox} aria-label="到时提醒">{dueReminders.map(reminder=><div key={reminder.id}><button type="button" onClick={()=>open(reminder.taskId)}>提醒：{data.tasks.find(task=>task.id===reminder.taskId)?.title??'待办'}{reminder.note?` · ${reminder.note}`:''}</button><button type="button" className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={()=>{void run(()=>reminderWrite(reminder.taskId,{expectedVersion:reminder.version},`taskack_${crypto.randomUUID()}`,true,lifetime.current.signal)).then(()=>{if(alive.current)setNotice('提醒已确认；不会自动完成任务');}).catch(cause=>{if(alive.current)setActionError(cause instanceof Error?cause.message:'确认失败');});}}>知道了</button></div>)}</div>}
      <div className={styles.layout}>
      <div className={styles.main} role="region" id="tasks-panel" aria-label="待办内容" data-selected-date={period==='all'?undefined:date} data-range-from={dateWindow.from??undefined} data-range-to={dateWindow.to??undefined}>
        {readError?<div className={styles.empty} role="alert"><h3>待办读取失败</h3><p>{readError}。不会将失败当作没有任务。</p><button className={styles.primary} data-module-button="primary" disabled={loading} onClick={()=>void refresh()}>重新读取</button></div>:!ready?<div className={styles.empty} role="status">正在读取待办与关联任务…</div>:<>
        <TaskDateNavigator period={period} date={date} window={dateWindow} onDate={setDate}/>
        {period==='week'&&<WeekSelector date={date} counts={dateCounts} onDate={setDate}/>}
        <div className={period==='month'?styles.monthPlanner:styles.listPanel}>
          {period==='month'&&<MonthSelector date={date} counts={dateCounts} onDate={setDate}/>}
          <section className={styles.dayPanel} aria-label="筛选后的待办">{(period!=='all'||loading)&&<div className={styles.listHeading}>{period!=='all'&&<h2 data-task-list-heading>{period==='range'?dateWindow.valid?taskPeriodLabel(period,date,dateWindow):'时间段内待办':taskDayHeading(date)} <span>{dateWindow.valid?`${matches.length} 项`:'待选择'}</span></h2>}{loading&&<span className={styles.syncState} role="status">同步中</span>}</div>}
          {!dateWindow.valid?<p className={styles.error} role="alert">{rangeFrom&&rangeTo?'结束日期不能早于开始日期。':'请选择完整的开始和结束日期。'}</p>:matches.length===0?<div className={styles.empty}><IconTasks size={32}/><h3>{data.tasks.length?'此范围暂无待办':'还没有待办'}</h3><button className={styles.secondary} data-module-button="secondary" onClick={()=>data.tasks.length?clear():edit({})}>{data.tasks.length?'清除筛选':'创建第一项待办'}</button></div>:<div className={styles.taskList}>{rows.map(row=>taskRow(row.task,row.depth,row.context,row.children))}</div>}
          </section>
        </div>
        </>}
      </div></div>
    </div>
    {selectedId&&ready&&!selected&&!readError&&<AcademicDialog title="无法打开任务" kind="detail" onClose={close}><p className={styles.error}>任务不存在或当前账号没有访问权限。</p><button className={styles.secondary} data-module-button="secondary" onClick={close}>返回清单</button></AcademicDialog>}
    {selected&&permissions&&!readError&&<AcademicDialog title={selected.title} kind="detail" wide closeLabel="关闭任务详情" busy={busy} onClose={close}><TaskDetails task={selected} data={data} reminder={reminders.find(reminder=>reminder.taskId===selected.id)} now={now} manage={permissions.manage} execute={permissions.execute} busy={busy} onEdit={()=>edit({entity:selected})} onChild={()=>edit({preset:{parentId:selected.id,...(selected.scope.kind==='organization'?{organizationId:selected.scope.organizationId}:{})}})} onAction={value=>action(selected,value)} onDelete={()=>remove(selected)} onReminder={()=>setReminderTask(selected)} onOpen={open}/></AcademicDialog>}
    {editor&&<AcademicDialog title={editor.entity?'编辑任务':'新建待办'} wide busy={busy} onClose={()=>setEditor(null)}>{activityError?<p className={styles.error} role="alert">{activityError}，请关闭编辑后重试。输入不会提交。</p>:!activityReady?<p>正在读取组织活动…</p>:<div className={styles.editorSkin}><TaskEditor key={editor.entity?.id??`new-${editor.preset?.parentId??''}`} data={data} userId={userId} entity={editor.entity} preset={editor.preset} activities={activities} busy={busy} onSave={save} onCancel={()=>setEditor(null)}/></div>} {conflict&&<div className={styles.recovery}><p>表单草稿已保留，请核对服务器最新内容再继续。</p><button className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={()=>void recover()}>读取最新版本（保留草稿）</button></div>}</AcademicDialog>}
    {reminderTask&&<AcademicDialog title="设置我的提醒" busy={busy} onClose={()=>setReminderTask(null)}><ReminderForm task={reminderTask} reminder={reminders.find(reminder=>reminder.taskId===reminderTask.id)} busy={busy} onCancel={()=>setReminderTask(null)} onSave={async(body,key)=>{await run(()=>reminderWrite(reminderTask.id,body,key,false,lifetime.current.signal));if(alive.current){setReminderTask(null);setNotice('提醒已保存，仅对本人生效');}}}/></AcademicDialog>}
    {confirmation&&<ConfirmationDialog confirmation={confirmation} busy={busy} onClose={()=>setConfirmation(null)}/>}
  </section>;
}
function ConfirmationDialog({confirmation,busy,onClose}:{confirmation:Confirmation;busy:boolean;onClose:()=>void}) {const [error,setError]=useState('');return <AcademicDialog title={confirmation.title} kind="confirm" busy={busy} onClose={onClose}><div className={styles.confirm}><p>{confirmation.message}</p>{error&&<p className={styles.error} role="alert">{error}</p>}<footer><button className={styles.secondary} data-module-button="secondary" disabled={busy} onClick={onClose}>取消</button><button className={styles.primary} data-module-button="primary" disabled={busy} onClick={()=>{setError('');void confirmation.run().catch(cause=>setError(cause instanceof Error?cause.message:'操作失败'));}}>{busy?'正在保存…':confirmation.label}</button></footer></div></AcademicDialog>;}

import { academicLocalParts, academicWeekday, taskUrgency, type Task, type AcademicSnapshot } from '@orulink/shared';
export const taskStatusLabels: Record<Task['status'], string> = { open:'待开始', in_progress:'进行中', submitted:'待验收', done:'已完成', cancelled:'已取消' };
export const taskKindLabels: Record<Task['kind'], string> = { task:'待办', project_task:'项目任务', assignment:'课程作业', exam:'考试' };
export const activeTask = (task:Task) => !['done','cancelled'].includes(task.status);
export function taskTime(utc:string | null) { if (!utc) return '未设置'; const parts = academicLocalParts(utc); return `${parts.date.replaceAll('-','/')} ${parts.time}`; }
/** Read-only display in Beijing time; the original UTC instant (including seconds) is never rewritten. */
export function taskDeadlineParts(utc:string | null) {
  if (!utc) return null;
  const {date,time}=academicLocalParts(utc);
  const [year,month,day]=date.split('-');
  return {date:`${year}年${Number(month)}月${Number(day)}日`,weekday:['周一','周二','周三','周四','周五','周六','周日'][academicWeekday(date)-1]!,time};
}
export function taskOrigin(task:Task, data:AcademicSnapshot) { return data.projects.find(project => project.id === task.projectId)?.name ?? data.courses.find(course => course.id === task.courseId)?.name ?? data.organizations.find(org => org.id === task.scope.organizationId)?.name ?? (task.courseId ? '关联课程' : '个人待办'); }
export function taskPermissions(task:Task, user:string, data:AcademicSnapshot, managers:Set<string>) { const manage = task.scope.kind === 'organization' ? managers.has(task.scope.organizationId) : task.ownerUserId === user || data.projects.some(project => project.id === task.projectId && project.ownerUserId === user); return { manage, execute:manage || task.assigneeId === user }; }
export interface TaskTreeRow { task:Task; depth:number; context:boolean; children:number }
/** Preserve parent context for filtered children without duplicating any Task. */
export function taskTree(all:Task[], matches:Task[], collapsed:Set<string>, sort:'deadline'|'priority', now:number):TaskTreeRow[] {
  const byId = new Map(all.map(task => [task.id,task])), selected = new Set(matches.map(task => task.id)), included = new Set(selected);
  for (const task of matches) { let current = task; for (let depth=0; depth<30 && current.source.kind==='task'; depth++) { const parent = byId.get(current.source.id ?? ''); if (!parent || included.has(parent.id)) break; included.add(parent.id); current=parent; } }
  const children = new Map<string,Task[]>(), roots:Task[]=[];
  for (const id of included) { const task = byId.get(id)!; if (task.source.kind==='task' && included.has(task.source.id ?? '')) { const rows=children.get(task.source.id!) ?? []; rows.push(task); children.set(task.source.id!,rows); } else roots.push(task); }
  const metrics = new Map<string,{ due:number; rank:number }>();
  const metric = (task:Task,depth=0):{due:number;rank:number} => { if (metrics.has(task.id)) return metrics.get(task.id)!; const result={due:task.dueAt ? Date.parse(task.dueAt):Infinity,rank:taskUrgency(task,now).rank}; if (depth<30) for (const child of children.get(task.id) ?? []) { const next=metric(child,depth+1); result.due=Math.min(result.due,next.due); result.rank=Math.max(result.rank,next.rank); } metrics.set(task.id,result); return result; };
  const compare=(a:Task,b:Task) => (sort==='priority' ? metric(b).rank-metric(a).rank:0) || metric(a).due-metric(b).due || a.id.localeCompare(b.id);
  const rows:TaskTreeRow[]=[];
  const walk=(tasks:Task[],depth:number) => { for (const task of tasks.sort(compare)) { rows.push({task,depth,context:!selected.has(task.id),children:children.get(task.id)?.length ?? 0}); if (depth<30 && !collapsed.has(task.id)) walk(children.get(task.id) ?? [],depth+1); } };
  walk(roots,0); return rows;
}

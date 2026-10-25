import { academicLocalParts, addAcademicDays, type CalendarOccurrence, type Task } from '@orulink/shared';

/** Calculate on the complete authorized snapshot, before model context truncation. */
export function scheduleAnalysis(snapshot: Record<string, unknown>, from: string, toExclusive: string, observedAt: string) {
  const tasks = (snapshot.tasks ?? []) as Task[];
  const calendar = snapshot.calendar as {items: CalendarOccurrence[]; coverage?: {complete: boolean}} | undefined;
  const occurrences = calendar?.items ?? (snapshot.courses ?? []) as CalendarOccurrence[];
  const active = occurrences.filter(item => !item.cancelled);
  const pending = tasks.filter(task => task.status !== 'done' && task.status !== 'cancelled');
  const now = Date.parse(observedAt);
  const days = [];
  for (let date = from; date < toExclusive; date = addAcademicDays(date, 1)) {
    const scheduled = active.filter(item => item.startDate <= date && item.endDateExclusive > date);
    const due = pending.filter(task => task.dueAt && academicLocalParts(task.dueAt, 'Asia/Shanghai').date === date);
    const planned = pending.filter(task => task.plannedDate === date);
    days.push({date, scheduledCount: scheduled.length, courseCount: scheduled.filter(item => item.source === 'course').length,
      dueTaskCount: due.length, plannedTaskCount: planned.length});
  }
  return {from, toExclusive, timezone: 'Asia/Shanghai', observedAt,
    includedModules: ['courses', 'calendar', 'tasks'].filter(module => Object.hasOwn(snapshot, module)),
    tasks: Object.hasOwn(snapshot, 'tasks') ? {total: tasks.length, pending: pending.length,
      completed: tasks.filter(task => task.status === 'done').length,
      cancelled: tasks.filter(task => task.status === 'cancelled').length,
      submittedForReview: pending.filter(task => task.status === 'submitted').length,
      overdue: pending.filter(task => task.dueAt && Date.parse(task.dueAt) < now).length,
      highPriority: pending.filter(task => task.priority === 'high').length} : null,
    schedule: Object.hasOwn(snapshot, 'calendar') || Object.hasOwn(snapshot, 'courses') ? {
      occurrences: active.length, courses: active.filter(item => item.source === 'course').length,
      allDay: active.filter(item => item.allDay).length, deadlineMarkers: active.filter(item => item.marker).length,
      complete: calendar?.coverage?.complete !== false && (snapshot.coverage as {complete?:boolean}|undefined)?.complete !== false,
    } : null,
    days: Object.fromEntries(days.map(({date,...counts})=>[date,counts])),
    limitations: ['只分析当前账号有权访问的已登记资料，未查询模块不代表没有数据',
      '待办按计划日期、开始或截止时间落入查询区间；逾期数只统计这一区间内的任务',
      '课程和日历按课次或日程实例计数，同一课程多次上课分别计数',
      '没有任务预估时长，不能由事项数量推断实际学习时长；冲突与空档使用日历专用工具'],
  };
}

/** Keep source examples small without losing totals calculated above. */
export function analysisSources(snapshot: Record<string, unknown>) {
  const calendar = snapshot.calendar as {items: CalendarOccurrence[]} | undefined;
  const occurrences = calendar?.items ?? (snapshot.courses ?? []) as CalendarOccurrence[];
  const sourceModules: Record<string, string> = {course:'courses',task:'tasks',project:'projects',activity:'organizations',personal:'calendar',life:'calendar'};
  const records = [
    ...((snapshot.tasks ?? []) as Task[]).map(task => ({module:'tasks',id:task.id,version:task.version,title:task.title.slice(0,200),status:task.status,plannedDate:task.plannedDate,dueAt:task.dueAt})),
    ...occurrences.filter(item=>!item.cancelled).map(item=>({module:sourceModules[item.source],sourceId:item.sourceId,sourceVersion:item.sourceVersion,title:item.title.slice(0,200),sourceUrl:item.sourceUrl,startDate:item.startDate,startsAt:item.startsAt,endsAt:item.endsAt})),
  ];
  // A course can have several occurrences; its source record is linked once.
  const unique = [...new Map(records.map(record=>[`${record.module}:${'id' in record?record.id:record.sourceId}`,record])).values()];
  return {items:unique.slice(0,12),total:unique.length,coverage:{complete:unique.length<=12,truncated:unique.length>12,
    reason:unique.length>12?'来源仅展示前12条；analysis指标已按完整授权快照计算，具体记录请按模块查询':null}};
}

import { academicLocalParts, type Task } from '@orulink/shared';
import { taskDateWindow, taskInDateWindow, type TaskDateWindow } from '../tasks/dates';

export type WorkPeriod = 'all' | 'today' | 'week' | 'month' | 'date' | 'range' | 'undated';
export interface WorkDateQuery { period: WorkPeriod; date: string; from: string; to: string; today?: string }

/** Read-only search over the authorized Task snapshot; bounds are inclusive Beijing natural dates. */
export function workDateWindow(query: WorkDateQuery): TaskDateWindow {
  const today = query.today ?? academicLocalParts(new Date()).date;
  if (query.period === 'today') return taskDateWindow('day', today, '', '');
  if (query.period === 'date') return taskDateWindow('day', query.date, '', '');
  if (query.period === 'undated') return taskDateWindow('all', today, '', '');
  return taskDateWindow(query.period, today, query.from, query.to);
}

export function workTaskMatches(task: Task, kind: string, courseId: string, query: WorkDateQuery): boolean {
  const matchesKind = kind === 'all' || (kind === 'school' ? task.kind === 'assignment' || task.kind === 'exam' : task.kind === kind);
  if (!matchesKind || (courseId && task.courseId !== courseId)) return false;
  if (query.period === 'undated') return task.dueAt === null;
  return taskInDateWindow(task, 'due', workDateWindow(query));
}

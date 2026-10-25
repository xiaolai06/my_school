import { academicDate, academicLocalParts, academicWeekday, addAcademicDays, type Task } from '@orulink/shared';

export type TaskPeriod = 'all' | 'day' | 'week' | 'month' | 'range';
export type TaskDateBasis = 'due' | 'start' | 'planned';
export interface TaskDateWindow { from: string | null; to: string | null; valid: boolean }
export const taskPeriods: { id: TaskPeriod; label: string }[] = [
  { id: 'all', label: '全部日期' }, { id: 'day', label: '本日' }, { id: 'week', label: '本周' }, { id: 'month', label: '本月' }, { id: 'range', label: '时间段' },
];
export function taskDate(task: Task, basis: TaskDateBasis): string | null {
  if (basis === 'planned') return task.plannedDate;
  const instant = basis === 'start' ? task.startsAt : task.dueAt;
  return instant ? academicLocalParts(instant, 'Asia/Shanghai').date : null;
}
export function taskWeekDates(date: string): string[] {
  const monday = addAcademicDays(date, 1 - academicWeekday(date));
  return Array.from({ length: 7 }, (_, index) => addAcademicDays(monday, index));
}
export function taskMonthDates(date: string): string[] {
  const first = `${date.slice(0, 7)}-01`, start = taskWeekDates(first)[0]!;
  return Array.from({ length: 42 }, (_, index) => addAcademicDays(start, index));
}
export function taskDateWindow(period: TaskPeriod, date: string, from: string, to: string): TaskDateWindow {
  if (period === 'all') return { from: null, to: null, valid: true };
  if (period === 'range') return { from: from || null, to: to || null, valid: academicDate.safeParse(from).success && academicDate.safeParse(to).success && from <= to };
  if (!academicDate.safeParse(date).success) return { from: null, to: null, valid: false };
  if (period === 'day') return { from: date, to: date, valid: true };
  if (period === 'week') { const days = taskWeekDates(date); return { from: days[0]!, to: days[6]!, valid: true }; }
  const first = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + 1);
  return { from: `${date.slice(0, 7)}-01`, to: addAcademicDays(first.toISOString().slice(0, 10), -1), valid: true };
}
/** Inclusive local date bounds. One chosen date field; never silently mix overdue/start/planned dates. */
export function taskInDateWindow(task: Task, basis: TaskDateBasis, window: TaskDateWindow): boolean {
  if (!window.valid) return false;
  if (!window.from || !window.to) return true;
  const date = taskDate(task, basis);
  return !!date && date >= window.from && date <= window.to;
}
export function moveTaskDate(date: string, period: TaskPeriod, direction: number): string {
  if (period !== 'month') return addAcademicDays(date, direction * (period === 'week' ? 7 : 1));
  const originalDay = Number(date.slice(8)), next = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + direction);
  const month = next.toISOString().slice(0, 7);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = Number(addAcademicDays(next.toISOString().slice(0, 10), -1).slice(8));
  return `${month}-${String(Math.min(originalDay, lastDay)).padStart(2, '0')}`;
}
export function taskDateLabel(date: string): string { return `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`; }
export function taskDayHeading(date: string): string { return `${taskDateLabel(date)} · ${['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'][academicWeekday(date) - 1]}`; }
export function taskPeriodLabel(period: TaskPeriod, date: string, window: TaskDateWindow): string {
  if (period === 'all') return '全部日期';
  if (!window.valid) return '请选择有效的起止日期';
  if (period === 'day') return taskDayHeading(date);
  if (period === 'month') return `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月`;
  return `${taskDateLabel(window.from!)} — ${taskDateLabel(window.to!)}`;
}

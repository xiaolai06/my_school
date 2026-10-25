import { academicDate, academicLocalParts, academicMonday, academicUtc, addAcademicDays, type OrganizationActivity, type Task } from '@orulink/shared';
export type OrganizationPeriodMode = 'all' | 'today' | 'week' | 'month' | 'date' | 'range' | 'undated';
export interface OrganizationPeriod { mode: OrganizationPeriodMode; from: string; to: string }
export const allOrganizationTime: OrganizationPeriod = { mode: 'all', from: '', to: '' };
export interface OrganizationDateWindow { from: string; to: string; fromMs: number; toExclusiveMs: number }

/** Natural days in Beijing; no mutation or loss of source UTC precision. */
export function organizationDateWindow(period: OrganizationPeriod, now = new Date()): OrganizationDateWindow | null {
  if (period.mode === 'all' || period.mode === 'undated') return null;
  const today = academicLocalParts(now).date;
  let from: string, to: string;
  if (period.mode === 'today') from = to = today;
  else if (period.mode === 'week') { from = academicMonday(today); to = addAcademicDays(from, 6); }
  else if (period.mode === 'month') { from = `${today.slice(0, 7)}-01`; const end = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)); to = end.toISOString().slice(0, 10); }
  else { from = academicDate.parse(period.from); to = period.mode === 'date' ? from : academicDate.parse(period.to); }
  if (from > to) throw new Error('开始日期不能晚于结束日期');
  return { from, to, fromMs: Date.parse(academicUtc(from, '00:00', 'Asia/Shanghai')), toExclusiveMs: Date.parse(academicUtc(addAcademicDays(to, 1), '00:00', 'Asia/Shanghai')) };
}
export function organizationPeriodLabel(period: OrganizationPeriod): string {
  if (period.mode === 'all') return '全部时间';
  if (period.mode === 'undated') return '未设时间';
  if (period.mode === 'today') return '本日';
  if (period.mode === 'week') return '本周';
  if (period.mode === 'month') return '本月';
  if (period.mode === 'date') return period.from || '指定日期';
  return period.from && period.to ? `${period.from} 至 ${period.to}` : '自选时间段';
}
export function organizationActivityMatches(activity: Pick<OrganizationActivity, 'time'>, period: OrganizationPeriod, now = new Date()): boolean {
  const window = organizationDateWindow(period, now);
  if (!window) return period.mode !== 'undated';
  // Activities overlap the selected [first-day, last-day+1) window, including cross-midnight events.
  return Date.parse(activity.time.startsAt) < window.toExclusiveMs && Date.parse(activity.time.endsAt) > window.fromMs;
}
export function organizationTaskMatches(task: Pick<Task, 'dueAt' | 'startsAt'>, period: OrganizationPeriod, basis: 'deadline' | 'start' = 'deadline', now = new Date()): boolean {
  const value = basis === 'start' ? task.startsAt : task.dueAt;
  if (period.mode === 'undated') return !value;
  const window = organizationDateWindow(period, now);
  if (!window) return true;
  if (!value) return false;
  const timestamp = Date.parse(value);
  return timestamp >= window.fromMs && timestamp < window.toExclusiveMs;
}

import { z } from './zod.js';
import type { Task } from './academics.js';
import { academicLocalParts } from './academic-time.js';

export const taskReference = z.object({
  title: z.string().trim().min(1).max(100),
  note: z.string().trim().max(2000).default(''),
  url: z.string().trim().max(2000).refine(value => !value || (() => { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; } })(), '链接仅支持完整的 HTTP / HTTPS 地址').default(''),
}).strict();
export type TaskReference = z.infer<typeof taskReference>;
export type TaskUrgencyLevel = 'low' | 'normal' | 'high' | 'urgent' | 'none';
/** A pure shared rule: start/planned dates never replace the hard deadline. No record writes on clock ticks. */
export function taskUrgency(task: Pick<Task, 'status' | 'dueAt' | 'priority'> & Partial<Pick<Task, 'priorityMode'>>, now = Date.now()): { level: TaskUrgencyLevel; rank: number; label: string; reason: string; overdue: boolean } {
  const remaining = task.dueAt ? Date.parse(task.dueAt) - now : Infinity;
  const overdue = remaining < 0 && !['done', 'cancelled'].includes(task.status);
  if (['done', 'cancelled'].includes(task.status)) return { level: 'none', rank: -1, label: '已结束', reason: '结束任务不参与紧急排序', overdue: false };
  const level = task.priorityMode === 'manual' ? task.priority : overdue ? 'urgent' : remaining <= 86400000 ? 'high' : remaining <= 7 * 86400000 ? 'normal' : 'low';
  const labels = { low: '低', normal: '普通', high: '高', urgent: '紧急', none: '已结束' };
  const reason = task.priorityMode === 'manual' ? '手动设置；逾期仍单独标注' : overdue ? '已超过截止时间' : !task.dueAt ? '未设截止时间' : remaining <= 86400000 ? '24 小时内截止' : remaining <= 7 * 86400000 ? '7 天内截止' : '距离截止超过 7 天';
  return { level, rank: ['low', 'normal', 'high', 'urgent'].indexOf(level), label: labels[level], reason, overdue };
}

export function taskInToday(task: Pick<Task,'status'|'priority'|'dueAt'|'plannedDate'> & Partial<Pick<Task,'startsAt'|'priorityMode'>>, now = Date.now()): boolean {
  if (['done','cancelled'].includes(task.status)) return false;
  const today = academicLocalParts(new Date(now)).date;
  return taskUrgency(task,now).overdue || task.plannedDate === today || (!!task.startsAt && academicLocalParts(task.startsAt).date === today) || (!!task.dueAt && academicLocalParts(task.dueAt).date === today);
}

export const taskReminderInput = z.object({ expectedVersion: z.number().int().min(0), triggerAt: z.string().datetime().nullable(), note: z.string().trim().max(500).default('') }).strict();
export const taskReminderDto = z.object({ id: z.string(), taskId: z.string(), ownerUserId: z.string(), version: z.number().int().positive(), triggerAt: z.string().datetime().nullable(), note: z.string(), state: z.enum(['active', 'cancelled', 'acknowledged']), acknowledgedAt: z.string().datetime().nullable(), updatedAt: z.string().datetime() }).strict();
export type TaskReminder = z.infer<typeof taskReminderDto>;

import { z } from './zod.js';
import { academicDate, academicVersion, type Task } from './academics.js';
const timezone = z.string().max(100).refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }, '时区无效');
const utc = z.string().datetime().transform(value => new Date(value).toISOString());
export const calendarTiming = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('timed'), time: z.object({ startsAt: utc, endsAt: utc, timezone }).strict() }).strict(),
  z.object({ kind: z.literal('all_day'), startDate: academicDate, endDateExclusive: academicDate, timezone }).strict(),
]);
export const calendarEventCreate = z.object({ title: z.string().trim().min(1).max(200), description: z.string().trim().max(5000).default(''), location: z.string().trim().max(200).default(''), category: z.enum(['personal', 'life']).default('personal'), typeName: z.string().trim().max(50).default(''), showInMonth: z.boolean().default(false), timing: calendarTiming }).strict();
export const calendarEventPatch = calendarEventCreate.partial().extend(academicVersion.shape).strict().refine(value => Object.keys(value).length > 1, '至少修改一个字段');
export const calendarEventDto = calendarEventCreate.extend({ id: z.string(), ownerUserId: z.string(), version: z.number().int().positive(), createdAt: utc, updatedAt: utc, status: z.enum(['active', 'cancelled']) });
export const calendarQuery = z.object({ from: academicDate, to: academicDate, timezone: timezone.default('Asia/Shanghai'), termId: z.string().max(96).optional(), cursor: z.string().max(4000).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).strict();
export type CalendarEvent = z.infer<typeof calendarEventDto>;
export type CalendarSource = 'course' | 'task' | 'project' | 'activity' | 'personal' | 'life';
export interface CalendarOccurrence {
  occurrenceId: string; source: CalendarSource; sourceId: string; sourceVersion: number; title: string; description: string; location: string; teacher: string; color: string;
  startsAt: string | null; endsAt: string | null; startDate: string; endDateExclusive: string; allDay: boolean; marker: boolean; cancelled: boolean; editable: boolean; sourceUrl: string;
  taskTiming?: 'planned' | 'start' | 'deadline';
  showInMonth?: boolean;
  typeName?: string;
}
export interface CalendarWindow { items: CalendarOccurrence[]; tasks: Task[]; from: string; to: string; timezone: string }

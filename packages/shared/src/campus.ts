import { z } from 'zod';
import { academicLocalParts, academicUtc, addAcademicDays } from './academic-time.js';
import { academicDate } from './academics.js';

export const reminderRecurrence = z.object({
  unit: z.enum(['day', 'week', 'month']), interval: z.number().int().min(1).max(365).default(1),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).default([]),
  untilDate: academicDate.nullable().default(null),
}).strict();

export const reminderCreate = z.object({
  title:z.string().trim().min(1).max(200), note:z.string().trim().max(1000).default(''),
  triggerAt:z.string().datetime(), taskId:z.string().max(96).nullable().default(null),
  repeat:z.enum(['once','daily','weekdays','weekly','monthly','custom']).default('once'),
  recurrence:reminderRecurrence.nullable().optional(),
  robotSpeech:z.boolean().default(false), deviceSessionId:z.string().max(96).nullable().default(null),
}).strict();
export type ReminderInput = z.infer<typeof reminderCreate>;

/** Calendar arithmetic uses the original local time, including short-month clamping. */
export function nextCampusReminderAt(value: Pick<ReminderInput, 'repeat'|'recurrence'>, anchorAt: string, after: number): string|null {
  if (value.repeat === 'once') return null;
  const anchor = academicLocalParts(anchorAt, 'Asia/Shanghai'), now = academicLocalParts(new Date(after).toISOString(), 'Asia/Shanghai');
  const rule = value.repeat === 'custom' ? value.recurrence : {
    unit: value.repeat === 'monthly' ? 'month' : value.repeat === 'weekly' || value.repeat === 'weekdays' ? 'week' : 'day',
    interval: 1, weekdays: value.repeat === 'weekdays' ? [1,2,3,4,5] : [], untilDate: value.recurrence?.untilDate ?? null,
  };
  if (!rule) return null;
  const accept = (date: string) => {
    if (rule.untilDate && date > rule.untilDate) return null;
    const instant = academicUtc(date, anchor.time, 'Asia/Shanghai');
    return Date.parse(instant) > Math.max(after, Date.parse(anchorAt)) ? instant : null;
  };
  const dayDiff = Math.floor((Date.parse(now.date) - Date.parse(anchor.date)) / 86400000);
  if (rule.unit === 'day') {
    const offset = Math.max(0, Math.floor(dayDiff / rule.interval)) * rule.interval;
    for (let i=0;i<2;i++) { const next=accept(addAcademicDays(anchor.date,offset+i*rule.interval));if(next)return next; }
  } else if (rule.unit === 'week') {
    const weekday = new Date(anchor.date).getUTCDay() || 7, start = addAcademicDays(anchor.date, 1-weekday);
    const diff = Math.floor((Date.parse(now.date)-Date.parse(start))/86400000);
    const block = Math.max(0,Math.floor(diff/(7*rule.interval)))*7*rule.interval;
    const weekdays = [...new Set(rule.weekdays.length ? rule.weekdays : [weekday])].sort((a,b)=>a-b);
    for(let i=0;i<2;i++)for(const day of weekdays){const next=accept(addAcademicDays(start,block+i*7*rule.interval+day-1));if(next)return next;}
  } else {
    const [year,month,day]=anchor.date.split('-').map(Number),[nowYear,nowMonth]=now.date.split('-').map(Number);
    const diff=(nowYear!-year!)*12+nowMonth!-month!,offset=Math.max(0,Math.floor(diff/rule.interval))*rule.interval;
    for(let i=0;i<2;i++) { const first=new Date(Date.UTC(year!,month!-1+offset+i*rule.interval,1)),last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();first.setUTCDate(Math.min(day!,last));const next=accept(first.toISOString().slice(0,10));if(next)return next; }
  }
  return null;
}
export interface CampusReminder extends ReminderInput {
  id:string; version:number; state:'active'|'completed'|'cancelled'; createdAt:string;
  source:'manual'|'task'|'organization'|'assistant'|'focus'|'automation'; sourceId:string|null;
  webDeliveredAt:string|null; readAt:string|null;
  robotState:'disabled'|'pending'|'preparing'|'playing'|'delivered'|'failed'|'unknown'|'skipped';
  robotMessage:string; robotDeliveredAt:string|null; commandId:string|null; occurrence:number;
}
export const subscriptionInput=z.object({name:z.string().trim().min(1).max(100),url:z.string().url().max(2000),format:z.enum(['rss','json']).default('rss'),intervalMinutes:z.number().int().min(15).max(1440).default(60),enabled:z.boolean().default(true),trustedByUser:z.literal(true)}).strict();
export interface CampusSubscription extends z.infer<typeof subscriptionInput> {id:string;version:number;lastCheckedAt:string|null;lastSuccessAt:string|null;error:string|null;}
export interface CampusArticle {id:string;title:string;content:string;sourceUrl:string;sourceName:string;sourceId:string|null;publishedAt:string|null;updatedAt:string;readAt:string|null;sourceType:string;}
export const quizCreate=z.object({resourceId:z.string().min(1).max(96),limit:z.number().int().min(1).max(10).default(5)}).strict();
export interface StudyQuestion {id:string;resourceId:string;resourceVersion:number;textVersion:number;paragraph:number;prompt:string;answer:string;excerpt:string;}
export const faceTrackingInput=z.object({durationSeconds:z.number().int().min(10).max(90).default(60),resolution:z.enum(['240','416','640']).default('640'),frameStride:z.number().int().min(1).max(3).default(1),stopPolicy:z.enum(['hold','recenter']).default('hold'),searchWhenLost:z.boolean().default(false)}).strict();
export const campusAutomationInput=z.object({
  expectedVersion:z.number().int().nonnegative(),
  dailyBrief:z.boolean().default(false),briefTime:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default('08:00'),
  weekdaysOnly:z.boolean().default(false),courseReminders:z.boolean().default(false),taskReminders:z.boolean().default(false),
  leadMinutes:z.number().int().min(5).max(120).default(15),
  robotSpeech:z.boolean().default(false),deviceSessionId:z.string().max(96).nullable().default(null),
}).strict();
export type CampusAutomationSettings=Omit<z.infer<typeof campusAutomationInput>,'expectedVersion'> & {version:number};

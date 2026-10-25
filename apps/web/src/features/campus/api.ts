import type { CampusArticle, CampusReminder, CampusSubscription, CalendarOccurrence, Task } from '@orulink/shared';
export interface FocusCompanion {enabled:boolean;robotSpeech:boolean;withMotion:boolean;state:string;message:string;commandId:string|null;}
export interface FocusSession {companion?:FocusCompanion|null;id:string;version:number;title:string;state:'running'|'paused';durationMinutes:number;elapsedSeconds:number;resumedAt:string;taskId:string|null;remindBeforeMinutes?:number;}
export interface CampusOverview {date:string;generatedAt:string;timezone:string;agenda:CalendarOccurrence[];tasks:Task[];studyTasks:Task[];reminders:CampusReminder[];deliveries:CampusReminder[];articles:CampusArticle[];subscriptions:CampusSubscription[];focus:FocusSession|null;}
export const robotDeliveryLabel={disabled:'未启用',pending:'待播报',preparing:'正在准备',playing:'正在播放',delivered:'已播报完成',failed:'播报失败',unknown:'播放结果待确认',skipped:'未播报'};
export const reminderStateLabel={active:'进行中',completed:'已完成',cancelled:'已取消'};

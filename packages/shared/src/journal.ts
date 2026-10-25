import { z } from 'zod';

export const JOURNAL_COMMON_TAGS = ['校园日常', '学习', '心情', '朋友', '运动', '美食', '旅行', '成长', '灵感', '感恩'] as const;
export const JOURNAL_WEATHER = ['晴', '多云', '阴', '小雨', '大雨', '雪', '有风'] as const;
export const JOURNAL_MOODS = [
  { value: 'good', label: '开心', emoji: '😊' }, { value: 'neutral', label: '平静', emoji: '🍃' },
  { value: 'excited', label: '兴奋', emoji: '✨' }, { value: 'relaxed', label: '放松', emoji: '☁️' },
  { value: 'grateful', label: '感恩', emoji: '🌷' }, { value: 'fulfilled', label: '充实', emoji: '🌻' },
  { value: 'hopeful', label: '期待', emoji: '🌤️' }, { value: 'tired', label: '疲惫', emoji: '🌙' },
  { value: 'anxious', label: '焦虑', emoji: '🫧' }, { value: 'low', label: '低落', emoji: '🌧️' },
  { value: 'lonely', label: '孤单', emoji: '🪐' }, { value: 'frustrated', label: '烦躁', emoji: '🌪️' },
] as const;
export function journalMoodLabel(value: string): string { return JOURNAL_MOODS.find(mood => mood.value === value)?.label ?? value; }
export function journalMoodEmoji(value: string): string { return JOURNAL_MOODS.find(mood => mood.value === value)?.emoji ?? '💭'; }
export const journalMoodSchema = z.string().trim().min(1, '心情不能为空').max(20, '心情最多 20 字');
export const JOURNAL_TIMEZONE = 'Asia/Shanghai';
export const JOURNAL_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const JOURNAL_QUOTA_BYTES = 500 * 1024 * 1024;
export const journalIdSchema = z.string().min(1).max(96).regex(/^[A-Za-z0-9._:-]+$/);
export const journalDateSchema = z.string().refine(value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '2000-01-01' || value > '2100-12-31') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, '请选择有效日期（2000—2100 年）');
export const journalMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).refine(value => value >= '2000-01' && value <= '2100-12', '月份须在 2000—2100 年之间');
const tagSchema = z.string().trim().min(1, '标签不能为空').max(50, '标签最多 50 字');
const unique = <T>(values: T[]): boolean => new Set(values).size === values.length;
const tags = z.array(tagSchema).max(20, '最多 20 个标签').refine(unique, '标签不能重复');
const mediaIds = z.array(journalIdSchema).max(20, '最多 20 张图片').refine(unique, '图片不能重复');
const fields = {
  journalDate: journalDateSchema, title: z.string().trim().max(200).default(''),
  content: z.string().max(20000, '正文最多 20000 字').refine(value => value.trim().length > 0, '请写下日记内容'),
  format: z.literal('markdown'), tags: tags.default([]), mood: journalMoodSchema.nullable().default(null),
  mediaIds: mediaIds.default([]), kind: z.enum(['diary', 'note']).default('diary'),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '请选择有效时间').nullable().default(null),
  location: z.string().trim().min(1).max(120).nullable().default(null),
  weather: z.string().trim().min(1).max(50).nullable().default(null), coverMediaId: journalIdSchema.nullable().default(null),
};
const base = z.object(fields).strict();
export const journalCreateSchema = base;
export const journalPatchSchema = base.partial().extend({ expectedVersion: z.number().int().positive() }).strict()
  .refine(value => Object.keys(value).length >= 2, '至少修改一个字段');
export type JournalInput = z.infer<typeof journalCreateSchema>;
export type JournalPatch = z.infer<typeof journalPatchSchema>;
export interface JournalEntry extends JournalInput {
  id: string; ownerUserId: string; version: number; createdAt: string; updatedAt: string; deletedAt: string | null;
}
export interface JournalVersion {
  id: string; version: number; createdAt: string; updatedAt: string; journalId: string;
  title: string; content: string; source: 'manual' | 'confirmed_assistant'; snapshot: JournalInput;
}
export interface JournalPage<T = JournalEntry> { items: T[]; nextCursor: string | null; hasMore: boolean }
export const journalFilterSchema = z.object({
  month: journalMonthSchema.optional(), date: journalDateSchema.optional(), kind: z.enum(['all', 'diary', 'note']).default('all'),
  dateFrom: journalDateSchema.optional(), dateTo: journalDateSchema.optional(),
  tag: tagSchema.optional(), mood: journalMoodSchema.optional(), q: z.string().trim().max(100).default(''), deleted: z.enum(['false', 'true']).default('false'),
  limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().min(1).max(2048).optional(),
}).strict().refine(value => !value.month || !value.date || value.date.startsWith(value.month), '日期必须属于所选月份')
  .refine(value => !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo, '开始日期不能晚于结束日期');
export type JournalFilter = z.infer<typeof journalFilterSchema>;
export const journalPreferencesPatchSchema = z.object({
  expectedVersion: z.number().int().positive(), favoriteTags: z.array(tagSchema).max(30).refine(unique, '常用标签不能重复'),
}).strict();
export interface JournalPreferences { version: number; favoriteTags: string[] }
export interface JournalOverview {
  month: string; timezone: typeof JOURNAL_TIMEZONE; diaryCount: number; noteCount: number; recordedDays: number;
  days: Array<{ date: string; diaryCount: number; noteCount: number }>;
  tags: Array<{ tag: string; count: number }>; preferences: JournalPreferences; memories: JournalEntry[];
  moods: Array<{ mood: string; count: number }>;
  storage: { usedBytes: number; quotaBytes: number; maxImageBytes: number };
}
export const journalUploadSchema = z.object({
  purpose: z.literal('journal_attachment'), filename: z.string().trim().min(1).max(255),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']), sizeBytes: z.number().int().positive().max(JOURNAL_MAX_IMAGE_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), scope: z.object({ kind: z.literal('personal'), organizationId: z.null() }).strict(),
  targetId: journalIdSchema.nullable().optional(),
}).strict();
export type JournalUploadInput = z.infer<typeof journalUploadSchema>;
export interface JournalUpload {
  id: string; version: number; createdAt: string; updatedAt: string; ownerUserId: string; purpose: 'journal_attachment';
  state: 'reserved' | 'uploaded' | 'ready' | 'consumed' | 'expired'; sizeBytes: number; sha256: string;
  expiresAt: string; contentUrl: string; maxBytes: number;
}
export interface JournalMedia {
  id: string; ownerUserId: string; createdAt: string; filename: string; mimeType: 'image/webp'; sizeBytes: number; width: number; height: number;
}
export function journalToday(now = Date.now()): string { return new Date(now + 8 * 3600000).toISOString().slice(0, 10); }
export function journalTime(now = Date.now()): string { return new Date(now + 8 * 3600000).toISOString().slice(11, 16); }
/** A Monday–Sunday week, clipped to the supported journal dates at the outer boundaries. */
export function journalWeekRange(date = journalToday()): { dateFrom: string; dateTo: string } {
  const parsed = journalDateSchema.parse(date); const time = Date.parse(`${parsed}T00:00:00Z`);
  const monday = time - ((new Date(time).getUTCDay() + 6) % 7) * 86400000;
  const dateFrom = new Date(monday).toISOString().slice(0, 10); const dateTo = new Date(monday + 6 * 86400000).toISOString().slice(0, 10);
  return { dateFrom: dateFrom < '2000-01-01' ? '2000-01-01' : dateFrom, dateTo: dateTo > '2100-12-31' ? '2100-12-31' : dateTo };
}

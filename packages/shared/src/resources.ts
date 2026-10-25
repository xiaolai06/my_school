import { z } from 'zod';

export const RESOURCE_MAX_FOLDER_DEPTH = 8;
export const RESOURCE_MAX_IMAGES = 8;
export const RESOURCE_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const RESOURCE_IMAGE_QUOTA_BYTES = 128 * 1024 * 1024;
export const ACHIEVEMENT_CATEGORIES = ['竞赛获奖', '学术成果', '社会实践', '志愿服务', '资格证书', '校园荣誉', '其他成果'] as const;
export const ACHIEVEMENT_KINDS = ['competition', 'academic', 'practice', 'volunteer', 'certificate', 'honor', 'other'] as const;
export type AchievementKind = typeof ACHIEVEMENT_KINDS[number];
export const ACHIEVEMENT_TEMPLATES = ACHIEVEMENT_KINDS.map((value, index) => ({ value, label: ACHIEVEMENT_CATEGORIES[index]! }));
export function inferAchievementKind(category: string): AchievementKind { return ACHIEVEMENT_KINDS[ACHIEVEMENT_CATEGORIES.findIndex(value => value === category)] ?? 'other'; }
export const RESOURCE_LINK_ICONS = ['auto', 'web', 'article', 'study', 'code', 'design', 'tool', 'video', 'campus', 'book'] as const;
export type ResourceLinkIcon = typeof RESOURCE_LINK_ICONS[number];
export const resourceIdSchema = z.string().min(1).max(96).regex(/^[A-Za-z0-9._:-]+$/);
export const resourceDateSchema = z.string().refine(value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '2000-01-01' || value > '2100-12-31') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, '请选择有效日期（2000—2100 年）');
export function resourceFileType(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() ?? '' : '';
  return /^[a-z0-9+_-]{1,16}$/.test(ext) ? ext : 'other';
}
/** Text normalization only: never resolve, inspect or read a disk file. */
export function normalizeResourcePath(text: string): string {
  const value = text.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  if (!/^file:/i.test(value)) return value;
  try {
    const uri = new URL(value);
    if (uri.protocol !== 'file:' || uri.username || uri.password || uri.search || uri.hash) return value;
    const path = decodeURIComponent(uri.pathname);
    if (uri.hostname && uri.hostname !== 'localhost') return `\\\\${uri.hostname}${path.replaceAll('/', '\\')}`;
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replaceAll('/', '\\') : path;
  } catch { return value; }
}
export function isAbsoluteResourcePath(value: string): boolean {
  return !/[\u0000-\u001f]/.test(value) && !/^[A-Za-z]:[\\/]fakepath[\\/]/i.test(value)
    && (/^[A-Za-z]:[\\/].+/.test(value) || /^\\\\[^\\]+\\.+/.test(value) || /^\/.+/.test(value));
}
export const resourceLocalPathSchema = z.string().trim().min(1, '请填写文件的完整本地路径').max(2048).transform(normalizeResourcePath)
  .refine(isAbsoluteResourcePath, '请填写真实完整本地路径；浏览器的 fakepath 或目录内相对路径不能作为完整路径');
export function resourcePathName(path: string): string { return normalizeResourcePath(path).split(/[\\/]/).filter(Boolean).at(-1) ?? ''; }
export function resourcePathDirectory(path: string): string {
  const value = normalizeResourcePath(path), end = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  if (end < 0) return '';
  return end === 0 ? '/' : /^[A-Za-z]:$/.test(value.slice(0, end)) ? `${value.slice(0, end)}\\` : value.slice(0, end);
}
export function joinResourcePath(directory: string, fileName: string): string {
  const base = normalizeResourcePath(directory).replace(/[\\/]+$/, '');
  return `${base}${/^[A-Za-z]:|^\\\\/.test(base) ? '\\' : '/'}${fileName}`;
}
export const resourceUrlSchema = z.string().trim().max(2048).refine(value => {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password; } catch { return false; }
}, '请输入不含账号密码的 HTTP 或 HTTPS 网址');
const unique = <T>(values: T[]) => new Set(values).size === values.length;
const tags = z.array(z.string().trim().min(1).max(20, '每个标签最多 20 字')).max(10, '最多 10 个标签').refine(unique, '标签不能重复');
const ids = z.array(resourceIdSchema).max(RESOURCE_MAX_IMAGES, '最多 8 张展示图片').refine(unique, '图片不能重复');
const common = {
  title: z.string().trim().min(1, '请填写名称').max(200), category: z.string().trim().min(1, '请填写分类').max(40),
  description: z.string().trim().max(5000, '说明最多 5000 字').default(''), tags: tags.default([]), imageIds: ids.default([]),
};
const fileFields = { ...common, kind: z.literal('file'), fileName: z.string().trim().min(1, '请填写文件名').max(255).refine(value => !/[\\/\u0000-\u001f]/.test(value), '文件名不能包含路径分隔符'),
  fileType: z.string().trim().toLowerCase().min(1).max(16).regex(/^[a-z0-9+_-]+$/, '文件类型使用扩展名，例如 pdf、docx'), localPath: resourceLocalPathSchema,
  folderId: resourceIdSchema.nullable().default(null), sourceUrl: z.null().default(null), siteName: z.null().default(null), linkIcon: z.null().default(null) };
const linkFields = { ...common, kind: z.literal('link'), sourceUrl: resourceUrlSchema, siteName: z.string().trim().min(1, '请填写网站名称').max(100),
  fileName: z.null().default(null), fileType: z.null().default(null), localPath: z.null().default(null), folderId: z.null().default(null), linkIcon: z.enum(RESOURCE_LINK_ICONS).default('auto') };
export const resourceCreateSchema = z.discriminatedUnion('kind', [z.object(fileFields).strict(), z.object(linkFields).strict()]);
/** Complete replacement of editable metadata, not a binary or original-file upload. */
export const resourcePatchSchema = z.discriminatedUnion('kind', [z.object({ ...fileFields, expectedVersion: z.number().int().positive() }).strict(), z.object({ ...linkFields, expectedVersion: z.number().int().positive() }).strict()]);
export type ResourceInput = z.infer<typeof resourceCreateSchema>;
export type ResourcePatch = z.infer<typeof resourcePatchSchema>;
export interface ResourceEntity { id: string; ownerUserId: string; version: number; createdAt: string; updatedAt: string }
export type PersonalResource = ResourceEntity & ResourceInput;
const achievementFields = { ...common, achievementKind: z.enum(ACHIEVEMENT_KINDS), achievedOn: resourceDateSchema,
  award: z.string().trim().max(200).default(''), issuer: z.string().trim().max(200).default(''),
  level: z.string().trim().max(80).default(''), role: z.string().trim().max(200).default(''), referenceCode: z.string().trim().max(160).default(''),
  startedOn: resourceDateSchema.nullable().default(null), validUntil: resourceDateSchema.nullable().default(null),
  volunteerMinutes: z.number().int().min(0).max(600000).nullable().default(null), resourceIds: z.array(resourceIdSchema).max(20).refine(unique, '关联资料不能重复').default([]) };
type RawAchievement = Record<string, unknown>;
function achievementDefaults(raw: unknown): RawAchievement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  return { ...value, achievementKind: value.achievementKind ?? inferAchievementKind(String(value.category ?? '')) };
}
function checkAchievement(value: { achievementKind: AchievementKind; volunteerMinutes: number | null; achievedOn: string; startedOn: string | null; validUntil: string | null; referenceCode: string }, ctx: z.RefinementCtx) {
  if (value.achievementKind !== 'volunteer' && value.volunteerMinutes !== null) ctx.addIssue({ code: 'custom', path: ['volunteerMinutes'], message: '只有志愿服务记录模板可以填写志愿时长' });
  if (!['practice', 'volunteer'].includes(value.achievementKind) && value.startedOn !== null) ctx.addIssue({ code: 'custom', path: ['startedOn'], message: '仅实践和志愿服务可以记录开始日期' });
  if (value.startedOn && value.startedOn > value.achievedOn) ctx.addIssue({ code: 'custom', path: ['startedOn'], message: '开始日期不能晚于结束 / 取得日期' });
  if (value.achievementKind !== 'certificate' && value.validUntil !== null) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: '仅资格证书可以记录有效期' });
  if (value.validUntil && value.validUntil < value.achievedOn) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: '证书有效期不能早于取得日期' });
  if (!['certificate', 'academic'].includes(value.achievementKind) && value.referenceCode) ctx.addIssue({ code: 'custom', path: ['referenceCode'], message: '编号仅用于证书或学术成果' });
}
export const achievementCreateSchema = z.preprocess(achievementDefaults, z.object(achievementFields).strict().superRefine(checkAchievement));
export const achievementPatchSchema = z.preprocess(achievementDefaults, z.object({ ...achievementFields, expectedVersion: z.number().int().positive() }).strict().superRefine(checkAchievement));
export type AchievementInput = z.infer<typeof achievementCreateSchema>;
export type AchievementPatch = z.infer<typeof achievementPatchSchema>;
export interface PersonalAchievement extends ResourceEntity, AchievementInput {}
export const resourceFolderCreateSchema = z.object({ name: z.string().trim().min(1, '请填写文件夹名称').max(60).refine(value => !/[\\/\u0000-\u001f]/.test(value), '文件夹名称不能包含路径分隔符'), parentId: resourceIdSchema.nullable().default(null) }).strict();
export const resourceFolderPatchSchema = resourceFolderCreateSchema.extend({ expectedVersion: z.number().int().positive() }).strict();
export type ResourceFolderInput = z.infer<typeof resourceFolderCreateSchema>;
export interface ResourceFolder extends ResourceEntity, ResourceFolderInput { fileCount: number }
export const resourceFilterSchema = z.object({
  kind: z.enum(['file', 'link', 'all']).default('file'), folderId: z.union([resourceIdSchema, z.literal('root')]).optional(),
  q: z.string().trim().max(100).default(''), category: z.string().trim().min(1).max(40).optional(), tag: z.string().trim().min(1).max(20).optional(),
  fileType: z.string().trim().toLowerCase().min(1).max(16).optional(), limit: z.coerce.number().int().min(1).max(100).default(24), cursor: z.string().min(1).max(2048).optional(),
}).strict().refine(value => !value.folderId || value.kind === 'file', '文件夹筛选只适用于我的资料');
export const achievementFilterSchema = z.object({ q: z.string().trim().max(100).default(''), category: z.string().trim().min(1).max(40).optional(),
  tag: z.string().trim().min(1).max(20).optional(), limit: z.coerce.number().int().min(1).max(100).default(24), cursor: z.string().min(1).max(2048).optional() }).strict();
export type ResourceFilter = z.infer<typeof resourceFilterSchema>;
export type AchievementFilter = z.infer<typeof achievementFilterSchema>;
export interface ResourcePageData<T> { items: T[]; nextCursor: string | null; hasMore: boolean }
export interface ResourceWorkspace {
  folders: ResourceFolder[]; fileCount: number; linkCount: number; achievementCount: number; volunteerMinutes: number;
  categories: { file: string[]; link: string[]; achievement: string[] }; tags: string[]; fileTypes: string[];
  tagsByKind: { file: string[]; link: string[]; achievement: string[] };
  achievementCategories: Array<{ name: string; achievementKind: AchievementKind }>;
  localDirectories: string[];
}
export const resourceImageUploadSchema = z.object({ filename: z.string().trim().min(1).max(255), mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  sizeBytes: z.number().int().positive().max(RESOURCE_MAX_IMAGE_BYTES), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export type ResourceImageUploadInput = z.infer<typeof resourceImageUploadSchema>;
export interface ResourceImageUpload extends ResourceEntity {
  state: 'reserved' | 'uploaded' | 'ready' | 'consumed' | 'expired'; sizeBytes: number; sha256: string; expiresAt: string; contentUrl: string; maxBytes: number;
}
export interface ResourceImage { id: string; ownerUserId: string; createdAt: string; filename: string; mimeType: 'image/webp'; sizeBytes: number; width: number; height: number }
const entityFields = { id: resourceIdSchema, ownerUserId: resourceIdSchema, version: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime() };
export const personalResourceSchema = z.discriminatedUnion('kind', [z.object({ ...fileFields, ...entityFields }).strict(), z.object({ ...linkFields, ...entityFields }).strict()]);
export const personalAchievementSchema = z.preprocess(achievementDefaults, z.object({ ...achievementFields, ...entityFields }).strict().superRefine(checkAchievement));
export const resourceFolderSchema = z.object({ ...resourceFolderCreateSchema.shape, ...entityFields, fileCount: z.number().int().min(0) }).strict();
export const resourceWorkspaceSchema = z.object({ folders: z.array(resourceFolderSchema).max(300), fileCount: z.number().int().min(0), linkCount: z.number().int().min(0), achievementCount: z.number().int().min(0), volunteerMinutes: z.number().int().min(0),
  categories: z.object({ file: z.array(z.string()), link: z.array(z.string()), achievement: z.array(z.string()).default([]) }).strict(), tags: z.array(z.string()), fileTypes: z.array(z.string()),
  tagsByKind: z.object({ file: z.array(z.string()), link: z.array(z.string()), achievement: z.array(z.string()) }).strict().default({ file: [], link: [], achievement: [] }),
  achievementCategories: z.array(z.object({ name: z.string(), achievementKind: z.enum(ACHIEVEMENT_KINDS) }).strict()).default([]), localDirectories: z.array(z.string()).max(20).default([]),
}).strict();
export function resourcePageSchema<T extends z.ZodTypeAny>(item: T) { return z.object({ items: z.array(item).max(100), nextCursor: z.string().nullable(), hasMore: z.boolean() }).strict(); }
export function parseVolunteerHours(text: string): number | null {
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text.trim())) return null;
  const minutes = Number(text) * 60;
  return Number.isFinite(minutes) && Math.abs(minutes - Math.round(minutes)) < 0.000001 && minutes <= 600000 ? Math.round(minutes) : null;
}
export function formatVolunteerHours(minutes: number): string { return String(Math.round(minutes / 60 * 100) / 100); }

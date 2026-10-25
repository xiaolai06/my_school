import { z, RESOURCE_MAX_IMAGE_BYTES, personalResourceSchema, personalAchievementSchema, resourceFolderSchema, resourceWorkspaceSchema, resourcePageSchema, type ResourceImageUpload } from '@orulink/shared';
import { apiRequest } from '@/lib/http';

export const archiveKey = () => `archive_${crypto.randomUUID()}`;
const parse = <T>(schema: z.ZodType<T, any, any>, data: unknown): T => { const result = schema.safeParse(data); if (!result.success) throw new Error('资料接口返回格式不符合约定，请刷新后重试'); return result.data; };
export async function archiveRead<T>(path: string, schema: z.ZodType<T, any, any>, signal?: AbortSignal): Promise<T> {
  return parse(schema, await apiRequest<unknown>(`/api/v1/${path}`, { signal: signal ?? AbortSignal.timeout(15000) }));
}
export const archiveApi = {
  workspace: (signal?: AbortSignal) => archiveRead('resource-workspace', resourceWorkspaceSchema, signal),
  resources: (query: URLSearchParams, signal?: AbortSignal) => archiveRead(`resources?${query}`, resourcePageSchema(personalResourceSchema), signal),
  achievements: (query: URLSearchParams, signal?: AbortSignal) => archiveRead(`achievements?${query}`, resourcePageSchema(personalAchievementSchema), signal),
  resource: (id: string, signal?: AbortSignal) => archiveRead(`resources/${id}`, personalResourceSchema, signal),
  achievement: (id: string, signal?: AbortSignal) => archiveRead(`achievements/${id}`, personalAchievementSchema, signal),
  image: (id: string, signal?: AbortSignal) => apiRequest<Blob>(`/api/v1/resource-images/${id}/content`, { binary: true, signal: signal ?? AbortSignal.timeout(15000) }),
};
export async function archiveWrite(path: string, body: unknown, method: 'POST' | 'PATCH' | 'DELETE', key: string, signal?: AbortSignal): Promise<unknown> {
  const result = await apiRequest<unknown>(`/api/v1/${path}`, { method, body, headers: { 'Idempotency-Key': key }, signal: signal ?? AbortSignal.timeout(15000) });
  if (method === 'DELETE') return parse(z.object({ id: z.string(), deleted: z.literal(true), version: z.number().int().positive() }).strict(), result);
  if (path.startsWith('resource-folders')) return parse(resourceFolderSchema, result);
  if (path.startsWith('achievements')) return parse(personalAchievementSchema, result);
  return parse(personalResourceSchema, result);
}
const uploadSchema = z.object({ id: z.string(), ownerUserId: z.string(), version: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime(), state: z.enum(['reserved', 'uploaded', 'ready', 'consumed', 'expired']), sizeBytes: z.number().int().positive(), sha256: z.string(), expiresAt: z.string().datetime(), contentUrl: z.string(), maxBytes: z.literal(RESOURCE_MAX_IMAGE_BYTES) }).strict();
export interface ArchiveImageTask { file: File; reserveKey: string; ticket?: ResourceImageUpload; hash?: string; completeKey: string }
/** Retry retains the ticket, binary hash and logical keys. Original document files never enter this function. */
export async function uploadArchiveImage(task: ArchiveImageTask, signal: AbortSignal): Promise<string> {
  const { file } = task;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > RESOURCE_MAX_IMAGE_BYTES) throw new Error('展示图片仅支持 JPEG、PNG、WebP，每张不超过 8 MB');
  task.hash ??= Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), n => n.toString(16).padStart(2, '0')).join(''); signal.throwIfAborted();
  if (!task.ticket) task.ticket = parse(uploadSchema, await apiRequest<unknown>('/api/v1/resource-image-uploads', { method: 'POST', body: { filename: file.name, mimeType: file.type, sizeBytes: file.size, sha256: task.hash }, headers: { 'Idempotency-Key': task.reserveKey }, signal }));
  let current = parse(uploadSchema, await apiRequest<unknown>(`/api/v1/resource-image-uploads/${task.ticket.id}`, { signal }));
  if (current.state === 'expired') throw new Error('这张展示图片的上传已过期，请移除后重新选择');
  if (current.state === 'reserved') current = parse(uploadSchema, await apiRequest<unknown>(task.ticket.contentUrl, { method: 'PUT', uploadBody: file, headers: { 'X-Content-Sha256': task.hash }, signal }));
  if (current.state === 'uploaded') current = parse(uploadSchema, await apiRequest<unknown>(`/api/v1/resource-image-uploads/${task.ticket.id}/complete`, { method: 'POST', body: { expectedVersion: current.version }, headers: { 'Idempotency-Key': task.completeKey }, signal }));
  if (!['ready', 'consumed'].includes(current.state)) throw new Error('展示图片尚未准备完成');
  return current.id;
}

import type { AcademicPage, AcademicSnapshot, CourseOccurrence, AcademicPerson } from '@orulink/shared';
import { apiRequest } from '@/lib/http';
export async function academicList<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = []; let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const separator = path.includes('?') ? '&' : '?';
    const data: AcademicPage<T> = await apiRequest(path + separator + new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) }), { signal });
    items.push(...data.items);
    if (!data.hasMore) return items;
    if (!data.nextCursor || data.nextCursor === cursor) throw new Error('服务端分页游标无效，请重试');
    cursor = data.nextCursor;
  }
  throw new Error('数据超过当前页面读取上限，请缩小查询范围');
}
export async function academicSnapshot(signal?: AbortSignal): Promise<AcademicSnapshot> {
  const keys = ['terms','courses','rules','projects','tasks','people','organizations','contacts','invitations'] as const;
  const paths = ['terms','courses','course-rules','projects','tasks','people','organizations','contacts','invitations'];
  const lists = await Promise.all(paths.map(path => academicList(`/api/v1/${path}`, signal)));
  // SAFETY: each list uses its fixed typed endpoint; the server constructs DTOs with shared Zod schemas.
  return Object.fromEntries(keys.map((key, index) => [key, lists[index]])) as unknown as AcademicSnapshot;
}
export const academicWrite = <T,>(path: string, body: unknown, method: 'POST' | 'PATCH' | 'DELETE' = 'POST', key = `academic_${crypto.randomUUID()}`, signal?: AbortSignal) => apiRequest<T>(path, { method, body, headers: { 'Idempotency-Key': key }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
export const academicOccurrences = (from: string, to: string, termId: string, signal?: AbortSignal) => academicList<CourseOccurrence>(`/api/v1/course-occurrences?${new URLSearchParams({ from, to, ...(termId ? { termId } : {}) })}`, signal);
export const projectPeople = (id: string, signal?: AbortSignal) => academicList<AcademicPerson>(`/api/v1/projects/${encodeURIComponent(id)}/members`, signal);

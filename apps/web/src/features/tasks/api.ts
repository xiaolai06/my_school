import type { AcademicMembership, TaskReminder, OrganizationActivity } from '@orulink/shared';
import { academicSnapshot, academicList } from '@/features/academics/api';
import { apiRequest } from '@/lib/http';
export async function taskSnapshot(signal:AbortSignal, userId:string) {
  const [data, reminderPage] = await Promise.all([academicSnapshot(signal),apiRequest<{items:TaskReminder[]}>('/api/v1/task-reminders',{signal})]);
  const memberships = await Promise.all(data.organizations.map(org => academicList<AcademicMembership>(`/api/v1/organizations/${encodeURIComponent(org.id)}/members`,signal)));
  const managers = new Set(memberships.flat().filter(member => member.userId===userId && member.state==='active' && member.role!=='member').map(member => member.organizationId));
  return {data, reminders:reminderPage.items, managers};
}
export const taskActivities = (org:string,signal:AbortSignal) => academicList<OrganizationActivity>(`/api/v1/organizations/${encodeURIComponent(org)}/activities`,signal);
export const reminderWrite = (id:string,body:unknown,key:string,ack=false,signal?:AbortSignal) => apiRequest<TaskReminder>(`/api/v1/tasks/${encodeURIComponent(id)}/reminder${ack ? '/ack' : ''}`,{method:ack ? 'POST':'PUT',body,headers:{'Idempotency-Key':key},signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)});

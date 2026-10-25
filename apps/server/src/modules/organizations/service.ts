import { readFileSync } from 'node:fs';
import { z, organizationDto, organizationPatch, membershipDto, invitationDto, invitationCreate, organizationInviteByIdentifier, organizationMemberPatch, organizationTransfer, organizationActivityCreate, organizationActivityPatch, organizationActivityDto, organizationActivitySummaryDto, organizationRegistrationDto, organizationAnnouncementCreate, organizationAnnouncementPatch, organizationAnnouncementDto, organizationReminderCreate, organizationReminderDto, organizationReminderNoticeDto, organizationImageUploadDto, organizationApplicationDto, organizationJoinCodeDto, taskDto, type AcademicOrganization, type AcademicMembership, type AcademicInvitation, type OrganizationActivity, type OrganizationRegistration, type OrganizationAnnouncement, type OrganizationReminder, type OrganizationReminderNotice, type Task, type Project } from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { AcademicService, AcademicError, type AcademicActor } from '../academics/service.js';
import { academicDigest, academicId, academicNow, parseAcademicJson } from '../academics/repository.js';
import { OrganizationImages } from './media.js';
import { OrganizationJoining } from './joining.js';
const stamp = (kind: string) => { const now = academicNow(); return { id: academicId(kind), version: 1, createdAt: now, updatedAt: now }; };
const missing = (): never => { throw new AcademicError('NOT_FOUND', '记录不存在或没有访问权限', 404); };
const invalid = (message: string): never => { throw new AcademicError('VALIDATION_FAILED', message); };
const forbidden = (message = '没有此操作的管理权限'): never => { throw new AcademicError('FORBIDDEN', message, 403); };
const busy = (message: string): never => { throw new AcademicError('RESOURCE_BUSY', message, 409); };
const deleted = z.object({ id: z.string(), version: z.number().int().positive(), deleted: z.literal(true) }).strict();
const resultSchema = z.union([organizationDto, membershipDto, invitationDto, organizationActivityDto, organizationAnnouncementDto, organizationRegistrationDto, organizationReminderDto, organizationReminderNoticeDto, organizationImageUploadDto, organizationApplicationDto, organizationJoinCodeDto, deleted]);
type Mutation = z.infer<typeof resultSchema>;
type ContentTable = 'organization_activities' | 'organization_announcements';

/** Uses the existing Academic Organization/Membership/Task identities, not a second business database. */
export class OrganizationService {
  readonly academic: AcademicService;
  readonly images: OrganizationImages;
  readonly joining: OrganizationJoining;
  constructor(readonly db: DatabaseAccess = defaultDatabase, academic?: AcademicService) {
    this.academic = academic ?? new AcademicService(db);
    db.withTransaction(() => {
      db.getDb().exec(readFileSync(new URL('../../db/organizations.sql', import.meta.url), 'utf8'));
      db.execute('INSERT OR IGNORE INTO schema_migrations VALUES (?,?)', 'organizations-1', academicNow());
      db.execute('INSERT OR IGNORE INTO schema_migrations VALUES (?,?)', 'organizations-brand-2', academicNow());
    });
    this.images = new OrganizationImages(db, (org,user)=>this.member(org,user), (org,user,ownerOnly)=>this.manager(org,user,ownerOnly), (kind,id,org,user)=>kind==='activity'?this.activity(org,id,user):this.organization(org,user));
    this.joining = new OrganizationJoining(db,this.academic,(org,user)=>this.manager(org,user),(org,user)=>this.manager(org,user,true));
  }
  actor(header: string | undefined) { return this.academic.actor(header); }
  organization(org: string, user: string): AcademicOrganization { return this.academic.get('organization', org, user); }
  member(org: string, user: string): AcademicMembership { this.organization(org, user); return this.academic.member(user, org) ?? missing(); }
  manager(org: string, user: string, ownerOnly = false): AcademicMembership {
    const member = this.member(org, user);
    if (ownerOnly ? member.role !== 'owner' : member.role === 'member') forbidden();
    return member;
  }
  write(actor: AcademicActor, operation: string, target: string, input: Record<string, unknown>, key: string, guard: () => unknown, run: () => unknown): Mutation {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) invalid('写操作需要有效的 Idempotency-Key');
    return this.db.withTransaction(() => {
      this.academic.authorize(actor); guard();
      const hash = academicDigest(input);
      const row = this.db.queryOne<{ digest: string; response: string }>('SELECT digest,response FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?', actor.userId, `org.${operation}`, target, key);
      if (row) {
        if (hash !== row.digest) throw new AcademicError('IDEMPOTENCY_CONFLICT', '相同请求标识不能提交不同内容', 409);
        const result = resultSchema.parse(parseAcademicJson(row.response));
        if (operation === 'organization.create') this.member(result.id, actor.userId);
        if (operation === 'membership.leave') { const current = this.leaveReplayGuard(target, actor.userId); if (current.state === 'active') this.version(current, Number(input.expectedVersion)); }
        return result;
      }
      const result = resultSchema.parse(run());
      this.db.execute('INSERT INTO academic_idempotency VALUES (?,?,?,?,?,?,?)', actor.userId, `org.${operation}`, target, key, hash, JSON.stringify(result), academicNow());
      return result;
    });
  }
  version(current: { version: number }, expected: number) { if (current.version !== expected) throw new AcademicError('VERSION_CONFLICT', '记录已被更新，请关闭表单刷新后核对草稿再重试', 409); }
  event(org: string, kind: string, id: string, version: number, additional: string[] = []) { this.academic.repo.event([...this.academic.members(org, this.organizationOwner(org)).map(member => member.userId), ...additional], kind, id, version); }
  private organizationOwner(org: string): string { const row = this.academic.repo.row('organization', org); return row?.owner_user_id ?? missing(); }
  page<T>(items: T[], user: string, operation: string, query: Record<string, unknown>, org?: string) { return this.academic.page(items, user, `${operation}:${org ? this.member(org, user).version : ''}`, query); }
  workspace(org:string,user:string) {
    return this.db.withTransaction(()=>{const organization=this.organization(org,user),member=this.member(org,user),manager=member.role!=='member';const data={terms:[],courses:[],rules:[],contacts:[],invitations:[],organizations:[organization],tasks:this.academic.list('task',user,{organizationId:org}) as Task[],projects:this.academic.visibleProjects(user).filter((project:Project)=>project.scope.organizationId===org),people:this.academic.people(user).filter(person=>person.organizationIds.includes(org))};return{organization,members:this.members(org,user),activities:this.activitySummaries(org,user),announcements:this.announcements(org,user),inbox:this.inbox(org,user),reminders:this.reminders(user,org),applications:manager?this.joining.list(user,org):[],invitations:manager?this.invitations(user,org):[],data};});
  }
  organizations(user: string) { return this.academic.list('organization', user, {}) as AcademicOrganization[]; }
  private brandRefs(value: AcademicOrganization) { return [...(value.logoMediaId?[{id:value.logoMediaId,purpose:'logo' as const}]:[]),...(value.coverMediaId?[{id:value.coverMediaId,purpose:'cover' as const}]:[]),...value.galleryMediaIds.map(id=>({id,purpose:'gallery' as const}))]; }
  private checkBrand(value: AcademicOrganization, user: string, org: string|null) { if(value.logoKind==='image'&&!value.logoMediaId) invalid('上传 Logo 后才能选择图片标识');for(const ref of this.brandRefs(value))this.images.check(user,org,ref.id,ref.purpose); }
  createOrganization(user: string, input: Record<string, unknown>) { const body=this.academic.normalize('organization',input),candidate=organizationDto.parse({...body,...stamp('organization'),ownerUserId:user});this.checkBrand(candidate,user,null);const value=organizationDto.parse(this.academic.create('organization',user,body));this.images.replace(user,value.id,'organization',value.id,this.brandRefs(value));return value; }
  updateOrganization(org: string, user: string, input: unknown) {
    this.manager(org, user, true); const body = organizationPatch.parse(input), current = this.organization(org, user), row = this.academic.repo.row('organization', org)!;
    this.version(current, body.expectedVersion); const { expectedVersion: _, ...fields } = body;
    const result = organizationDto.parse({ ...current, ...fields, version: current.version + 1, updatedAt: academicNow() });
    this.checkBrand(result,user,org);
    if (!this.academic.repo.update(row, result)) this.version(current, -1);
    this.images.replace(user,org,'organization',org,this.brandRefs(result));
    if(result.joinMode!=='approval')this.db.execute('UPDATE organization_join_codes SET revoked_at=? WHERE organization_id=? AND revoked_at IS NULL',academicNow(),org);
    this.event(org, 'organization', org, result.version); return result;
  }
  members(org: string, user: string) { return this.academic.members(org, user); }
  membership(org: string, id: string, user: string): AcademicMembership {
    return this.members(org, user).find(value => value.id === id) ?? missing();
  }
  private saveMember(current: AcademicMembership, fields: Partial<AcademicMembership>): AcademicMembership {
    const value = membershipDto.parse({ ...current, ...fields, version: current.version + 1, updatedAt: academicNow() });
    if (this.db.execute("UPDATE academic_memberships SET dto=? WHERE organization_id=? AND user_id=? AND json_extract(dto,'$.version')=?", JSON.stringify(value), current.organizationId, current.userId, current.version) !== 1) this.version(current, -1);
    return value;
  }
  updateMember(org: string, id: string, user: string, input: unknown) {
    const body = organizationMemberPatch.parse(input), actor = this.member(org, user), target = this.membership(org, id, user);
    // Self may edit a display job title, but never self-grant a permission role.
    if (body.role !== undefined && (actor.role !== 'owner' || target.role === 'owner')) forbidden('只有负责人能调整非负责人管理权限');
    if (target.userId !== user && (actor.role === 'member' || actor.role === 'manager' && target.role !== 'member')) forbidden();
    this.version(target, body.expectedVersion); const { expectedVersion: _, ...fields } = body;
    const value = this.saveMember(target, fields); this.event(org, 'membership', value.id, value.version); return value;
  }
  transfer(org: string, user: string, input: unknown) {
    const body = organizationTransfer.parse(input), owner = this.manager(org, user, true), current = this.organization(org, user), target = this.membership(org, body.newOwnerMembershipId, user);
    this.version(current, body.expectedVersion);
    if (target.userId === user || !this.academic.member(target.userId, org)) invalid('请选择另一个有效成员作为新负责人');
    this.saveMember(owner, { role: 'manager' }); this.saveMember(target, { role: 'owner' });
    const value = organizationDto.parse({ ...current, ownerUserId: target.userId, version: current.version + 1, updatedAt: academicNow() });
    if (this.db.execute('UPDATE academic_records SET owner_user_id=?,version=?,dto=? WHERE id=? AND version=? AND deleted_at IS NULL', target.userId, value.version, JSON.stringify(value), org, current.version) !== 1) this.version(current, -1);
    this.event(org, 'organization', org, value.version); return value;
  }
  private detach(target: AcademicMembership, state: 'left' | 'removed') {
    const value = this.saveMember(target, { state });
    // Keep historical completed work; active work becomes explicitly unassigned, never auto-completed.
    for (const row of this.academic.repo.rows('task', 'organization_id=?', target.organizationId)) {
      const task = taskDto.parse(parseAcademicJson(row.dto));
      if (task.assigneeId === target.userId && !['done', 'cancelled'].includes(task.status)) {
        task.assigneeId = null; task.version++; task.updatedAt = academicNow(); this.academic.repo.update(row, task);
        this.event(target.organizationId, 'task', task.id, task.version, [target.userId]);
      }
    }
    for (const row of this.db.getDb().prepare('SELECT r.dto FROM organization_registrations r JOIN organization_activities a ON a.id=r.activity_id WHERE a.organization_id=? AND r.user_id=?').all(target.organizationId, target.userId)) {
      const registration = organizationRegistrationDto.parse(parseAcademicJson(String(row.dto)));
      if (registration.state === 'registered') this.saveRegistration(registration, 'cancelled');
    }
    for (const row of this.academic.repo.rows('invitation', 'organization_id=?', target.organizationId)) {
      const invitation = invitationDto.parse(parseAcademicJson(row.dto));
      if (invitation.state === 'pending' && (row.owner_user_id === target.userId || invitation.targetUserId === target.userId)) { const revoked = invitationDto.parse({ ...invitation, state: 'revoked', version: invitation.version + 1, updatedAt: academicNow() }); this.academic.repo.update(row, revoked); }
    }
    for (const row of this.db.getDb().prepare('SELECT dto FROM organization_reminders WHERE organization_id=? AND owner_user_id=?').all(target.organizationId, target.userId)) this.cancelReminderRecord(organizationReminderDto.parse(parseAcademicJson(String(row.dto))));
    this.event(target.organizationId, 'membership', value.id, value.version, [target.userId]);
    return { id: value.id, deleted: true as const, version: value.version };
  }
  leave(org: string, user: string, expected: number) {
    const member = this.member(org, user); if (member.role === 'owner') busy('负责人不能直接退出，请先移交负责人或解散组织');
    this.version(member, expected); return this.detach(member, 'left');
  }
  removeMember(org: string, id: string, user: string, expected: number) {
    const actor = this.manager(org, user), target = this.membership(org, id, user);
    if (target.role === 'owner' || target.userId === user || actor.role === 'manager' && target.role !== 'member') forbidden('不能移除负责人、自己或同级管理员');
    this.version(target, expected); return this.detach(target, 'removed');
  }
  leaveReplayGuard(org: string, user: string) {
    const row = this.db.queryOne<{ dto: string }>('SELECT dto FROM academic_memberships WHERE organization_id=? AND user_id=?', org, user);
    if (!row) return missing(); return membershipDto.parse(parseAcademicJson(row.dto));
  }
  deleteOrganization(org: string, user: string, expected: number) {
    this.manager(org, user, true); const current = this.organization(org, user); this.version(current, expected);
    if (this.members(org, user).some(member => member.userId !== user)) busy('请先移交负责人，或明确移除其他成员再解散');
    if (this.academic.repo.rows('task', 'organization_id=?', org).some(row => !['done','cancelled'].includes(taskDto.parse(parseAcademicJson(row.dto)).status))) busy('请先完成或取消未结束的组织任务');
    if (this.activities(org, user).some(activity => ['draft','published'].includes(activity.status) && activity.time.endsAt > academicNow())) busy('请先取消未结束活动');
    this.academic.repo.event([user], 'organization', org, current.version + 1, 'deleted');
    this.images.clearOrganization(org);this.db.execute('UPDATE organization_join_codes SET revoked_at=? WHERE organization_id=? AND revoked_at IS NULL',academicNow(),org);
    this.saveMember(this.member(org, user), { state: 'left' }); this.academic.repo.remove(this.academic.repo.row('organization', org)!);
    return { id: org, deleted: true as const, version: current.version + 1 };
  }
  invite(org: string, user: string, input: unknown, byIdentifier = false) {
    const actor = this.manager(org, user); let body: z.infer<typeof invitationCreate>;
    if (byIdentifier) {
      const fields = organizationInviteByIdentifier.parse(input), identifier = fields.identifier.toLowerCase();
      const target = this.db.queryOne<{ id: string }>("SELECT id FROM users WHERE (student_no=? OR email=?) AND status='active'", identifier, identifier);
      if (!target) return invalid('无法发送邀请，请核对完整学号或邮箱');
      body = invitationCreate.parse({ targetUserId: target.id, role: fields.role, jobTitle: fields.jobTitle });
    } else body = invitationCreate.parse(input);
    if (actor.role !== 'owner' && body.role === 'manager') forbidden();
    return this.academic.create('invitation', user, body, org);
  }
  invitations(user: string, org?: string): AcademicInvitation[] {
    if (org) this.manager(org, user);
    const rows = this.academic.repo.rows('invitation', org ? 'organization_id=?' : 'target_user_id=?', org ?? user);
    return rows.map(row => { const value = invitationDto.parse(parseAcademicJson(row.dto)); return { ...value, state: value.state === 'pending' ? !this.academic.repo.row('organization', value.organizationId) ? 'revoked' as const : value.expiresAt <= academicNow() ? 'expired' as const : value.state : value.state }; });
  }
  invitationGuard(id: string, user: string, revoke = false) {
    const value = this.academic.get<AcademicInvitation>('invitation', id, user);
    if (revoke) this.manager(value.organizationId, user); else if (value.targetUserId !== user) missing();
    return value;
  }
  respondInvitation(id: string, user: string, expected: number, action: 'accept' | 'decline' | 'revoke') {
    const value = this.invitationGuard(id, user, action === 'revoke'); this.version(value, expected);
    if (value.state !== 'pending' || value.expiresAt <= academicNow() || !this.academic.repo.row('organization', value.organizationId)) invalid('邀请已失效');
    if (action === 'accept') { this.academic.acceptInvitation(id, user, expected); this.event(value.organizationId, 'membership', id, 1, [user]); return this.academic.get<AcademicInvitation>('invitation', id, user); }
    const updated = invitationDto.parse({ ...value, state: action === 'decline' ? 'declined' : 'revoked', version: value.version + 1, updatedAt: academicNow() });
    this.academic.repo.update(this.academic.repo.row('invitation', id)!, updated); this.academic.repo.event([value.targetUserId], 'invitation', id, updated.version); return updated;
  }
  private bounded<T>(items: T[]): T[] { if (items.length > 10000) invalid('此组织数据超过当前读取上限，请缩小范围；不会显示截断统计'); return items; }
  private content<T>(table: ContentTable, schema: z.ZodType<T, z.ZodTypeDef, any>, id: string, org: string, user: string): T {
    // SAFETY: table is a closed internal ContentTable union; IDs and scopes are bound parameters.
    this.member(org, user); const row = this.db.queryOne<{ dto: string }>(table === 'organization_activities' ? 'SELECT dto FROM organization_activities WHERE id=? AND organization_id=? AND deleted_at IS NULL' : 'SELECT dto FROM organization_announcements WHERE id=? AND organization_id=? AND deleted_at IS NULL', id, org);
    return row ? schema.parse(parseAcademicJson(row.dto)) : missing();
  }
  private saveContent(table: ContentTable, current: OrganizationActivity | OrganizationAnnouncement, value: OrganizationActivity | OrganizationAnnouncement) {
    const sql = table === 'organization_activities' ? 'UPDATE organization_activities SET version=?,dto=? WHERE id=? AND organization_id=? AND version=? AND deleted_at IS NULL' : 'UPDATE organization_announcements SET version=?,dto=? WHERE id=? AND organization_id=? AND version=? AND deleted_at IS NULL';
    if (this.db.execute(sql, value.version, JSON.stringify(value), current.id, current.organizationId, current.version) !== 1) this.version(current, -1);
  }
  activity(org: string, id: string, user: string): OrganizationActivity {
    const value = this.content('organization_activities', organizationActivityDto, id, org, user);
    if (value.status === 'draft' && this.member(org, user).role === 'member') missing(); return value;
  }
  activityById(id: string, user: string) { const row = this.db.queryOne<{ organization_id: string }>('SELECT organization_id FROM organization_activities WHERE id=? AND deleted_at IS NULL', id); return row ? this.activity(row.organization_id, id, user) : missing(); }
  activities(org: string, user: string): OrganizationActivity[] {
    const member = this.member(org, user);
    return this.bounded(this.db.getDb().prepare('SELECT dto FROM organization_activities WHERE organization_id=? AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 10001').all(org)).map(row => organizationActivityDto.parse(parseAcademicJson(String(row.dto)))).filter(value => member.role !== 'member' || value.status !== 'draft');
  }
  private checkActivity(value: OrganizationActivity) {
    try { new Intl.DateTimeFormat('en', { timeZone: value.time.timezone }); } catch { invalid('活动时区无效'); }
    if (value.time.startsAt >= value.time.endsAt) invalid('活动结束时间须晚于开始');
    if (value.registrationOpensAt && value.registrationClosesAt && value.registrationOpensAt >= value.registrationClosesAt) invalid('报名开放须早于截止');
    if (value.registrationClosesAt && value.registrationClosesAt > value.time.startsAt || value.registrationOpensAt && value.registrationOpensAt >= value.time.startsAt) invalid('报名窗口不能晚于活动开始');
  }
  createActivity(org: string, user: string, input: unknown) {
    this.manager(org, user); const value = organizationActivityDto.parse({ ...organizationActivityCreate.parse(input), ...stamp('activity'), organizationId: org }); this.checkActivity(value);
    if (value.status === 'published' && value.time.endsAt <= academicNow()) invalid('不能发布已结束的活动');
    if(value.coverMediaId)this.images.check(user,org,value.coverMediaId,'activity');
    this.db.execute('INSERT INTO organization_activities(id,organization_id,version,created_at,dto) VALUES (?,?,?,?,?)', value.id, org, value.version, value.createdAt, JSON.stringify(value)); this.images.replace(user,org,'activity',value.id,value.coverMediaId?[{id:value.coverMediaId,purpose:'activity'}]:[]);this.event(org, 'activity', value.id, value.version); return value;
  }
  updateActivity(org: string, id: string, user: string, input: unknown) {
    this.manager(org, user); const body = organizationActivityPatch.parse(input), current = this.activity(org, id, user); this.version(current, body.expectedVersion);
    const { expectedVersion: _, ...fields } = body; const value = organizationActivityDto.parse({ ...current, ...fields, version: current.version + 1, updatedAt: academicNow() }); this.checkActivity(value);
    if (['completed','cancelled'].includes(current.status) && value.status !== current.status) invalid('已结束或取消的活动不可重新开放，请新建活动');
    if (value.status === 'completed' && value.time.endsAt > academicNow()) invalid('活动结束时间未到，不能标记结束');
    const timeChanged = value.time.startsAt !== current.time.startsAt || value.time.endsAt !== current.time.endsAt;
    // Existing published events remain editable after their end; only publishing
    // or rescheduling an ended event is rejected here.
    if (value.status === 'published' && value.time.endsAt <= academicNow() && (current.status !== 'published' || timeChanged)) invalid('不能发布已结束的活动');
    if (value.capacity !== null && value.capacity < this.registrationCount(id)) busy('名额不能少于当前有效报名人数');
    if (this.registrationCount(id) && (timeChanged || value.status === 'draft')) busy('已有报名不能静默改期或撤回草稿，请取消并重新发布新活动');
    if(value.coverMediaId)this.images.check(user,org,value.coverMediaId,'activity');
    this.saveContent('organization_activities', current, value);this.images.replace(user,org,'activity',value.id,value.coverMediaId?[{id:value.coverMediaId,purpose:'activity'}]:[]);
    if (value.status === 'cancelled') for (const row of this.db.getDb().prepare('SELECT dto FROM organization_registrations WHERE activity_id=?').all(id)) { const registration = organizationRegistrationDto.parse(parseAcademicJson(String(row.dto))); if (registration.state === 'registered') this.saveRegistration(registration, 'cancelled'); }
    this.event(org, 'activity', id, value.version); return value;
  }
  deleteActivity(org: string, id: string, user: string, expected: number) {
    this.manager(org, user); const value = this.activity(org, id, user); this.version(value, expected);
    if (value.status === 'published' || this.registrationCount(id)) busy('请先取消已发布或有报名的活动');
    if (this.academic.repo.rows('task', 'organization_id=?', org).some(row => taskDto.parse(parseAcademicJson(row.dto)).activityId === id)) busy('请先处理活动绑定的任务');
    this.images.replace(user,org,'activity',id,[]);
    this.db.execute('UPDATE organization_activities SET deleted_at=?,version=version+1 WHERE id=? AND version=?', academicNow(), id, expected); this.event(org, 'activity', id, expected + 1); return { id, deleted: true as const, version: expected + 1 };
  }
  registrationCount(activity: string): number {
    return this.db.queryOne<{ n: number }>("SELECT count(*) AS n FROM organization_registrations r JOIN organization_activities a ON a.id=r.activity_id JOIN academic_memberships m ON m.organization_id=a.organization_id AND m.user_id=r.user_id JOIN users u ON u.id=r.user_id WHERE r.activity_id=? AND json_extract(r.dto,'$.state')='registered' AND json_extract(m.dto,'$.state')='active' AND u.status='active'", activity)?.n ?? 0;
  }
  myRegistration(activity: string, user: string): OrganizationRegistration | null { this.activityById(activity, user); const row = this.db.queryOne<{ dto: string }>('SELECT dto FROM organization_registrations WHERE activity_id=? AND user_id=?', activity, user); return row ? organizationRegistrationDto.parse(parseAcademicJson(row.dto)) : null; }
  activitySummaries(org: string, user: string) { return this.activities(org, user).map(value => organizationActivitySummaryDto.parse({ ...value, registrationCount: this.registrationCount(value.id), myRegistration: this.myRegistration(value.id, user) })); }
  registrations(activity: string, user: string) { const value = this.activityById(activity, user); this.manager(value.organizationId, user); return this.db.getDb().prepare('SELECT dto FROM organization_registrations WHERE activity_id=? ORDER BY id').all(activity).map(row => organizationRegistrationDto.parse(parseAcademicJson(String(row.dto)))); }
  private saveRegistration(current: OrganizationRegistration, state: 'registered' | 'cancelled') {
    const value = organizationRegistrationDto.parse({ ...current, state, version: current.version + 1, updatedAt: academicNow() });
    if (this.db.execute('UPDATE organization_registrations SET version=?,dto=? WHERE id=? AND version=?', value.version, JSON.stringify(value), current.id, current.version) !== 1) this.version(current, -1);
    return value;
  }
  register(id: string, user: string) {
    const activity = this.activityById(id, user), now = academicNow();
    if (activity.status !== 'published' || now >= activity.time.startsAt || activity.registrationOpensAt && now < activity.registrationOpensAt || activity.registrationClosesAt && now >= activity.registrationClosesAt) invalid('活动尚未开放、报名已截止或活动已开始');
    const old = this.myRegistration(id, user); if (old?.state === 'registered') return old;
    if (activity.capacity !== null && this.registrationCount(id) >= activity.capacity) busy('报名人数已满');
    let value: OrganizationRegistration;
    if (old) value = this.saveRegistration(old, 'registered');
    else { value = organizationRegistrationDto.parse({ ...stamp('registration'), activityId: id, userId: user, state: 'registered' }); this.db.execute('INSERT INTO organization_registrations VALUES (?,?,?,?,?)', value.id, id, user, value.version, JSON.stringify(value)); }
    this.event(activity.organizationId, 'registration', value.id, value.version); return value;
  }
  cancelRegistration(id: string, user: string, expected: number) {
    const current = this.myRegistration(id, user) ?? missing(); this.version(current, expected);
    if (current.state !== 'registered') invalid('当前没有有效报名');
    const value = this.saveRegistration(current, 'cancelled'); this.event(this.activityById(id, user).organizationId, 'registration', value.id, value.version);
    return { id: value.id, version: value.version, deleted: true as const };
  }
  announcements(org: string, user: string) {
    const member = this.member(org, user);
    return this.bounded(this.db.getDb().prepare('SELECT dto FROM organization_announcements WHERE organization_id=? AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 10001').all(org)).map(row => organizationAnnouncementDto.parse(parseAcademicJson(String(row.dto)))).filter(value => member.role !== 'member' || !value.expiresAt || value.expiresAt > academicNow());
  }
  announcement(org: string, id: string, user: string) { const value = this.content('organization_announcements', organizationAnnouncementDto, id, org, user); if (value.expiresAt && value.expiresAt <= academicNow() && this.member(org, user).role === 'member') missing(); return value; }
  createAnnouncement(org: string, user: string, input: unknown) {
    this.manager(org, user); const value = organizationAnnouncementDto.parse({ ...organizationAnnouncementCreate.parse(input), ...stamp('announcement'), organizationId: org, publishedAt: academicNow() });
    if (value.expiresAt && value.expiresAt <= academicNow()) invalid('公告有效期须晚于现在');
    this.db.execute('INSERT INTO organization_announcements(id,organization_id,version,created_at,dto) VALUES (?,?,?,?,?)', value.id, org, value.version, value.createdAt, JSON.stringify(value)); this.event(org, 'announcement', value.id, value.version); return value;
  }
  updateAnnouncement(org: string, id: string, user: string, input: unknown) {
    this.manager(org, user); const current = this.announcement(org, id, user), body = organizationAnnouncementPatch.parse(input); this.version(current, body.expectedVersion);
    const { expectedVersion: _, ...fields } = body; const value = organizationAnnouncementDto.parse({ ...current, ...fields, version: current.version + 1, updatedAt: academicNow() });
    if (value.expiresAt && value.expiresAt <= academicNow()) invalid('公告有效期须晚于现在');
    this.saveContent('organization_announcements', current, value); this.event(org, 'announcement', id, value.version); return value;
  }
  deleteAnnouncement(org: string, id: string, user: string, expected: number) {
    this.manager(org, user); const current = this.announcement(org, id, user); this.version(current, expected);
    this.db.execute('UPDATE organization_announcements SET deleted_at=?,version=version+1 WHERE id=? AND version=?', academicNow(), id, expected); this.event(org, 'announcement', id, expected + 1); return { id, version: expected + 1, deleted: true as const };
  }
  reminderSource(source: OrganizationReminder['source'], user: string) {
    if (source.kind === 'activity') {
      const activity = this.activityById(source.id, user); if (activity.status !== 'published' || activity.time.endsAt <= academicNow()) invalid('活动已经结束或尚未发布');
      return { org: activity.organizationId, title: activity.title, at: activity.time.startsAt, anchor: academicDigest([activity.time, activity.status]) };
    }
    const task = this.academic.get<Task>('task', source.id, user);
    if (task.scope.kind !== 'organization' || ['done','cancelled'].includes(task.status)) invalid('仅支持未结束的组织任务提醒');
    return { org: task.scope.organizationId, title: task.title, at: task.dueAt, anchor: academicDigest([task.dueAt, task.assigneeId, task.activityId]) };
  }
  createReminder(user: string, input: unknown) {
    const fields = organizationReminderCreate.parse(input), source = this.reminderSource(fields.source, user);
    if (fields.triggerAt <= academicNow() || Date.parse(fields.triggerAt) > Date.now() + 366 * 86400000 || source.at && Date.parse(fields.triggerAt) > Date.parse(source.at)) invalid('提醒时间须在未来一年内，且不晚于任务截止或活动开始');
    const existing = this.db.getDb().prepare('SELECT dto FROM organization_reminders WHERE owner_user_id=? AND organization_id=?').all(user, source.org).map(row => organizationReminderDto.parse(parseAcademicJson(String(row.dto))));
    if (existing.some(value => value.state === 'active' && academicDigest(value.source) === academicDigest(fields.source))) busy('已有此事项的提醒，请先取消旧提醒');
    const value = organizationReminderDto.parse({ ...fields, ...stamp('reminder'), ownerUserId: user, state: 'active' });
    this.db.execute('INSERT INTO organization_reminders VALUES (?,?,?,?,?,?)', value.id, user, source.org, source.anchor, value.version, JSON.stringify(value)); return value;
  }
  reminder(id: string, user: string): OrganizationReminder {
    const row = this.db.queryOne<{ dto: string; organization_id: string }>('SELECT dto,organization_id FROM organization_reminders WHERE id=? AND owner_user_id=?', id, user);
    if (!row) return missing(); this.member(row.organization_id, user); return organizationReminderDto.parse(parseAcademicJson(row.dto));
  }
  private cancelReminderRecord(value: OrganizationReminder) {
    if (value.state === 'cancelled') return value;
    const updated = organizationReminderDto.parse({ ...value, state: 'cancelled', version: value.version + 1, updatedAt: academicNow() });
    this.db.execute('UPDATE organization_reminders SET version=?,dto=? WHERE id=? AND version=?', updated.version, JSON.stringify(updated), value.id, value.version); return updated;
  }
  reminders(user: string, org?: string) {
    if (org) this.member(org, user);
    return this.db.getDb().prepare('SELECT dto,organization_id FROM organization_reminders WHERE owner_user_id=?').all(user).filter(row => (!org || row.organization_id === org) && !!this.academic.member(user, String(row.organization_id))).map(row => organizationReminderDto.parse(parseAcademicJson(String(row.dto))));
  }
  cancelReminder(id: string, user: string, expected: number) { const value = this.reminder(id, user); this.version(value, expected); return this.cancelReminderRecord(value); }
  snoozeReminder(id: string, user: string, expected: number, triggerAt: string) {
    return this.db.withTransaction(() => {
      const value = this.reminder(id, user); this.version(value, expected);
      if(value.state !== 'active' || Date.parse(triggerAt) <= Date.now()) throw new AcademicError('VERSION_CONFLICT','提醒已变化',409);
      this.reminderSource(value.source,user);
      const updated=organizationReminderDto.parse({...value,triggerAt,version:value.version+1,updatedAt:academicNow()});
      this.db.execute('UPDATE organization_reminders SET version=?,dto=? WHERE id=? AND version=?',updated.version,JSON.stringify(updated),id,expected);
      for(const row of this.db.getDb().prepare('SELECT dto FROM organization_reminder_notices WHERE reminder_id=? AND owner_user_id=?').all(id,user)){
        const notice=organizationReminderNoticeDto.parse(parseAcademicJson(String(row.dto)));
        const next=organizationReminderNoticeDto.parse({...notice,triggerAt,expiresAt:new Date(Date.parse(triggerAt)+value.validForSeconds*1000).toISOString(),acknowledgedAt:null,version:notice.version+1,updatedAt:academicNow()});
        this.db.execute('UPDATE organization_reminder_notices SET version=?,dto=? WHERE id=? AND owner_user_id=?',next.version,JSON.stringify(next),notice.id,user);
      }
      return updated;
    });
  }
  /** Lazy server materialization: one durable occurrence per one-shot reminder, never browser-clock completion. */
  inbox(org: string, user: string): OrganizationReminderNotice[] {
    return this.db.withTransaction(() => {
      this.member(org, user); const now = academicNow();
      for (const row of this.db.getDb().prepare('SELECT dto,source_anchor FROM organization_reminders WHERE owner_user_id=? AND organization_id=?').all(user, org)) {
        const reminder = organizationReminderDto.parse(parseAcademicJson(String(row.dto))); if (reminder.state !== 'active') continue;
        let source: ReturnType<OrganizationService['reminderSource']>;
        try { source = this.reminderSource(reminder.source, user); } catch { this.cancelReminderRecord(reminder); continue; }
        if (source.anchor !== row.source_anchor || source.org !== org) { this.cancelReminderRecord(reminder); continue; }
        const expiresAt = new Date(Date.parse(reminder.triggerAt) + reminder.validForSeconds * 1000).toISOString();
        if (now > expiresAt) { this.cancelReminderRecord(reminder); continue; }
        if (reminder.triggerAt > now) continue;
        const notice = organizationReminderNoticeDto.parse({ ...stamp('notice'), reminderId: reminder.id, organizationId: org, title: source.title, source: reminder.source, triggerAt: reminder.triggerAt, expiresAt, acknowledgedAt: null });
        this.db.execute('INSERT OR IGNORE INTO organization_reminder_notices VALUES (?,?,?,?,?,?)', notice.id, reminder.id, user, org, notice.version, JSON.stringify(notice));
      }
      return this.db.getDb().prepare('SELECT n.dto,r.dto AS reminder FROM organization_reminder_notices n JOIN organization_reminders r ON r.id=n.reminder_id WHERE n.owner_user_id=? AND n.organization_id=?').all(user, org).filter(row => organizationReminderDto.parse(parseAcademicJson(String(row.reminder))).state === 'active').map(row => organizationReminderNoticeDto.parse(parseAcademicJson(String(row.dto)))).filter(notice => notice.expiresAt >= now);
    });
  }
  acknowledge(org: string, id: string, user: string, expected: number) {
    const value = this.inbox(org, user).find(notice => notice.id === id) ?? missing(); this.version(value, expected);
    const updated = organizationReminderNoticeDto.parse({ ...value, acknowledgedAt: academicNow(), version: value.version + 1, updatedAt: academicNow() });
    this.db.execute('UPDATE organization_reminder_notices SET version=?,dto=? WHERE id=? AND version=? AND owner_user_id=?', updated.version, JSON.stringify(updated), id, expected, user); return updated;
  }
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import { z, termCreate, termPatch, termDto, courseCreate, coursePatch, courseDto, ruleCreate, rulePatch, ruleDto, exceptionCreate, exceptionDto, projectCreate, projectPatch, projectDto, taskCreate, taskPatch, taskDto, organizationCreate, organizationDto, invitationCreate, invitationDto, membershipDto, contactDto, contactCreate, academicDate, academicUtc, academicLocalParts, addAcademicDays, academicWeekday, DAY_MS, taskUrgency, taskInToday, type Term, type Course, type CourseRule, type CourseException, type CourseOccurrence, type Project, type Task, type AcademicPerson, type AcademicMembership, type AcademicPage } from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { config } from '../../env.js';
import { AcademicRepository, academicId, academicNow, academicDigest, parseAcademicJson, type AcademicRow } from './repository.js';

export class AcademicError extends Error {
  constructor(readonly code: string, message: string, readonly status = 422, readonly fields?: Record<string, string>) { super(message); }
}
const fail = (message: string, fields?: Record<string, string>): never => { throw new AcademicError('VALIDATION_FAILED', message, 422, fields); };
const missing = (): never => { throw new AcademicError('NOT_FOUND', '记录不存在或您没有访问权限', 404); };
const busy = (message: string): never => { throw new AcademicError('RESOURCE_BUSY', message, 409); };
export interface AcademicActor { userId: string; sessionId: string }
const creates = { term: termCreate, course: courseCreate, rule: ruleCreate, exception: exceptionCreate, project: projectCreate, task: taskCreate, organization: organizationCreate, invitation: invitationCreate, contact: contactCreate };
const patches = { term: termPatch, course: coursePatch, rule: rulePatch, project: projectPatch, task: taskPatch };
export type AcademicKind = keyof typeof creates;
const contactRecordSchema = contactDto.omit({ person: true });
type ContactRecord = z.infer<typeof contactRecordSchema>;
const deletedDto = z.object({ id:z.string(), deleted:z.literal(true), version:z.number().int().positive() }).strict();
const dtoSchemas = { term:termDto, course:courseDto, rule:ruleDto, exception:exceptionDto, project:projectDto, task:taskDto, organization:organizationDto, invitation:invitationDto, contact:contactRecordSchema };
const mutationResultSchema = z.union([termDto,courseDto,ruleDto,exceptionDto,projectDto,taskDto,organizationDto,invitationDto,contactRecordSchema,contactDto,membershipDto,deletedDto]);
type AcademicMutationResult = z.infer<typeof mutationResultSchema>;
const stamp = (kind: string) => { const time = academicNow(); return { id: academicId(kind), version: 1, createdAt: time, updatedAt: time }; };

export class AcademicService {
  readonly repo: AcademicRepository;
  constructor(readonly db: DatabaseAccess = defaultDatabase) { this.repo = new AcademicRepository(db); }
  actor(header: string | undefined): AcademicActor {
    if (!header?.startsWith('Bearer ')) throw new AcademicError('UNAUTHORIZED', '请先登录', 401);
    const token = verifyAccessToken(header.slice(7));
    if (!token.sessionId) throw new AcademicError('SESSION_REVOKED', '请退出后重新登录以启用业务会话', 401);
    const actor = { userId: token.sub, sessionId: token.sessionId }; this.authorize(actor); return actor;
  }
  authorize(actor: AcademicActor) {
    const row = this.db.queryOne('SELECT s.id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.user_id=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.status=\'active\'', actor.sessionId, actor.userId, academicNow());
    if (!row) throw new AcademicError('SESSION_REVOKED', '登录会话已失效，请重新登录', 401);
  }
  normalize(kind: AcademicKind, input: unknown, update = false): Record<string, unknown> {
    const schema = update ? patches[kind as keyof typeof patches] : creates[kind];
    if (!schema) fail('该类型不支持编辑');
    // SAFETY: every schema in these fixed maps is a strict object schema.
    return schema.parse(input) as Record<string, unknown>;
  }
  organizations(user: string): string[] {
    return this.db.getDb().prepare('SELECT m.organization_id FROM academic_memberships m JOIN academic_records r ON r.id=m.organization_id WHERE m.user_id=? AND r.deleted_at IS NULL AND json_extract(m.dto,\'$.state\')=\'active\'').all(user).map(row => String(row.organization_id));
  }
  member(user: string, organization: string): AcademicMembership | null {
    const row = this.db.queryOne<{ dto: string }>('SELECT dto FROM academic_memberships WHERE organization_id=? AND user_id=?', organization, user);
    const member = row ? membershipDto.parse(parseAcademicJson(row.dto)) : null;
    return member?.state === 'active' && this.repo.row('organization', organization) && this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'", user) ? member : null;
  }
  eligible(owner: string, user: string, organization: string | null = null): boolean {
    if (!this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'", user)) return false;
    if (organization) return !!this.member(owner, organization) && !!this.member(user, organization);
    if (owner === user) return true;
    if (this.repo.rows('contact', '(owner_user_id=? AND target_user_id=?) OR (owner_user_id=? AND target_user_id=?)', owner, user, user, owner).some(row => this.repo.dto<ContactRecord>(row).state === 'accepted')) return true;
    const own = this.organizations(owner); return this.organizations(user).some(id => own.includes(id));
  }
  canProject(user: string, project: Project): boolean {
    if (project.scope.kind === 'organization' && !this.member(user, project.scope.organizationId)) return false;
    return project.ownerUserId === user || (project.scope.kind === 'organization' && (this.manageOrganization(user, project.scope.organizationId) || project.memberIds.includes(user))) || (project.memberIds.includes(user) && this.eligible(project.ownerUserId, user, project.scope.organizationId));
  }
  manageOrganization(user: string, organization: string): boolean { const member = this.member(user, organization); return !!member && member.role !== 'member'; }
  manageTask(task: Task, user: string): boolean { return task.scope.kind === 'organization' ? this.manageOrganization(user, task.scope.organizationId) : task.ownerUserId === user || this.projectOwner(task, user); }
  visibleProjects(user: string): Project[] {
    const rows = this.repo.rows('project', 'owner_user_id=? OR id IN (SELECT project_id FROM academic_project_members WHERE user_id=?)', user, user);
    for (const org of this.organizations(user)) if (this.manageOrganization(user, org)) rows.push(...this.repo.rows('project', 'organization_id=?', org));
    return [...new Map(rows.map(row => [row.id, row])).values()].map(row => this.repo.dto<Project>(row)).filter(project => this.canProject(user, project));
  }
  get<T = Record<string, unknown>>(kind: AcademicKind, id: string, user: string, deleted = false): T {
    const row = this.repo.row(kind, id, deleted); if (!row) return missing();
    let dto: z.infer<(typeof dtoSchemas)[AcademicKind]>;
    try { dto = dtoSchemas[kind].parse(parseAcademicJson(row.dto)); }
    catch { throw new AcademicError('INTERNAL_ERROR','存储记录类型无效，已停止读取',500); }
    if ('ownerUserId' in dto && dto.ownerUserId !== row.owner_user_id) throw new AcademicError('INTERNAL_ERROR','存储归属不一致，已停止读取',500);
    if (kind === 'project') { if (!this.canProject(user, projectDto.parse(dto))) return missing(); }
    else if (kind === 'task') {
      const task = taskDto.parse(dto);
      if (task.projectId) this.get('project', task.projectId, user);
      else if (task.scope.kind === 'organization') { if (!this.member(user, task.scope.organizationId)) return missing(); }
      else if (row.owner_user_id !== user) return missing();
    } else if (kind === 'organization') { if (!this.member(user, id)) return missing(); }
    else if (kind === 'contact') { if (row.owner_user_id !== user && row.target_user_id !== user) return missing(); }
    else if (kind === 'invitation') { if (row.target_user_id !== user && !this.member(user, row.organization_id ?? '')) return missing(); }
    else if (row.owner_user_id !== user) return missing();
    // SAFETY: kind selects the runtime DTO schema above; callers request that kind's corresponding domain type.
    return dto as T;
  }
  mutate(actor: AcademicActor, operation: string, kind: AcademicKind, target: string, input: Record<string, unknown>, key: string, run: () => unknown): AcademicMutationResult {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) fail('写操作需要有效的 Idempotency-Key');
    return this.db.withTransaction(() => {
      this.authorize(actor);
      const digest = academicDigest(input);
      const old = this.db.queryOne<{ digest: string; response: string }>('SELECT digest,response FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?', actor.userId, operation, target, key);
      if (old) {
        if (old.digest !== digest) throw new AcademicError('IDEMPOTENCY_CONFLICT', '相同请求标识不能提交不同内容', 409);
        const response = mutationResultSchema.parse(parseAcademicJson(old.response));
        const replayId = operation.endsWith('.create') ? response.id : target || response.id;
        if (replayId) this.get(kind, replayId, actor.userId, true);
        return response;
      }
      const result = mutationResultSchema.parse(run());
      this.db.execute('INSERT INTO academic_idempotency VALUES (?,?,?,?,?,?,?)', actor.userId, operation, target, key, digest, JSON.stringify(result), academicNow());
      return result;
    });
  }
  version(row: AcademicRow, expected: unknown) { if (row.version !== expected) throw new AcademicError('VERSION_CONFLICT', '记录已经更新，请刷新数据并核对草稿后重试', 409, { expectedVersion: `当前版本为 ${row.version}` }); }
  scope(user: string, scope: { kind: string; organizationId: string | null }) { if (scope.kind === 'organization' && !this.member(user, scope.organizationId ?? '')) return missing(); }
  term(value: Term) {
    const days = (Date.parse(value.endsOn) - Date.parse(value.startsOn)) / DAY_MS;
    if (days < 0 || days > 419 || value.teachingWeekStart > value.startsOn || academicWeekday(value.teachingWeekStart) !== 1 || Date.parse(value.startsOn) - Date.parse(value.teachingWeekStart) > 6 * DAY_MS) fail('学期结束不得早于开始，教学周起点须为开学周周一，学期最长60周');
  }
  matches(rule: CourseRule, term: Term, date: string): boolean {
    const week = Math.floor((Date.parse(date) - Date.parse(term.teachingWeekStart)) / (7 * DAY_MS)) + 1;
    return date >= term.startsOn && date <= term.endsOn && academicWeekday(date) === rule.weekday && week >= rule.startWeek && week <= rule.endWeek && (rule.weekParity === 'all' || (week % 2 === 1 ? 'odd' : 'even') === rule.weekParity);
  }
  checkRule(user: string, course: Course, rule: CourseRule, ignore = '') {
    const term = this.get<Term>('term', course.termId, user);
    if (rule.startLocalTime >= rule.endLocalTime || rule.startWeek > rule.endWeek) fail('上课开始须早于结束，开始周次不得晚于结束周次');
    const maxWeek = Math.floor((Date.parse(term.endsOn) - Date.parse(term.teachingWeekStart)) / (7 * DAY_MS)) + 1;
    if (rule.endWeek > maxWeek) fail(`该学期最多 ${maxWeek} 个教学周`);
    const others = this.repo.rows('rule', 'owner_user_id=?', user).filter(row => row.id !== ignore).map(row => this.repo.dto<CourseRule>(row));
    let exists = false;
    for (let week = rule.startWeek; week <= rule.endWeek; week++) {
      const date = addAcademicDays(term.teachingWeekStart, (week - 1) * 7 + rule.weekday - 1);
      if (!this.matches(rule, term, date)) continue;
      exists = true;
      try { academicUtc(date, rule.startLocalTime, term.timezone); academicUtc(date, rule.endLocalTime, term.timezone); }
      catch (error) { return fail(error instanceof Error ? error.message : '上课时间无效'); }
      for (const other of others) {
        const otherRow = this.repo.row('course', other.courseId); if (!otherRow) continue;
        const otherCourse = this.repo.dto<Course>(otherRow);
        if (otherCourse.termId === term.id && this.matches(other, term, date) && rule.startLocalTime < other.endLocalTime && other.startLocalTime < rule.endLocalTime) busy(`${date} ${rule.startLocalTime}–${rule.endLocalTime} 与「${otherCourse.name}」课表冲突`);
      }
    }
    if (!exists) fail('这条上课安排没有落在学期日期范围内');
  }
  taskReferences(user: string, value: Task) {
    // Free-text responsibility labels are metadata, never account identities.
    if (value.assigneeId) value.assigneeName = '';
    if (value.requiresReview) fail('课程项目一期暂不支持组织验收，请使用普通完成流程');
    if (value.startsAt && value.dueAt && Date.parse(value.startsAt) >= Date.parse(value.dueAt)) fail('开始时间必须早于截止时间', { startsAt: '请调整开始时间' });
    if (value.source.kind === 'manual' ? value.source.id !== null : !value.source.id) fail('任务来源与关联ID不匹配');
    let project: Project | null = null;
    if (value.projectId) {
      project = this.get<Project>('project', value.projectId, user);
      if (project.status !== 'active') fail('已完成或归档项目不能新增或编辑任务');
      if (value.scope.kind === 'organization' && academicDigest(value.scope) !== academicDigest(project.scope)) fail('任务与项目必须属于同一组织');
      value.scope = project.scope;
      if (project.courseId) {
        if (value.courseId && value.courseId !== project.courseId) fail('任务关联课程必须与项目一致');
        value.courseId = project.courseId;
      }
      if (value.assigneeId && !project.memberIds.includes(value.assigneeId)) fail('负责人必须是项目成员', { assigneeId: '请从项目成员中选择' });
      if (value.assigneeId && (project.scope.kind === 'organization' ? !this.member(value.assigneeId, project.scope.organizationId) : !this.eligible(project.ownerUserId, value.assigneeId))) fail('该负责人已经不再具有有效成员关系');
    }
    if (value.source.kind === 'task') {
      const parent = this.get<Task>('task', value.source.id as string, user);
      if (academicDigest(value.scope) !== academicDigest(parent.scope) || value.activityId !== parent.activityId) fail('子任务必须继承父任务所属组织及活动');
    }
    this.scope(user, value.scope);
    if (value.activityId) {
      const activity = this.db.queryOne<{ organization_id: string; dto: string }>('SELECT organization_id,dto FROM organization_activities WHERE id=? AND deleted_at IS NULL', value.activityId);
      if (!activity || value.scope.kind !== 'organization' || activity.organization_id !== value.scope.organizationId) return fail('活动必须属于任务的同一组织');
      const state = z.object({ status: z.enum(['draft','published','cancelled','completed']) }).parse(parseAcademicJson(activity.dto));
      if (['cancelled','completed'].includes(state.status)) fail('已结束或取消的活动不能新增或编辑筹备任务');
    }
    if (value.source.kind === 'organization' && (value.scope.kind !== 'organization' || value.source.id !== value.scope.organizationId)) fail('任务来源组织与范围不一致');
    if (value.source.kind === 'activity' && (!value.activityId || value.source.id !== value.activityId)) fail('任务来源活动与关联活动不一致');
    if (value.courseId && project?.courseId !== value.courseId) this.get('course', value.courseId, user);
    if (value.scope.kind === 'personal' && !project && value.assigneeId && value.assigneeId !== user) fail('个人独立任务只能分派给自己');
    if (value.scope.kind === 'organization' && value.assigneeId && !this.member(value.assigneeId, value.scope.organizationId)) fail('负责人必须是有效团队成员');
    if (value.kind === 'project_task' && !value.projectId) fail('项目任务必须绑定项目');
    if ((value.kind === 'assignment' || value.kind === 'exam') && !value.courseId) fail('作业和考试必须绑定课程');
    if (value.kind !== 'task' && !value.dueAt) fail('项目子任务、作业和考试必须填写截止时间', { dueAt: '请填写截止时间' });
    if (project?.dueAt && value.dueAt && Date.parse(value.dueAt) > Date.parse(project.dueAt)) fail('子任务截止不能晚于项目截止时间');
    if (value.plannedDate && value.dueAt && value.plannedDate > academicLocalParts(value.dueAt).date) fail('计划日期不能晚于截止日期');
    if (value.source.kind === 'project' && value.source.id !== value.projectId) fail('来源项目与绑定项目不一致');
    if (value.source.kind === 'course' && value.source.id !== value.courseId) fail('来源课程与绑定课程不一致');
    if (value.source.kind === 'task') {
      let parent = this.get<Task>('task', value.source.id as string, user);
      if (parent.projectId !== value.projectId || parent.courseId !== value.courseId) fail('子任务必须继承父任务的课程和项目关联');
      if (!['done','cancelled'].includes(value.status) && ['done','cancelled'].includes(parent.status)) fail('请先重开父任务，再新增或编辑未完成子任务');
      if (parent.startsAt && value.startsAt && Date.parse(value.startsAt) < Date.parse(parent.startsAt)) fail('子任务开始不能早于父任务开始');
      if (parent.dueAt && value.dueAt && Date.parse(value.dueAt) > Date.parse(parent.dueAt)) fail('子任务截止不能晚于父任务截止');
      const visited = new Set([value.id]);
      for (let depth = 0; ; depth++) {
        if (visited.has(parent.id) || depth >= 29) fail('任务来源不能循环，层级最多30层');
        if (parent.startsAt && value.startsAt && Date.parse(value.startsAt) < Date.parse(parent.startsAt)) fail('子任务开始不能早于上级任务开始');
        if (parent.dueAt && value.dueAt && Date.parse(value.dueAt) > Date.parse(parent.dueAt)) fail('子任务截止不能晚于上级任务截止');
        visited.add(parent.id);
        if (parent.source.kind !== 'task') break;
        parent = this.get<Task>('task', parent.source.id as string, user);
      }
    }
  }
  refs(kind: AcademicKind, value: Record<string, unknown>): Partial<AcademicRow> {
    const scope = value.scope as { organizationId?: string } | undefined;
    return { parent_id: kind === 'course' ? String(value.termId) : kind === 'rule' || kind === 'exception' ? String(value.courseId) : kind === 'task' && (value.source as Task['source']).kind === 'task' ? (value.source as Task['source']).id : null, project_id: typeof value.projectId === 'string' ? value.projectId : null, course_id: typeof value.courseId === 'string' ? value.courseId : null, organization_id: scope?.organizationId ?? (typeof value.organizationId === 'string' ? value.organizationId : null) };
  }
  create(kind: AcademicKind, user: string, input: Record<string, unknown>, parent = ''): AcademicMutationResult {
    const metadata = stamp(kind);
    let value: Record<string, unknown>;
    if (kind === 'term') { const term = termDto.parse({ ...input, ...metadata, ownerUserId: user }); this.term(term); value = term; }
    else if (kind === 'course') {
      this.get('term', String(input.termId), user);
      const { rules, ...fields } = input;
      const course = courseDto.parse({ ...fields, ...metadata, ownerUserId: user });
      if (!course.teacherNote || !course.location) fail('请填写任课老师和上课地点');
      this.repo.insert(kind, course, user, { parent_id: course.termId });
      for (const rule of (rules as unknown[] | undefined) ?? []) this.create('rule', user, ruleCreate.parse(rule), course.id);
      const saved = this.get<Course>('course', course.id, user);
      this.repo.event([user], kind, saved.id, saved.version);
      return saved;
    } else if (kind === 'rule') {
      const course = this.get<Course>('course', parent, user);
      const rule = ruleDto.parse({ ...input, ...metadata, courseId: parent }); this.checkRule(user, course, rule); value = rule;
    } else if (kind === 'exception') {
      const course = this.get<Course>('course', parent, user), term = this.get<Term>('term', course.termId, user);
      const rule = this.get<CourseRule>('rule', String(input.ruleId), user);
      if (rule.courseId !== parent || !this.matches(rule, term, String(input.originalDate))) fail('原日期不对应这条上课安排');
      const exception = exceptionDto.parse({ ...input, ...metadata, courseId: parent });
      if (exception.kind === 'cancel' ? exception.replacement !== null : !exception.replacement || exception.replacement.startsAt >= exception.replacement.endsAt || exception.replacement.timezone !== term.timezone) fail('停课不得携带替代时间，调课需有效起止和同一学期时区');
      if (this.repo.rows('exception', 'parent_id=?', parent).some(row => { const v = this.repo.dto<CourseException>(row); return v.ruleId === rule.id && v.originalDate === exception.originalDate; })) busy('该日已有停课或调课，请先撤销原例外');
      value = exception;
    } else if (kind === 'project') {
      const project = projectDto.parse({ ...input, ...metadata, ownerUserId: user, status: 'active' });
      this.scope(user, project.scope); if (project.courseId) this.get('course', project.courseId, user);
      project.memberIds = [...new Set([user, ...project.memberIds])].sort();
      for (const member of project.memberIds) if (!this.eligible(user, member, project.scope.organizationId)) fail('项目成员必须是已接受联系人或有效团队成员');
      value = project;
    } else if (kind === 'task') {
      const task = taskDto.parse({ ...input, ...metadata, ownerUserId: user, assigneeId: input.assigneeId === undefined ? user : input.assigneeId, status: 'open', completedAt: null });
      this.taskReferences(user, task);
      if (task.scope.kind === 'organization' && !this.manageOrganization(user, task.scope.organizationId)) throw new AcademicError('FORBIDDEN', '只有组织管理者可安排组织任务', 403);
      value = task;
    } else if (kind === 'organization') {
      const org = organizationDto.parse({ ...input, ...metadata, ownerUserId: user });
      this.repo.insert(kind, org, user);
      const member = membershipDto.parse({ ...stamp('membership'), organizationId: org.id, userId: user, role: 'owner', jobTitle: org.type === 'club' ? '社长' : '负责人', state: 'active' });
      this.db.execute('INSERT INTO academic_memberships VALUES (?,?,?)', org.id, user, JSON.stringify(member));
      this.repo.event([user], kind, org.id, 1); return org;
    } else if (kind === 'invitation') {
      const organization = this.get<Record<string, unknown>>('organization', parent, user);
      const member = this.member(user, parent); if (!member || member.role === 'member') throw new AcademicError('FORBIDDEN', '只有团队管理者可邀请成员', 403);
      const target = String(input.targetUserId);
      const recipient = this.db.queryOne<{ name: string }>("SELECT name FROM users WHERE id=? AND status='active'", target);
      if (!recipient) return fail('无法发送邀请，请核对目标账号');
      if (input.role === 'manager' && member.role !== 'owner') throw new AcademicError('FORBIDDEN', '只有负责人能邀请管理员', 403);
      if (this.member(target, parent)) busy('对方已经是成员');
      if (this.repo.rows('invitation', 'organization_id=?', parent).some(row => { const invite = invitationDto.parse(parseAcademicJson(row.dto)); return invite.targetUserId === target && invite.state === 'pending' && invite.expiresAt > academicNow(); })) busy('该账号已有待处理邀请');
      const invitation = invitationDto.parse({ ...input, ...metadata, organizationId: organization.id, organizationName: organization.name, targetName: recipient.name, state: 'pending', expiresAt: new Date(Date.now() + 7 * DAY_MS).toISOString() });
      this.repo.insert(kind, invitation, user, { organization_id: parent, target_user_id: target }); this.repo.event([user,target],kind,invitation.id,invitation.version); return invitation;
    } else {
      const identifier = String(input.identifier).toLowerCase();
      const target = this.db.queryOne<{ id: string }>("SELECT id FROM users WHERE (student_no=? OR email=?) AND status='active'", identifier, identifier);
      if (!target || target.id === user) return fail('没有可请求的账号，请核对完整学号或邮箱');
      if (this.repo.rows('contact', '(owner_user_id=? AND target_user_id=?) OR (owner_user_id=? AND target_user_id=?)', user, target.id, target.id, user).some(row => ['pending', 'accepted'].includes(this.repo.dto<ContactRecord>(row).state))) busy('已存在联系人关系或待处理请求');
      const contact: ContactRecord = { ...metadata, requesterUserId: user, recipientUserId: target.id, state: 'pending' };
      this.repo.insert(kind, contact, user, { target_user_id: target.id }); this.repo.event([user,target.id],kind,contact.id,contact.version); return this.contact(contact, user);
    }
    this.repo.insert(kind, value as { id: string; version: number; createdAt: string }, user, this.refs(kind, value));
    if (kind === 'project') this.projectMembers(projectDto.parse(value));
    this.repo.event(kind === 'project' ? projectDto.parse(value).memberIds : [user], kind, String(value.id), 1);
    if (kind === 'rule' || kind === 'exception') this.bumpCourse(parent, user);
    return dtoSchemas[kind].parse(value);
  }
  projectMembers(project: Project) { this.db.execute('DELETE FROM academic_project_members WHERE project_id=?', project.id); for (const user of project.memberIds) this.db.execute('INSERT INTO academic_project_members VALUES (?,?)', project.id, user); }
  bumpCourse(id: string, user: string) { const row = this.repo.row('course', id); if (!row) return; const dto = this.repo.dto<Course>(row); dto.version++; dto.updatedAt = academicNow(); if (!this.repo.update(row, dto)) this.version(row, -1); this.repo.event([user], 'course', id, dto.version); }
  update(kind: AcademicKind, id: string, user: string, input: Record<string, unknown>, parent = ''): AcademicMutationResult {
    const current = this.get<Record<string, unknown>>(kind, id, user); const row = this.repo.row(kind, id) as AcademicRow;
    if (kind === 'task' ? !this.manageTask(taskDto.parse(current), user) : row.owner_user_id !== user && !(kind === 'project' && projectDto.parse(current).scope.kind === 'organization' && this.manageOrganization(user, projectDto.parse(current).scope.organizationId!))) throw new AcademicError('FORBIDDEN', '只有创建者或有权组织管理者能修改内容', 403);
    if (parent && row.parent_id !== parent) return missing();
    this.version(row, input.expectedVersion);
    const { expectedVersion: _version, rules, ...fields } = input;
    let value: Record<string, unknown> = { ...current, ...fields, version: row.version + 1, updatedAt: academicNow() };
    if (kind === 'term') {
      value = termDto.parse(value); this.term(termDto.parse(value));
      if (this.repo.rows('course', 'parent_id=?', id).length && ['startsOn', 'endsOn', 'teachingWeekStart', 'timezone'].some(field => field in fields)) busy('学期已有课程，不能直接改动教学周或时区；请建立新学期');
    } else if (kind === 'course') {
      value = courseDto.parse(value); this.get('term', String(value.termId), user);
      if (!value.teacherNote || !value.location) fail('任课老师和上课地点不能为空');
      if (value.termId !== current.termId) busy('已有课程不能直接迁移学期');
      if (rules) {
        if (this.repo.rows('exception', 'parent_id=?', id).length) busy('请先处理停课/调课例外再整体修改课表');
        for (const rule of this.repo.rows('rule', 'parent_id=?', id)) this.repo.remove(rule);
      }
    } else if (kind === 'rule') { value = ruleDto.parse(value); this.checkRule(user, this.get<Course>('course', String(value.courseId), user), ruleDto.parse(value), id); }
    else if (kind === 'project') {
      const project = projectDto.parse(value); this.scope(user, project.scope); if (project.courseId) this.get('course', project.courseId, user);
      project.memberIds = [...new Set([...(project.scope.kind === 'personal' || this.member(project.ownerUserId, project.scope.organizationId) ? [project.ownerUserId] : []), ...project.memberIds.filter(id => id !== project.ownerUserId || project.scope.kind === 'personal' || this.member(id, project.scope.organizationId))])].sort();
      for (const member of project.memberIds) if (project.scope.kind === 'organization' ? !this.member(member, project.scope.organizationId) : !this.eligible(project.ownerUserId, member)) fail('项目成员不属于有效关系范围');
      const tasks = this.repo.rows('task', 'project_id=?', id).map(row => this.repo.dto<Task>(row));
      if (tasks.some(task => task.assigneeId && !project.memberIds.includes(task.assigneeId))) busy('移除成员前请先重新分配其任务');
      if (project.dueAt && tasks.some(task => task.dueAt && Date.parse(task.dueAt) > Date.parse(project.dueAt!))) busy('项目截止不能早于已有任务截止，请先调整任务');
      if (tasks.length && (project.courseId !== current.courseId || academicDigest(project.scope) !== academicDigest(current.scope))) busy('已有任务时不能直接改动项目课程或所属团队');
      if (project.status === 'completed' && tasks.some(task => !['done', 'cancelled'].includes(task.status))) busy('项目仍有未完成任务');
      value = project;
    } else if (kind === 'task') {
      const task = taskDto.parse(value); this.taskReferences(user, task);
      if (academicDigest(task.scope) !== academicDigest(current.scope)) fail('已有任务不能迁移个人或组织范围');
      if (task.projectId !== current.projectId || task.courseId !== current.courseId || task.activityId !== current.activityId || academicDigest(task.source) !== academicDigest(current.source)) {
        if (this.repo.rows('task', 'parent_id=?', id).length) busy('有子任务时不能更换父任务关联');
      }
      for (const child of this.taskDescendants(id)) {
        if (task.dueAt && child.dueAt && Date.parse(child.dueAt) > Date.parse(task.dueAt)) fail('新的截止时间早于已有子任务截止');
        if (task.startsAt && child.startsAt && Date.parse(child.startsAt) < Date.parse(task.startsAt)) fail('新的开始时间晚于已有子任务开始');
      }
      value = task;
    }
    if (!this.repo.update(row, value as { id: string; version: number }, this.refs(kind, value))) this.version(row, -1);
    if (kind === 'task' && (value.dueAt !== current.dueAt || value.assigneeId !== current.assigneeId)) this.cancelTaskReminders(id);
    if (kind === 'project') this.projectMembers(projectDto.parse(value));
    if (kind === 'course' && rules) { for (const rule of rules as unknown[]) this.create('rule', user, ruleCreate.parse(rule), id); value = this.get('course', id, user); }
    if (kind === 'rule') this.bumpCourse(parent || String(value.courseId), user);
    this.repo.event(kind === 'project' ? projectDto.parse(value).memberIds : [row.owner_user_id], kind, id, Number(value.version));
    return dtoSchemas[kind].parse(value);
  }
  taskDescendants(id: string): Task[] {
    const rows = this.db.getDb().prepare("WITH RECURSIVE tree(id) AS (SELECT id FROM academic_records WHERE parent_id=? AND kind='task' AND deleted_at IS NULL UNION SELECT r.id FROM academic_records r JOIN tree ON r.parent_id=tree.id WHERE r.kind='task' AND r.deleted_at IS NULL) SELECT r.dto FROM tree JOIN academic_records r ON r.id=tree.id LIMIT 10001").all(id);
    if (rows.length > 10000) fail('下属任务超出当前检查范围，请先缩小任务树');
    return rows.map(row => taskDto.parse(parseAcademicJson(String(row.dto))));
  }
  cancelTaskReminders(id: string) {
    this.db.execute("UPDATE task_reminders SET dto=json_set(dto,'$.state','cancelled','$.version',version+1,'$.updatedAt',?),version=version+1 WHERE task_id=? AND json_extract(dto,'$.state')='active'", academicNow(), id);
  }
  projectOwner(task: Task, user: string) { return task.projectId ? this.get<Project>('project', task.projectId, user).ownerUserId === user : false; }
  remove(kind: AcademicKind, id: string, user: string, version: number, parent = '') {
    this.get(kind, id, user); const row = this.repo.row(kind, id) as AcademicRow;
    if (kind === 'task' ? !this.manageTask(taskDto.parse(parseAcademicJson(row.dto)), user) : row.owner_user_id !== user && !(kind === 'project' && projectDto.parse(parseAcademicJson(row.dto)).scope.kind === 'organization' && this.manageOrganization(user, projectDto.parse(parseAcademicJson(row.dto)).scope.organizationId!)) && !(kind === 'contact' && row.target_user_id === user)) throw new AcademicError('FORBIDDEN', '您没有删除权限', 403);
    if (parent && row.parent_id !== parent) return missing(); this.version(row, version);
    if (kind === 'term' && this.repo.rows('course', 'parent_id=?', id).length) busy('请先删除学期下的课程');
    if (kind === 'course' && (this.repo.rows('task', 'course_id=?', id).length || this.repo.rows('project', 'course_id=?', id).length)) busy('请先处理课程关联的作业、考试和项目');
    if ((kind === 'project' && this.repo.rows('task', 'project_id=?', id).length) || (kind === 'task' && this.repo.rows('task', 'parent_id=?', id).length)) busy('请先删除下属任务');
    if (kind === 'course' || kind === 'rule') for (const child of this.repo.rows('rule', 'parent_id=?', id).concat(this.repo.rows('exception', 'parent_id=?', id))) this.repo.remove(child);
    if (kind === 'rule') for (const exception of this.repo.rows('exception', 'parent_id=?', row.parent_id)) if (this.repo.dto<CourseException>(exception).ruleId === id) this.repo.remove(exception);
    this.repo.remove(row);
    if (kind === 'task') this.cancelTaskReminders(id);
    if (kind === 'rule' || kind === 'exception') this.bumpCourse(parent || row.parent_id as string, user);
    this.repo.event([user], kind, id, version + 1, 'deleted'); return { id, deleted: true, version: version + 1 };
  }
  /** Restore only a versioned, personally owned tombstone; never resurrect shared records. */
  restorePersonalDeletion(kind:'task'|'project',id:string,user:string,version:number){
    return this.db.withTransaction(()=>{
      const row=this.repo.row(kind,id,true);if(!row||row.owner_user_id!==user||!row.deleted_at)return missing();this.version(row,version);
      const previous=kind==='task'?taskDto.parse(parseAcademicJson(row.dto)):projectDto.parse(parseAcademicJson(row.dto));
      if(previous.scope.kind!=='personal')throw new AcademicError('FORBIDDEN','共享记录不能直接恢复',403);
      if(kind==='task'){
        const task=taskDto.parse(previous);this.taskReferences(user,task);
        if(task.source.kind==='task'&&['done','cancelled'].includes(this.get<Task>('task',task.source.id!,user).status))busy('父任务已经结束，请先重开父任务');
      }else{
        const project=projectDto.parse(previous);if(project.memberIds.some(member=>member!==user))throw new AcademicError('FORBIDDEN','共享项目不能直接恢复',403);
        if(project.courseId)this.get('course',project.courseId,user);
      }
      const value={...previous,version:version+1,updatedAt:academicNow()};
      if(this.db.execute('UPDATE academic_records SET deleted_at=NULL,version=?,dto=? WHERE id=? AND owner_user_id=? AND version=? AND deleted_at IS NOT NULL',value.version,JSON.stringify(value),id,user,version)!==1)this.version(row,-1);
      this.repo.event([user],kind,id,value.version,'updated');return value;
    });
  }
  compensateTask(id:string,user:string,version:number,before:Task){
    const task=this.get<Task>('task',id,user),row=this.repo.row('task',id) as AcademicRow;
    if(!this.manageTask(task,user)&&task.assigneeId!==user)throw new AcademicError('FORBIDDEN','没有修改此任务状态的权限',403);
    this.version(row,version);if(before.id!==id||before.ownerUserId!==task.ownerUserId)fail('无效的任务撤销记录');
    if(['done','cancelled'].includes(before.status)&&this.taskDescendants(id).some(v=>!['done','cancelled'].includes(v.status)))busy('下属任务状态已变化，请先处理子任务');
    if(['open','in_progress'].includes(before.status)&&task.source.kind==='task'){
      let parent=this.get<Task>('task',task.source.id!,user);for(let depth=0;;depth++){
        if(depth>=30)fail('任务层级无效');if(['done','cancelled'].includes(parent.status))busy('父任务已结束，不能直接撤销');
        if(parent.source.kind!=='task')break;parent=this.get<Task>('task',parent.source.id!,user);
      }
    }
    const value=taskDto.parse({...task,status:before.status,completedAt:before.completedAt,version:task.version+1,updatedAt:academicNow()});
    if(!this.repo.update(row,value,this.refs('task',value)))this.version(row,-1);
    this.repo.event([task.ownerUserId,...(task.assigneeId?[task.assigneeId]:[])],'task',id,value.version);return value;
  }
  transition(id: string, user: string, action: string, version: number) {
    const task = this.get<Task>('task', id, user), row = this.repo.row('task', id) as AcademicRow;
    if (!this.manageTask(task, user) && task.assigneeId !== user) throw new AcademicError('FORBIDDEN', '只有任务负责人或有权管理者可更新状态', 403);
    this.version(row, version);
    if (!['start','complete','cancel','restore'].includes(action)) fail('未知任务状态操作');
    if (['start','restore'].includes(action) && task.source.kind === 'task') {
      let parent = this.get<Task>('task', task.source.id!, user);
      for (let depth = 0; ; depth++) {
        if (depth >= 30) fail('任务层级无效');
        if (['done','cancelled'].includes(parent.status)) fail('请先重开父任务，再开始或重开子任务');
        if (parent.source.kind !== 'task') break;
        parent = this.get<Task>('task', parent.source.id!, user);
      }
    }
    if (action === 'start' && task.status !== 'open') fail('只有待开始任务能开始');
    if (action === 'complete' && !['open', 'in_progress'].includes(task.status)) fail('此状态不能直接完成');
    if (action === 'restore' && !['done', 'cancelled'].includes(task.status)) fail('只有已完成或已取消任务能重开');
    if (action === 'cancel' && task.status === 'done') fail('已完成任务请先重开');
    if (['start','restore'].includes(action) && task.projectId && this.get<Project>('project',task.projectId,user).status !== 'active') fail('请先将项目重新设为进行中');
    if (['complete','cancel'].includes(action) && this.repo.rows('task', 'parent_id=?', id).some(r => !['done', 'cancelled'].includes(this.repo.dto<Task>(r).status))) busy('请先完成或取消下属任务');
    task.status = action === 'start' ? 'in_progress' : action === 'complete' ? 'done' : action === 'restore' ? 'open' : 'cancelled';
    task.completedAt = task.status === 'done' ? academicNow() : null; task.version++; task.updatedAt = academicNow();
    if (!this.repo.update(row, task)) this.version(row, -1);
    if (['done','cancelled'].includes(task.status)) this.cancelTaskReminders(id);
    this.repo.event([task.ownerUserId, ...(task.assigneeId ? [task.assigneeId] : [])], 'task', id, task.version); return task;
  }
  contacts(user: string) { return this.repo.rows('contact', 'owner_user_id=? OR target_user_id=?', user, user).filter(row => !!this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'", row.owner_user_id === user ? row.target_user_id : row.owner_user_id)).map(row => this.contact(this.repo.dto<ContactRecord>(row), user)); }
  projectPeople(id: string, user: string): AcademicPerson[] { const project = this.get<Project>('project', id, user); return project.memberIds.filter(id => project.scope.kind === 'organization' ? !!this.member(id, project.scope.organizationId) : this.eligible(project.ownerUserId, id)).map(id => this.person(id, user)); }
  person(id: string, viewer: string): AcademicPerson {
    const user = this.db.queryOne<{ id: string; name: string; avatar_url: string | null }>("SELECT id,name,avatar_url FROM users WHERE id=? AND status='active'", id);
    if (!user) return missing(); const own = this.organizations(viewer);
    return { id: user.id, name: user.name, avatarUrl: user.avatar_url, organizationIds: this.organizations(id).filter(id => own.includes(id)) };
  }
  contact(contact: ContactRecord, viewer: string) { return { ...contact, person: this.person(contact.requesterUserId === viewer ? contact.recipientUserId : contact.requesterUserId, viewer) }; }
  acceptContact(id: string, user: string, version: number, accept: boolean) {
    const contact = this.get<ContactRecord>('contact', id, user), row = this.repo.row('contact', id) as AcademicRow;
    if (contact.recipientUserId !== user || contact.state !== 'pending') fail('仅接收方可处理待确认联系人请求');
    this.version(row, version); contact.state = accept ? 'accepted' : 'declined'; contact.version++; contact.updatedAt = academicNow();
    this.repo.update(row, contact); this.repo.event([contact.requesterUserId,contact.recipientUserId],'contact',id,contact.version); return this.contact(contact, user);
  }
  people(user: string): AcademicPerson[] {
    const ids = new Set([user]);
    for (const contact of this.contacts(user)) if (contact.state === 'accepted') ids.add(contact.person.id);
    for (const org of this.organizations(user)) for (const row of this.db.getDb().prepare("SELECT user_id FROM academic_memberships WHERE organization_id=? AND json_extract(dto,'$.state')='active'").all(org)) ids.add(String(row.user_id));
    return [...ids].filter(id => !!this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'", id)).map(id => this.person(id, user));
  }
  members(org: string, user: string) { this.get('organization', org, user); return this.db.getDb().prepare("SELECT dto FROM academic_memberships WHERE organization_id=? AND json_extract(dto,'$.state')='active'").all(org).map(row => membershipDto.parse(parseAcademicJson(String(row.dto)))); }
  acceptInvitation(id: string, user: string, version: number) {
    const invitation = this.get<z.infer<typeof invitationDto>>('invitation', id, user), row = this.repo.row('invitation', id) as AcademicRow;
    if (invitation.targetUserId !== user || invitation.state !== 'pending' || invitation.expiresAt <= academicNow() || !this.repo.row('organization', invitation.organizationId)) fail('邀请已失效或不属于当前用户');
    const inviter = this.member(row.owner_user_id, invitation.organizationId);
    if (!inviter || inviter.role === 'member' || invitation.role === 'manager' && inviter.role !== 'owner') fail('邀请者已失去相应管理权限，请请求新邀请');
    if (this.member(user, invitation.organizationId)) busy('你已经是该组织成员');
    this.version(row, version); invitation.state = 'accepted'; invitation.version++; invitation.updatedAt = academicNow(); this.repo.update(row, invitation);
    const previous = this.db.queryOne<{ dto: string }>('SELECT dto FROM academic_memberships WHERE organization_id=? AND user_id=?', invitation.organizationId, user);
    const old = previous ? membershipDto.parse(parseAcademicJson(previous.dto)) : null;
    const member = membershipDto.parse({ ...stamp('membership'), ...(old ? { id: old.id, version: old.version + 1 } : {}), organizationId: invitation.organizationId, userId: user, role: invitation.role, jobTitle: invitation.jobTitle, state: 'active' });
    this.db.execute('INSERT INTO academic_memberships VALUES (?,?,?) ON CONFLICT(organization_id,user_id) DO UPDATE SET dto=excluded.dto', invitation.organizationId, user, JSON.stringify(member)); this.repo.event([row.owner_user_id,user],'membership',member.id,member.version); return member;
  }
  list(kind: AcademicKind, user: string, query: Record<string, unknown>): unknown[] {
    let rows: AcademicRow[];
    if (kind === 'project') return this.visibleProjects(user).filter(value => (!query.courseId || value.courseId === query.courseId) && (!query.status || value.status === query.status));
    if (kind === 'organization') { const orgs = this.organizations(user); return orgs.map(id => this.get('organization', id, user)); }
    if (kind === 'contact') return this.contacts(user);
    if (kind === 'task') {
      const projects = this.visibleProjects(user).map(project => project.id), orgs = this.organizations(user);
      const clauses = ['owner_user_id=?'], values: string[] = [user];
      if (projects.length) { clauses.push(`project_id IN (${projects.map(() => '?').join(',')})`); values.push(...projects); }
      if (orgs.length) { clauses.push(`organization_id IN (${orgs.map(() => '?').join(',')})`); values.push(...orgs); }
      rows = this.repo.rows(kind, clauses.join(' OR '), ...values).filter(row => { try { this.get('task', row.id, user); return true; } catch (error) { if (error instanceof AcademicError && error.code === 'NOT_FOUND') return false; throw error; } });
    } else rows = this.repo.rows(kind, kind === 'invitation' ? 'target_user_id=?' : 'owner_user_id=?', user);
    const result = rows.map<Record<string, unknown>>(row => kind === 'task' ? taskDto.parse(parseAcademicJson(row.dto)) : this.repo.dto<Record<string, unknown>>(row)).filter(value => {
      for (const field of ['termId', 'projectId', 'courseId', 'activityId', 'status', 'kind', 'organizationId']) {
        if (!query[field]) continue;
        if (field === 'termId' && (kind === 'rule' || kind === 'exception')) {
          const course = this.repo.row('course',String(value.courseId));
          if (!course || this.repo.dto<Course>(course).termId !== query[field]) return false;
        } else if (field === 'organizationId' && kind === 'task' ? taskDto.parse(value).scope.organizationId !== query[field] : value[field] !== query[field]) return false;
      }
      if (query.q && !String(value.name ?? value.title ?? '').toLocaleLowerCase().includes(String(query.q).toLocaleLowerCase())) return false;
      if (kind === 'task') {
        const task = taskDto.parse(value);
        const urgency = taskUrgency(task);
        if (query.priority === 'urgent' ? !urgency.overdue && urgency.level !== 'urgent' : query.priority && urgency.level !== query.priority) return false;
        if (query.category && task.category !== query.category) return false;
        if (query.parentId && (task.source.kind !== 'task' || task.source.id !== query.parentId)) return false;
        if (query.view === 'completed' && task.status !== 'done') return false;
        if (query.view === 'today' && !taskInToday(task)) return false;
        if (query.view === 'upcoming' && (['done', 'cancelled'].includes(task.status) || !task.dueAt || task.dueAt < academicNow())) return false;
      }
      return true;
    });
    if (kind === 'task' && (query.sort === 'deadline' || query.sort === 'priority')) {
      const now = Date.now();
      result.sort((a, b) => {
        const left = taskDto.parse(a), right = taskDto.parse(b);
        const rank = query.sort === 'priority' ? taskUrgency(right, now).rank - taskUrgency(left, now).rank : 0;
        return rank || (left.dueAt ? Date.parse(left.dueAt) : Infinity) - (right.dueAt ? Date.parse(right.dueAt) : Infinity) || left.id.localeCompare(right.id);
      });
    }
    return result;
  }
  page<T>(items: T[], actor: string, operation: string, query: Record<string, unknown>): AcademicPage<T> {
    const limit = Number(query.limit ?? 20); if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail('每页数量须为1–100');
    const { cursor, ...filters } = query;
    const authority = academicDigest([this.organizations(actor), this.visibleProjects(actor).map(p => p.id)]);
    const signature = academicDigest([actor, operation, filters, authority]);
    const mac = (value: string) => createHmac('sha256', config.jwt.accessSecret).update(value).digest('base64url');
    let offset = 0;
    if (cursor) {
      const [payload, token] = String(cursor).split('.');
      if (!payload || !token || token.length !== mac(payload).length || !timingSafeEqual(Buffer.from(token), Buffer.from(mac(payload)))) throw new AcademicError('CURSOR_EXPIRED', '列表游标无效，请重新读取', 409);
      try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { offset: number; signature: string }; if (data.signature !== signature || !Number.isInteger(data.offset) || data.offset < 0) throw new Error(); offset = data.offset; } catch { throw new AcademicError('CURSOR_EXPIRED', '列表范围已变化，请重新读取', 409); }
    }
    const hasMore = offset + limit < items.length;
    const payload = Buffer.from(JSON.stringify({ offset: offset + limit, signature })).toString('base64url');
    return { items: items.slice(offset, offset + limit), nextCursor: hasMore ? `${payload}.${mac(payload)}` : null, hasMore };
  }
  occurrences(user: string, query: Record<string, unknown>): CourseOccurrence[] {
    const from = academicDate.parse(query.from), to = academicDate.parse(query.to);
    const days = (Date.parse(to) - Date.parse(from)) / DAY_MS; if (days < 1 || days > 90) fail('课程发生窗口须为1–90天，结束日期不包含在内');
    const courses = this.list('course', user, { termId: query.termId }) as Course[];
    const result: CourseOccurrence[] = [];
    for (const course of courses) {
      if (query.courseId && course.id !== query.courseId) continue;
      const term = this.get<Term>('term', course.termId, user);
      const rules = this.repo.rows('rule', 'parent_id=?', course.id).map(row => this.repo.dto<CourseRule>(row));
      const exceptions = this.repo.rows('exception', 'parent_id=?', course.id).map(row => this.repo.dto<CourseException>(row));
      for (const rule of rules) {
        for (let date = from; date < to; date = addAcademicDays(date, 1)) {
          if (!this.matches(rule, term, date)) continue;
          const exception = exceptions.find(e => e.ruleId === rule.id && e.originalDate === date);
          if (exception?.kind === 'reschedule') continue;
          result.push({ occurrenceId: `occ_${rule.id}_${date}`, courseId: course.id, ruleId: rule.id, courseVersion: course.version, title: course.name, time: { startsAt: academicUtc(date, rule.startLocalTime, term.timezone), endsAt: academicUtc(date, rule.endLocalTime, term.timezone), timezone: term.timezone }, location: exception?.location || rule.location || course.location, cancelled: exception?.kind === 'cancel' });
        }
        for (const exception of exceptions.filter(e => e.ruleId === rule.id && e.kind === 'reschedule' && e.replacement)) {
          const time = exception.replacement as NonNullable<CourseException['replacement']>, date = academicLocalParts(time.startsAt, term.timezone).date;
          if (date >= from && date < to) result.push({ occurrenceId: `occ_${rule.id}_${exception.originalDate}`, courseId: course.id, ruleId: rule.id, courseVersion: course.version, title: course.name, time, location: exception.location || rule.location || course.location, cancelled: false });
        }
      }
    }
    return result.sort((a, b) => a.time.startsAt.localeCompare(b.time.startsAt) || a.occurrenceId.localeCompare(b.occurrenceId));
  }
}

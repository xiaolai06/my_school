import { readFileSync } from 'node:fs';
import { calendarEventCreate, calendarEventPatch, calendarEventDto, calendarQuery, academicVersion, taskDto, academicUtc, academicLocalParts, addAcademicDays, DAY_MS, type CalendarEvent, type CalendarOccurrence, type CalendarWindow, type Course, type Task } from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { AcademicService, AcademicError, type AcademicActor } from '../academics/service.js';
import { OrganizationService } from '../organizations/service.js';
import { academicId, academicNow, academicDigest, parseAcademicJson } from '../academics/repository.js';

const fail = (message: string): never => { throw new AcademicError('VALIDATION_FAILED', message); };
const midnight = (date: string, timezone: string) => {
  try { return academicUtc(date, '00:00', timezone); }
  catch { return fail('该日期的本地午夜不存在或有时区歧义，请调整日期或时区'); }
};
export class CalendarService {
  readonly academic: AcademicService;
  readonly organizations: OrganizationService;
  constructor(readonly db: DatabaseAccess = defaultDatabase, academic?: AcademicService) {
    this.academic = academic ?? new AcademicService(db);
    this.organizations = new OrganizationService(db, this.academic);
    db.withTransaction(() => {
      db.getDb().exec(readFileSync(new URL('../../db/calendar.sql', import.meta.url), 'utf8'));
      db.execute('INSERT OR IGNORE INTO schema_migrations VALUES (?,?)', 'calendar-1', academicNow());
    });
  }
  get(id: string, user: string): CalendarEvent {
    const row = this.db.queryOne<{ dto: string }>('SELECT dto FROM calendar_events WHERE id=? AND owner_user_id=?', id, user);
    if (!row) throw new AcademicError('NOT_FOUND', '日程不存在或没有访问权限', 404);
    return calendarEventDto.parse(parseAcademicJson(row.dto));
  }
  list(user: string): CalendarEvent[] {
    const rows = this.db.getDb().prepare('SELECT dto FROM calendar_events WHERE owner_user_id=? ORDER BY created_at DESC,id DESC LIMIT 10001').all(user);
    if (rows.length > 10000) fail('个人日程超过读取上限，请先归档');
    return rows.map(row => calendarEventDto.parse(parseAcademicJson(String(row.dto))));
  }
  check(value: CalendarEvent) {
    const t = value.timing;
    if (t.kind === 'timed' ? Date.parse(t.time.startsAt) >= Date.parse(t.time.endsAt) : t.startDate >= t.endDateExclusive) fail('结束时间必须晚于开始时间');
    if (t.kind === 'all_day') { midnight(t.startDate, t.timezone); midnight(t.endDateExclusive, t.timezone); }
  }
  eventTypes(user: string): string[] {
    return [...new Set(this.list(user).map(event => event.typeName).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }
  compensate(actor:AcademicActor,id:string,expectedVersion:number,before:CalendarEvent,key:string):CalendarEvent {
    return this.db.withTransaction(()=>{
      this.academic.authorize(actor);const current=this.get(id,actor.userId);
      if(current.version!==expectedVersion)throw new AcademicError('VERSION_CONFLICT','日程已被修改，不能直接撤销',409);
      if(before.id!==id||before.ownerUserId!==actor.userId)throw new AcademicError('FORBIDDEN','不能恢复其他人的日程',403);
      const value=calendarEventDto.parse({...before,version:current.version+1,updatedAt:academicNow()});this.check(value);
      if(this.db.execute('UPDATE calendar_events SET version=?,dto=? WHERE id=? AND owner_user_id=? AND version=?',value.version,JSON.stringify(value),id,actor.userId,expectedVersion)!==1)throw new AcademicError('VERSION_CONFLICT','日程已更新',409);
      this.db.execute('INSERT INTO calendar_idempotency VALUES (?,?,?,?,?,?,?)',actor.userId,'compensate',id,key,academicDigest(before),JSON.stringify(value),academicNow());
      this.academic.repo.event([actor.userId],'calendar',id,value.version,'updated');return value;
    });
  }
  write(actor: AcademicActor, action: 'create' | 'update' | 'cancel', id: string, input: unknown, key: string): CalendarEvent {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) fail('写操作需要有效的 Idempotency-Key');
    const body = action === 'create' ? calendarEventCreate.parse(input) : action === 'update' ? calendarEventPatch.parse(input) : academicVersion.parse(input);
    return this.db.withTransaction(() => {
      this.academic.authorize(actor);
      const digest = academicDigest(body);
      const prior = this.db.queryOne<{ digest: string; response: string }>('SELECT digest,response FROM calendar_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?', actor.userId, action, id, key);
      if (prior) {
        if (prior.digest !== digest) throw new AcademicError('IDEMPOTENCY_CONFLICT', '同一请求标识不能用于不同内容', 409);
        const result = calendarEventDto.parse(parseAcademicJson(prior.response)); this.get(result.id, actor.userId); return result;
      }
      const current = action === 'create' ? null : this.get(id, actor.userId);
      if (current && current.version !== ('expectedVersion' in body ? body.expectedVersion : null)) throw new AcademicError('VERSION_CONFLICT', '日程已更新，请刷新后核对再保存', 409);
      if (current?.status === 'cancelled' && action === 'update') fail('已取消日程不可编辑，请新建日程');
      const now = academicNow();
      const { expectedVersion: _ignored, ...fields } = body as Record<string, unknown>;
      const value = calendarEventDto.parse(current ? { ...current, ...(action === 'update' ? fields : {}), status: action === 'cancel' ? 'cancelled' : 'active', version: current.version + 1, updatedAt: now } : { ...fields, id: academicId('calendar'), ownerUserId: actor.userId, status: 'active', version: 1, createdAt: now, updatedAt: now });
      this.check(value);
      if (current) {
        if (this.db.execute('UPDATE calendar_events SET version=?,dto=? WHERE id=? AND owner_user_id=? AND version=?', value.version, JSON.stringify(value), id, actor.userId, current.version) !== 1) throw new AcademicError('VERSION_CONFLICT', '日程已更新，请刷新', 409);
      } else this.db.execute('INSERT INTO calendar_events VALUES (?,?,?,?,?)', value.id, actor.userId, value.version, now, JSON.stringify(value));
      this.db.execute('INSERT INTO calendar_idempotency VALUES (?,?,?,?,?,?,?)', actor.userId, action, id, key, digest, JSON.stringify(value), now);
      this.academic.repo.event([actor.userId], 'calendar', value.id, value.version, action === 'create' ? 'created' : 'updated');
      return value;
    });
  }
  window(user: string, input: unknown): CalendarWindow {
    const query = calendarQuery.parse(input), { from, to, timezone } = query;
    const days = (Date.parse(to) - Date.parse(from)) / DAY_MS;
    if (days < 1 || days > 90) fail('日历查询范围须为1–90天，结束日期不包含在内');
    // One consistent read snapshot: source versions and projected occurrences belong to the same transaction.
    return this.db.withTransaction(() => {
      const start = midnight(from, timezone), end = midnight(to, timezone);
      const items: CalendarOccurrence[] = [];
      const timed = (base: Omit<CalendarOccurrence, 'startsAt' | 'endsAt' | 'startDate' | 'endDateExclusive' | 'allDay' | 'marker'>, startsAt: string, endsAt: string) => {
        if (Date.parse(startsAt) >= Date.parse(end) || Date.parse(endsAt) <= Date.parse(start)) return;
        const first = academicLocalParts(startsAt, timezone).date, last = academicLocalParts(new Date(Date.parse(endsAt) - 1), timezone).date;
        items.push({ ...base, startsAt, endsAt, startDate: first, endDateExclusive: addAcademicDays(last, 1), allDay: false, marker: false });
      };
      const courses = new Map((this.academic.list('course', user, {}) as Course[]).map(course => [course.id, course]));
      // Expand by one day before filtering by absolute time, so differing term timezones remain visible at midnight.
      const expandedFrom = addAcademicDays(from, -1), expandedTo = addAcademicDays(to, 1);
      const split = addAcademicDays(expandedFrom, Math.min(90, days + 2));
      const occurrences = this.academic.occurrences(user, { from: expandedFrom, to: split, termId: query.termId });
      if (split < expandedTo) occurrences.push(...this.academic.occurrences(user, { from: split, to: expandedTo, termId: query.termId }));
      for (const o of occurrences) {
        const course = courses.get(o.courseId)!;
        timed({ occurrenceId: o.occurrenceId, source: 'course', sourceId: o.courseId, sourceVersion: o.courseVersion, title: o.title, description: '', location: o.location, teacher: course.teacherNote, color: course.color, cancelled: o.cancelled, editable: false, sourceUrl: `/app/courses?view=courses&course=${encodeURIComponent(o.courseId)}` }, o.time.startsAt, o.time.endsAt);
      }
      for (const event of this.list(user)) {
        const base = { occurrenceId: `calendar_${event.id}`, source: event.category, sourceId: event.id, sourceVersion: event.version, title: event.title, description: event.description, location: event.location, teacher: '', color: event.category === 'life' ? '#8263bb' : '#5569c2', typeName: event.typeName, showInMonth: event.showInMonth, cancelled: event.status === 'cancelled', editable: event.status === 'active', sourceUrl: '' };
        if (event.timing.kind === 'timed') timed(base, event.timing.time.startsAt, event.timing.time.endsAt);
        else {
          const first = midnight(event.timing.startDate, event.timing.timezone), last = midnight(event.timing.endDateExclusive, event.timing.timezone);
          if (Date.parse(first) < Date.parse(end) && Date.parse(last) > Date.parse(start)) items.push({ ...base, startsAt: null, endsAt: null, startDate: academicLocalParts(first, timezone).date, endDateExclusive: addAcademicDays(academicLocalParts(new Date(Date.parse(last) - 1), timezone).date, 1), allDay: true, marker: false });
        }
      }
      const tasks = this.academic.list('task', user, {}).map(value => taskDto.parse(value)).filter(task => (task.assigneeId === user || task.ownerUserId === user && task.assigneeId === null) && (!query.termId || !task.courseId || courses.get(task.courseId)?.termId === query.termId));
      const inside = (instant: string | null) => instant && Date.parse(instant) >= Date.parse(start) && Date.parse(instant) < Date.parse(end);
      for (const project of this.academic.visibleProjects(user)) {
        if (project.status !== 'active' || !project.dueAt || !inside(project.dueAt) || query.termId && project.courseId && courses.get(project.courseId)?.termId !== query.termId) continue;
        const date = academicLocalParts(project.dueAt, timezone).date;
        items.push({ occurrenceId: `project_${project.id}_deadline`, source: 'project', sourceId: project.id, sourceVersion: project.version, title: project.name, description: project.description, location: '', teacher: '', color: '#4f8d86', startsAt: project.dueAt, endsAt: null, startDate: date, endDateExclusive: addAcademicDays(date, 1), allDay: false, marker: true, showInMonth: true, cancelled: false, editable: false, sourceUrl: `/app/courses?view=projects&project=${encodeURIComponent(project.id)}` });
      }
      const windowTasks = tasks.filter(task => task.plannedDate && task.plannedDate >= from && task.plannedDate < to || inside(task.dueAt) || inside(task.startsAt));
      for (const task of windowTasks) {
        if (task.status === 'cancelled') continue;
        const dueDate = task.dueAt ? academicLocalParts(task.dueAt, timezone).date : null;
        const startDate = task.startsAt ? academicLocalParts(task.startsAt, timezone).date : null;
        const dates = [...new Set([task.plannedDate, startDate, dueDate].filter((date): date is string => !!date && date >= from && date < to))];
        for (const date of dates) {
          const instant = date === dueDate ? task.dueAt : date === startDate ? task.startsAt : null;
          items.push({ occurrenceId: `task_${task.id}_${date}`, source: 'task', sourceId: task.id, sourceVersion: task.version, title: task.title, description: task.description, location: '', teacher: '', color: '#c55c7a', startsAt: instant, endsAt: null, startDate: date, endDateExclusive: addAcademicDays(date, 1), allDay: !instant, marker: true, showInMonth: task.kind === 'exam' && task.status !== 'done', taskTiming: date === dueDate ? 'deadline' : date === startDate ? 'start' : 'planned', cancelled: false, editable: false, sourceUrl: `/app/tasks?task=${encodeURIComponent(task.id)}` });
        }
      }
      for (const org of this.academic.organizations(user)) {
        for (const activity of this.organizations.activities(org, user)) {
          if (activity.status === 'draft') continue;
          timed({ occurrenceId: `activity_${activity.id}`, source: 'activity', sourceId: activity.id, sourceVersion: activity.version, title: activity.title, description: activity.description, location: activity.location, teacher: '', color: '#ca812b', cancelled: activity.status === 'cancelled', editable: false, sourceUrl: `/app/organizations?demo=0&organization=${encodeURIComponent(org)}&view=activities` }, activity.time.startsAt, activity.time.endsAt);
        }
      }
      items.sort((a, b) => a.startDate.localeCompare(b.startDate) || (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.occurrenceId.localeCompare(b.occurrenceId));
      if (items.length > 10000) fail('该窗口安排超过读取上限，请缩小日期范围');
      return { items, tasks: windowTasks, from, to, timezone };
    });
  }
}


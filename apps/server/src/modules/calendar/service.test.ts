import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import express from 'express';
import { mkdtempSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { openDatabase, createDatabaseAccess } from '../../db/index.js';
import { authFixture } from '../../test-support/auth.js';
import { issueTokens } from '../../lib/jwt.js';
import { CalendarService } from './service.js';
import { createCalendarRouter } from './routes.js';
import { AcademicError, type AcademicKind } from '../academics/service.js';
import { academicId } from '../academics/repository.js';
import { academicLocalParts, addAcademicDays, type Course, type Term, type Task, type Project, type CalendarEvent, type CalendarWindow } from '@orulink/shared';

function fixture(t: TestContext) {
  const f = authFixture(t), service = new CalendarService(f.database), users = [f.seedUser(1), f.seedUser(2)];
  const tokens = users.map(user => { const token = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email }); f.repository.insertRefreshToken({ userId: user.id, sessionId: token.sessionId, jti: token.refreshJti, token: token.refreshToken, expiresAt: new Date(token.refreshExpiresAt), ipAddress: null, userAgent: null }); return token; });
  const actors = tokens.map(token => service.academic.actor(`Bearer ${token.accessToken}`));
  const actor = actors[0]!;
  const create = <T,>(kind: AcademicKind, input: unknown, parent = '') => { const body = service.academic.normalize(kind, input); return service.academic.mutate(actor, `${kind}.create`, kind, parent, body, academicId('key'), () => service.academic.create(kind, actor.userId, body, parent)) as T; };
  const event = (title = '图书馆复习', start = '2026-10-03T01:00:00Z', end = '2026-10-03T02:00:00Z') => service.write(actor, 'create', '', { title, timing: { kind: 'timed', time: { startsAt: start, endsAt: end, timezone: 'Asia/Shanghai' } } }, academicId('key'));
  const window = (from = '2026-10-03', to = '2026-10-04') => service.window(actor.userId, { from, to });
  return { ...f, service, create, actor, actors, tokens, event, window };
}
const code = (value: string) => (error: unknown) => error instanceof AcademicError && error.code === value;
describe('校园日历（真实课程与任务聚合）', () => {
  it('关闭并重新打开文件数据库后，日程及版本仍然存在', t => {
    const root = mkdtempSync(join(tmpdir(), 'orulink-calendar-persistence-')), file = join(root, 'calendar.sqlite');
    let db = openDatabase(file);
    t.after(() => { db.close(); for (const suffix of ['', '-wal', '-shm']) { const target = resolve(file + suffix); assert.equal(target.startsWith(resolve(root) + sep), true); if (existsSync(target)) unlinkSync(target); } rmdirSync(root); });
    const access = createDatabaseAccess(db), now = new Date().toISOString(), actor = { userId: 'calendar_disk_user', sessionId: 'calendar_disk_session' };
    access.execute('INSERT INTO users(id,name,student_no,email,phone,password_hash,status,password_changed_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', actor.userId, '隔离测试', 'CALENDAR-DISK', 'calendar-disk@example.test', '13900000802', 'fixture-only', 'active', now, now, now);
    access.execute('INSERT INTO auth_sessions(id,user_id,expires_at) VALUES (?,?,?)', actor.sessionId, actor.userId, '2099-01-01T00:00:00Z');
    const first = new CalendarService(access).write(actor, 'create', '', { title: '重启后仍保留', typeName: '社团筹备', showInMonth: true, timing: { kind: 'all_day', startDate: '2026-10-03', endDateExclusive: '2026-10-04', timezone: 'Asia/Shanghai' } }, academicId('key'));
    db.close(); db = openDatabase(file);
    const stored = new CalendarService(createDatabaseAccess(db)).get(first.id, actor.userId);
    assert.equal(stored.title, first.title); assert.equal(stored.version, 1); assert.equal(stored.showInMonth, true); assert.equal(stored.typeName, '社团筹备');
  });
  it('增量迁移幂等，保留原账户和课程数据', t => {
    const f = fixture(t); f.event(); new CalendarService(f.database);
    assert.equal(f.db.prepare('SELECT count(*) n FROM users').get()?.n, 2);
    assert.equal(f.db.prepare('SELECT count(*) n FROM calendar_events').get()?.n, 1);
  });
  it('自定义类型去除空白并按用户复用，局部编辑保留类型，旧记录兼容', t => {
    const f = fixture(t), first = f.event();
    assert.equal(first.typeName, '');
    const typed = f.service.write(f.actor, 'update', first.id, { expectedVersion: 1, typeName: '  实验准备  ' }, academicId('key'));
    assert.equal(typed.typeName, '实验准备');
    const second = f.event('另一次实验');
    f.service.write(f.actor, 'update', second.id, { expectedVersion: 1, typeName: '实验准备' }, academicId('key'));
    assert.deepEqual(f.service.eventTypes(f.actor.userId), ['实验准备']);
    assert.deepEqual(f.service.eventTypes(f.actors[1]!.userId), []);
    const renamed = f.service.write(f.actor, 'update', first.id, { expectedVersion: typed.version, title: '准备仪器' }, academicId('key'));
    assert.equal(renamed.typeName, '实验准备'); assert.equal(f.window().items.find(item => item.sourceId === first.id)?.typeName, '实验准备');
    assert.throws(() => f.service.write(f.actor, 'update', first.id, { expectedVersion: renamed.version, typeName: '字'.repeat(51) }, academicId('key')));
    const legacy = { ...renamed } as Partial<CalendarEvent>; delete legacy.typeName;
    f.database.execute('UPDATE calendar_events SET dto=? WHERE id=?', JSON.stringify(legacy), first.id);
    assert.equal(f.service.get(first.id, f.actor.userId).typeName, '');
  });
  it('月历标记可独立保存和关闭，旧记录兼容，取消日程保留标记状态', t => {
    const f = fixture(t), event = f.event();
    assert.equal(event.showInMonth, false);
    const pinned = f.service.write(f.actor, 'update', event.id, { expectedVersion: 1, showInMonth: true }, academicId('key'));
    assert.equal(f.window().items.find(item => item.sourceId === event.id)?.showInMonth, true);
    const renamed = f.service.write(f.actor, 'update', event.id, { expectedVersion: pinned.version, title: '重要事项' }, academicId('key'));
    assert.equal(renamed.showInMonth, true);
    const unpinned = f.service.write(f.actor, 'update', event.id, { expectedVersion: renamed.version, showInMonth: false }, academicId('key'));
    assert.equal(unpinned.showInMonth, false);
    const legacy = { ...unpinned } as Partial<CalendarEvent>; delete legacy.showInMonth;
    f.database.execute('UPDATE calendar_events SET dto=? WHERE id=?', JSON.stringify(legacy), event.id);
    assert.equal(f.service.get(event.id, f.actor.userId).showInMonth, false);
    assert.throws(() => f.service.write(f.actor, 'update', event.id, { expectedVersion: unpinned.version, showInMonth: 'yes' }, academicId('key')));
    const again = f.service.write(f.actor, 'update', event.id, { expectedVersion: unpinned.version, showInMonth: true }, academicId('key'));
    f.service.write(f.actor, 'cancel', event.id, { expectedVersion: again.version }, academicId('key'));
    assert.equal(f.window().items[0]?.cancelled, true); assert.equal(f.window().items[0]?.showInMonth, true);
  });
  it('项目截止与考试进入月历，项目权限和学期筛选复用来源规则', t => {
    const f = fixture(t), term = f.create<Term>('term', { name: '秋季', startsOn: '2026-09-07', endsOn: '2026-12-27', teachingWeekStart: '2026-09-07', timezone: 'Asia/Shanghai' });
    const course = f.create<Course>('course', { name: '课程项目', termId: term.id, teacherNote: '王老师', location: 'A101', rules: [{ weekday: 1, startLocalTime: '08:00', endLocalTime: '09:50', startWeek: 1, endWeek: 16, weekParity: 'all', location: '' }] });
    const project = f.create<Project>('project', { name: '提交项目成果', courseId: course.id, dueAt: '2026-10-03T12:00:00Z' });
    f.create<Project>('project', { name: '无截止项目' });
    const exam = f.create<Task>('task', { title: '课程考试', kind: 'exam', courseId: course.id, plannedDate: '2026-10-03', dueAt: '2026-10-03T11:00:00Z' });
    const data = f.window(), node = data.items.find(item => item.sourceId === project.id)!;
    assert.equal(node.source, 'project'); assert.equal(node.showInMonth, true); assert.equal(node.marker, true); assert.equal(node.endsAt, null);
    assert.ok(node.sourceUrl.includes(project.id));
    assert.equal(data.items.find(item => item.sourceId === exam.id)?.showInMonth, true);
    assert.equal(f.service.window(f.actors[1]!.userId, { from: '2026-10-03', to: '2026-10-04' }).items.length, 0);
    assert.equal(f.service.window(f.actor.userId, { from: '2026-10-03', to: '2026-10-04', termId: 'other-term' }).items.some(item => item.sourceId === project.id), false);
    f.database.withTransaction(() => f.service.academic.update('project', project.id, f.actor.userId, { expectedVersion: project.version, status: 'archived' }));
    assert.equal(f.window().items.some(item => item.sourceId === project.id), false);
  });
  it('老师、地点、单双周规则持久化，日历随停课和调课即时变化', t => {
    const f = fixture(t), term = f.create<Term>('term', { name: '秋季学期', startsOn: '2026-09-07', endsOn: '2026-12-27', teachingWeekStart: '2026-09-07', timezone: 'Asia/Shanghai' });
    const course = f.create<Course>('course', { name: '高等数学', termId: term.id, teacherNote: '王老师', location: 'A105', rules: [{ weekday: 1, startLocalTime: '08:00', endLocalTime: '09:50', startWeek: 1, endWeek: 16, weekParity: 'odd', location: '' }] });
    const stored = f.database.queryOne<{ dto: string }>('SELECT dto FROM academic_records WHERE id=?', course.id)!;
    assert.equal(JSON.parse(stored.dto).teacherNote, '王老师');
    const rules = f.service.academic.list('rule', f.actor.userId, { courseId: course.id }) as { id: string }[];
    assert.equal(rules.length, 1);
    const before = f.window('2026-09-07', '2026-09-22'); assert.equal(before.items.length, 2); assert.equal(before.items[0]?.teacher, '王老师'); assert.equal(before.items[0]?.location, 'A105');
    f.create('exception', { ruleId: rules[0]!.id, originalDate: '2026-09-07', kind: 'cancel', replacement: null }, course.id);
    assert.equal(f.window('2026-09-07', '2026-09-08').items[0]?.cancelled, true);
    f.create('exception', { ruleId: rules[0]!.id, originalDate: '2026-09-21', kind: 'reschedule', replacement: { startsAt: '2026-10-03T02:00:00Z', endsAt: '2026-10-03T03:00:00Z', timezone: 'Asia/Shanghai' }, location: 'B202' }, course.id);
    const moved = f.window().items[0]!; assert.equal(moved.location, 'B202'); assert.equal(moved.editable, false); assert.ok(moved.sourceVersion > course.version);
    assert.equal(f.service.window(f.actors[1]!.userId, { from: '2026-09-07', to: '2026-09-22' }).items.length, 0);
  });
  it('跨午夜与全天排他结束边界正确，凌晨截止是点标记', t => {
    const f = fixture(t); f.event('跨日', '2026-10-02T15:30:00Z', '2026-10-02T17:00:00Z');
    f.service.write(f.actor, 'create', '', { title: '全天活动', timing: { kind: 'all_day', startDate: '2026-10-02', endDateExclusive: '2026-10-03', timezone: 'Asia/Shanghai' } }, academicId('key'));
    const task = f.create<Task>('task', { title: '当天截止', plannedDate: '2026-10-02', dueAt: '2026-10-02T16:00:00Z' });
    const data = f.window(); assert.equal(data.items.filter(item => item.source === 'personal').length, 1); assert.equal(data.items.find(item => item.source === 'task')?.startsAt, task.dueAt); assert.equal(data.items.find(item => item.source === 'task')?.endsAt, null);
    assert.equal(data.items.find(item => item.source === 'task')?.marker, true); assert.equal(data.items.some(item => item.title === '全天活动'), false);
    assert.equal(f.window('2026-10-02', '2026-10-04').items.filter(item => item.sourceId === task.id).length, 2);
  });
  it('个人日程更新、取消、版本冲突、幂等与跨用户写保护', t => {
    const f = fixture(t), key = academicId('key'), body = { title: '个人安排', timing: { kind: 'all_day', startDate: '2026-10-03', endDateExclusive: '2026-10-04', timezone: 'Asia/Shanghai' } };
    const first = f.service.write(f.actor, 'create', '', body, key), replay = f.service.write(f.actor, 'create', '', body, key); assert.equal(first.id, replay.id);
    assert.throws(() => f.service.write(f.actor, 'create', '', { ...body, title: '其他' }, key), code('IDEMPOTENCY_CONFLICT'));
    assert.throws(() => f.service.write(f.actors[1]!, 'update', first.id, { expectedVersion: 1, title: '越权' }, academicId('key')), code('NOT_FOUND'));
    const edited = f.service.write(f.actor, 'update', first.id, { expectedVersion: first.version, title: '修改成功' }, academicId('key')); assert.equal(edited.version, 2);
    assert.throws(() => f.service.write(f.actor, 'update', first.id, { expectedVersion: 1, title: '覆盖' }, academicId('key')), code('VERSION_CONFLICT'));
    const cancelKey = academicId('key'), cancelled = f.service.write(f.actor, 'cancel', first.id, { expectedVersion: 2 }, cancelKey); assert.equal(cancelled.status, 'cancelled'); assert.deepEqual(f.service.write(f.actor, 'cancel', first.id, { expectedVersion: 2 }, cancelKey), cancelled);
    assert.equal(f.window().items[0]?.editable, false);
  });
  it('全天事件以来源时区的排他边界聚合，不依赖浏览器日期猜测', t => {
    const f = fixture(t);
    f.service.write(f.actor, 'create', '', { title: '纽约全天', timing: { kind: 'all_day', startDate: '2026-10-02', endDateExclusive: '2026-10-03', timezone: 'America/New_York' } }, academicId('key'));
    const nextDay = f.window().items[0]!;
    assert.equal(nextDay.title, '纽约全天'); assert.equal(nextDay.startDate, '2026-10-02'); assert.equal(nextDay.endDateExclusive, '2026-10-04');
    assert.equal(f.window('2026-10-04', '2026-10-05').items.length, 0);
    assert.throws(() => f.service.write(f.actor, 'create', '', { title: '消失日期', timing: { kind: 'all_day', startDate: '2011-12-30', endDateExclusive: '2011-12-31', timezone: 'Pacific/Apia' } }, academicId('key')), code('VALIDATION_FAILED'));
  });
  it('任务计划与截止按本人归属聚合，完成状态与课程模块一致', t => {
    const f = fixture(t), task = f.create<Task>('task', { title: '完成报告', plannedDate: '2026-10-03' });
    assert.equal(f.window().tasks[0]?.id, task.id);
    f.database.withTransaction(() => f.service.academic.transition(task.id, f.actor.userId, 'complete', task.version));
    assert.equal(f.window().tasks[0]?.status, 'done');
    assert.equal(f.service.window(f.actors[1]!.userId, { from: '2026-10-03', to: '2026-10-04' }).tasks.length, 0);
  });
  it('只有开始时间的任务也进入当天快捷安排，开始和截止不伪造成连续占用', t => {
    const f = fixture(t), task = f.create<Task>('task', { title: '开始阅读', startsAt: '2026-10-03T01:00:00Z', dueAt: '2026-10-04T02:00:00Z' });
    const start = f.window().items.find(item => item.sourceId === task.id)!;
    assert.equal(start.taskTiming, 'start'); assert.equal(start.marker, true); assert.equal(start.endsAt, null);
    assert.equal(f.window().tasks.length, 1);
    const deadline = f.window('2026-10-04', '2026-10-05').items.find(item => item.sourceId === task.id)!;
    assert.equal(deadline.taskTiming, 'deadline');
  });
  it('只聚合成员可见已发布活动，不泄露草稿和其他组织活动', t => {
    const f = fixture(t), org = f.create<{ id: string }>('organization', { name: '计算机协会' });
    const future = new Date(Date.now() + 86400000), date = academicLocalParts(future).date;
    const time = { startsAt: future.toISOString(), endsAt: new Date(future.getTime() + 7200000).toISOString(), timezone: 'Asia/Shanghai' };
    f.database.withTransaction(() => f.service.organizations.createActivity(org.id, f.actor.userId, { title: '公开讲座', time, status: 'published', location: '图书馆' }));
    f.database.withTransaction(() => f.service.organizations.createActivity(org.id, f.actor.userId, { title: '未发布', time, status: 'draft' }));
    assert.equal(f.window(date, addAcademicDays(date, 2)).items.filter(item => item.source === 'activity').length, 1);
    assert.equal(f.service.window(f.actors[1]!.userId, { from: date, to: addAcademicDays(date, 2) }).items.length, 0);
  });
  it('非法时间/字段与超过90天窗口拒绝，90天边界支持', t => {
    const f = fixture(t); assert.throws(() => f.event('无效', '2026-10-03T02:00:00Z', '2026-10-03T01:00:00Z'), code('VALIDATION_FAILED'));
    assert.throws(() => f.window('2026-10-03', '2027-10-03'), code('VALIDATION_FAILED')); assert.equal(f.window('2026-10-03', '2027-01-01').items.length, 0);
    assert.throws(() => f.service.write(f.actor, 'create', '', { title: '越权', ownerUserId: 'other', timing: { kind: 'all_day', startDate: '2026-10-03', endDateExclusive: '2026-10-04', timezone: 'Asia/Shanghai' } }, academicId('key')));
    assert.equal(f.db.prepare('SELECT count(*) n FROM calendar_events').get()?.n, 0);
  });
  it('真实HTTP认证、创建后重读数据库、分页与会话撤销', async t => {
    const f = fixture(t), app = express(); app.use(express.json()); app.use(createCalendarRouter(f.service));
    const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
    const addr = server.address(); assert.ok(addr && typeof addr !== 'string'); const root = `http://127.0.0.1:${addr.port}`, headers = { Authorization: `Bearer ${f.tokens[0]!.accessToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': academicId('key') };
    assert.equal((await fetch(`${root}/api/v1/calendar/window?from=2026-10-03&to=2026-10-04`)).status, 401);
    const response = await fetch(root + '/api/v1/calendar-events', { method: 'POST', headers, body: JSON.stringify({ title: 'HTTP日程', typeName: '实验', timing: { kind: 'all_day', startDate: '2026-10-03', endDateExclusive: '2026-10-04', timezone: 'Asia/Shanghai' } }) }); assert.equal(response.status, 201);
    const event = (await response.json() as { data: CalendarEvent }).data; assert.equal(new CalendarService(f.database).get(event.id, f.actor.userId).title, 'HTTP日程');
    assert.equal((await fetch(root + '/api/v1/calendar/event-types')).status, 401);
    assert.deepEqual((await (await fetch(root + '/api/v1/calendar/event-types', { headers })).json() as { data: { items: string[] } }).data.items, ['实验']);
    assert.deepEqual((await (await fetch(root + '/api/v1/calendar/event-types', { headers: { Authorization: `Bearer ${f.tokens[1]!.accessToken}` } })).json() as { data: { items: string[] } }).data.items, []);
    const window = await fetch(`${root}/api/v1/calendar/window?from=2026-10-03&to=2026-10-04`, { headers }); assert.equal((await window.json() as { data: CalendarWindow }).data.items[0]?.sourceId, event.id);
    f.event(); const page = await fetch(`${root}/api/v1/calendar/occurrences?from=2026-10-03&to=2026-10-04&limit=1`, { headers }); const data = (await page.json() as { data: { items: unknown[]; hasMore: boolean; nextCursor: string } }).data; assert.equal(data.items.length, 1); assert.equal(data.hasMore, true);
    assert.equal((await fetch(`${root}/api/v1/calendar/occurrences?from=2026-10-04&to=2026-10-05&limit=1&cursor=${encodeURIComponent(data.nextCursor)}`, { headers })).status, 409);
    f.repository.revokeAuthSession(f.tokens[0]!.sessionId!); assert.equal((await fetch(`${root}/api/v1/calendar/window?from=2026-10-03&to=2026-10-04`, { headers })).status, 401);
  });
});

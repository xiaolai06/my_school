import { Router, type Request, type Response } from 'express';
import { z, taskReminderInput, taskReminderDto, type Task, type TaskReminder, type Project } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { AcademicError, AcademicService } from './service.js';
import { academicDigest, academicId, academicNow, parseAcademicJson } from './repository.js';

/** One reminder per actor/task. Authorization is rechecked on every read, write and replay. */
export class TaskReminderService {
  constructor(readonly academic: AcademicService, readonly clock = () => Date.now()) {}
  anchor(task: Task, user: string) {
    const membership = task.scope.kind === 'organization' ? this.academic.member(user, task.scope.organizationId) : null;
    const project = task.projectId ? this.academic.get<Project>('project', task.projectId, user) : null;
    const owner = project?.ownerUserId;
    const contacts = owner && owner !== user ? this.academic.contacts(user).filter(contact => contact.requesterUserId === owner || contact.recipientUserId === owner).map(contact => [contact.id,contact.version,contact.state]).sort() : [];
    const teams = owner && owner !== user ? this.academic.organizations(user).filter(org => this.academic.member(owner,org)).map(org => [org,this.academic.member(user,org)?.version,this.academic.member(owner,org)?.version]).sort() : [];
    return academicDigest([task.dueAt,task.assigneeId,task.scope,membership?.id,membership?.version,project?.memberIds,contacts,teams]);
  }
  record(taskId: string, user: string) {
    const row = this.academic.db.queryOne<{ dto: string; due_anchor: string | null }>('SELECT dto,due_anchor FROM task_reminders WHERE task_id=? AND owner_user_id=?', taskId, user);
    return row ? { value: taskReminderDto.parse(parseAcademicJson(row.dto)), anchor: row.due_anchor } : null;
  }
  list(user: string): TaskReminder[] {
    return this.academic.db.withTransaction(() => {
      const result: TaskReminder[] = [];
      const rows = this.academic.db.getDb().prepare('SELECT task_id FROM task_reminders WHERE owner_user_id=? LIMIT 10001').all(user);
      if (rows.length > 10000) throw new AcademicError('VALIDATION_FAILED','提醒超出当前读取范围，请先清理旧提醒');
      for (const row of rows) {
        let task: Task;
        try { task = this.academic.get<Task>('task', String(row.task_id), user); }
        catch (error) { if (error instanceof AcademicError && error.code === 'NOT_FOUND') continue; throw error; }
        const record = this.record(task.id, user)!;
        let value = record.value;
        if (value.state === 'active' && (['done', 'cancelled'].includes(task.status) || record.anchor !== this.anchor(task,user))) {
          value = { ...value, state: 'cancelled', version: value.version + 1, updatedAt: academicNow() };
          this.persist(value, this.anchor(task,user));
        }
        result.push(value);
      }
      return result;
    });
  }
  persist(value: TaskReminder, anchor: string | null) {
    this.academic.db.execute('INSERT INTO task_reminders VALUES (?,?,?,?,?,?) ON CONFLICT(task_id,owner_user_id) DO UPDATE SET due_anchor=excluded.due_anchor,version=excluded.version,dto=excluded.dto', value.id, value.taskId, value.ownerUserId, anchor, value.version, JSON.stringify(value));
  }
  write(taskId: string, user: string, input: unknown, key: string, acknowledge = false): TaskReminder {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new AcademicError('VALIDATION_FAILED', '请提供有效的 Idempotency-Key');
    const body = acknowledge ? z.object({ expectedVersion: z.number().int().positive() }).strict().parse(input) : taskReminderInput.parse(input);
    const operation = acknowledge ? 'ack' : 'set';
    return this.academic.db.withTransaction(() => {
      const task = this.academic.get<Task>('task', taskId, user);
      const digest = academicDigest(body);
      const cached = this.academic.db.queryOne<{ digest: string; response: string }>('SELECT digest,response FROM task_reminder_requests WHERE owner_user_id=? AND operation=? AND task_id=? AND key=?', user, operation, taskId, key);
      if (cached) {
        if (digest !== cached.digest) throw new AcademicError('IDEMPOTENCY_CONFLICT', '相同请求标识不能提交不同内容', 409);
        return taskReminderDto.parse(parseAcademicJson(cached.response));
      }
      const current = this.record(taskId, user);
      if ((current?.value.version ?? 0) !== body.expectedVersion) throw new AcademicError('VERSION_CONFLICT', '提醒已被更新，请重新读取后核对', 409);
      let value: TaskReminder;
      if (acknowledge) {
        if (!current || current.value.state !== 'active' || !current.value.triggerAt || Date.parse(current.value.triggerAt) > this.clock() || current.anchor !== this.anchor(task,user) || ['done','cancelled'].includes(task.status)) throw new AcademicError('VALIDATION_FAILED', '没有到时的有效提醒可确认');
        value = { ...current.value, state: 'acknowledged', acknowledgedAt: academicNow(), updatedAt: academicNow(), version: current.value.version + 1 };
      } else {
        const fields = taskReminderInput.parse(body);
        if (fields.triggerAt && (Date.parse(fields.triggerAt) <= this.clock() || ['done','cancelled'].includes(task.status))) throw new AcademicError('VALIDATION_FAILED', '提醒时间须在未来，且任务尚未结束');
        value = taskReminderDto.parse({ id: current?.value.id ?? academicId('taskreminder'), taskId, ownerUserId: user, version: (current?.value.version ?? 0) + 1, triggerAt: fields.triggerAt, note: fields.note, state: fields.triggerAt ? 'active' : 'cancelled', acknowledgedAt: null, updatedAt: academicNow() });
      }
      this.persist(value, this.anchor(task,user));
      this.academic.db.execute('INSERT INTO task_reminder_requests VALUES (?,?,?,?,?,?)', user, operation, taskId, key, digest, JSON.stringify(value));
      return value;
    });
  }
}

export function createTaskReminderRouter(academic: AcademicService) {
  const router = Router(), service = new TaskReminderService(academic);
  const counters = new Map<string,{at:number;count:number}>();
  const handle = (run: (req: Request, user: string) => unknown) => (req: Request, res: Response) => {
    res.setHeader('Cache-Control','private, no-store');
    const meta = { contractVersion: 1, requestId: academicId('req'), serverTime: academicNow(), eventCursor: null };
    try {
      const actor = academic.actor(req.headers.authorization);
      const key = `${actor.userId}:${req.method==='GET'?'read':'write'}`, now = Date.now();
      if (counters.size > 1000) for (const [id,value] of counters) if (now-value.at>60000) counters.delete(id);
      let counter=counters.get(key); if (!counter || now-counter.at>60000) { counter={at:now,count:0}; counters.set(key,counter); }
      if (++counter.count > (req.method==='GET'?240:40)) throw new AcademicError('RATE_LIMITED','操作频繁，请稍后重试',429);
      res.json({ ok: true, data: run(req, actor.userId), meta });
    } catch (error) {
      const known = error instanceof AcademicError || error instanceof ApiError;
      res.status(known ? error.status : error instanceof z.ZodError ? 422 : 500).json({ ok: false, error: { code: known ? error.code : error instanceof z.ZodError ? 'VALIDATION_FAILED' : 'INTERNAL_ERROR', message: known ? error.message : error instanceof z.ZodError ? '请检查提醒内容' : '提醒读取失败' }, meta });
    }
  };
  const id = (req: Request) => z.string().min(1).max(96).parse(req.params.id);
  router.get('/api/v1/task-reminders', handle((_req, user) => ({ items: service.list(user) })));
  router.put('/api/v1/tasks/:id/reminder', handle((req, user) => service.write(id(req), user, req.body, req.header('Idempotency-Key') ?? '')));
  router.post('/api/v1/tasks/:id/reminder/ack', handle((req, user) => service.write(id(req), user, req.body, req.header('Idempotency-Key') ?? '', true)));
  return router;
}

import { Router, type Request, type Response } from 'express';
import { z, academicVersion } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { AcademicService, AcademicError, type AcademicActor, type AcademicKind } from './service.js';
import { academicId, academicNow } from './repository.js';
import { OrganizationService } from '../organizations/service.js';
import { createOrganizationRouter } from '../organizations/routes.js';
import { createTaskReminderRouter } from './task-reminders.js';
const querySchema = z.object({ cursor: z.string().max(4000).optional(), limit: z.coerce.number().int().min(1).max(100).optional(), q: z.string().trim().max(100).optional(), sort: z.enum(['deadline','priority']).optional(), priority: z.enum(['low','normal','high','urgent','none']).optional(), category: z.string().trim().max(50).optional(), termId: z.string().max(96).optional(), courseId: z.string().max(96).optional(), projectId: z.string().max(96).optional(), activityId: z.string().max(96).optional(), parentId: z.string().max(96).optional(), organizationId: z.string().max(96).optional(), status: z.enum(['active','completed','archived','open','in_progress','submitted','done','cancelled']).optional(), kind: z.enum(['task','project_task','assignment','exam']).optional(), view: z.enum(['all','today','upcoming','completed']).optional(), from: z.string().optional(), to: z.string().optional() }).strict();

export function createAcademicRouter(service = new AcademicService()): Router {
  const router = Router();
  router.use(createOrganizationRouter(new OrganizationService(service.db, service)));
  router.use(createTaskReminderRouter(service));
  const counters = new Map<string, { at: number; count: number }>();
  const id = (value: unknown) => z.string().min(1).max(96).parse(value);
  const handle = (_operation: string, run: (req: Request, actor: AcademicActor) => unknown, status = 200) => (req: Request, res: Response) => {
    const meta = { contractVersion: 1, requestId: academicId('req'), serverTime: academicNow(), eventCursor: null };
    res.set('Cache-Control','private, no-store');res.vary('Authorization');
    try {
      const actor = service.actor(req.headers.authorization);
      const counterKey = `${actor.userId}:${req.method === 'GET' ? 'read' : 'write'}`;
      if (counters.size > 1000) for (const [key, value] of counters) if (Date.now() - value.at > 60000) counters.delete(key);
      let counter = counters.get(counterKey);
      if (!counter || Date.now() - counter.at > 60000) { counter = { at: Date.now(), count: 0 }; counters.set(counterKey, counter); }
      if (++counter.count > (req.method === 'GET' ? 240 : 40)) throw new AcademicError('RATE_LIMITED', '操作较频繁，请稍后重试', 429);
      res.status(status).json({ ok: true, data: run(req, actor), meta });
    } catch (error) {
      const known = error instanceof AcademicError || error instanceof ApiError;
      const fields = error instanceof z.ZodError ? Object.fromEntries(error.issues.map(issue => [issue.path.join('.') || 'form', issue.message])) : known ? error.fields : undefined;
      res.status(known ? error.status : error instanceof z.ZodError ? 422 : 500).json({ ok: false, error: { code: known ? error.code : error instanceof z.ZodError ? 'VALIDATION_FAILED' : 'INTERNAL_ERROR', message: known ? error.message : error instanceof z.ZodError ? '请检查表单字段' : '数据处理失败，请稍后重试', ...(fields ? { fields } : {}) }, meta });
    }
  };
  const write = (req: Request, actor: AcademicActor, kind: AcademicKind, action: string, target: string, input: Record<string, unknown>, run: () => unknown) => {
    const parent = req.params.courseId ?? req.params.organizationId;
    return service.mutate(actor, `${kind}${parent ? `:${parent}` : ''}.${action}`, kind, target, input, req.header('Idempotency-Key') ?? '', run);
  };
  const resources: [string, AcademicKind][] = [['terms','term'], ['courses','course'], ['projects','project'], ['tasks','task']];
  for (const [path, kind] of resources) {
    router.get(`/api/v1/${path}`, handle(`${kind}.list`, (req, actor) => { const query = querySchema.parse(req.query); return service.page(service.list(kind, actor.userId, query), actor.userId, `${kind}.list`, query); }));
    router.post(`/api/v1/${path}`, handle(`${kind}.create`, (req, actor) => { const body = service.normalize(kind, req.body); return write(req, actor, kind, 'create', '', body, () => service.create(kind, actor.userId, body)); }, 201));
    router.get(`/api/v1/${path}/:id`, handle(`${kind}.get`, (req, actor) => service.get(kind, id(req.params.id), actor.userId)));
    router.patch(`/api/v1/${path}/:id`, handle(`${kind}.update`, (req, actor) => { const target = id(req.params.id), body = service.normalize(kind, req.body, true); return write(req, actor, kind, 'update', target, body, () => service.update(kind, target, actor.userId, body)); }));
    router.delete(`/api/v1/${path}/:id`, handle(`${kind}.delete`, (req, actor) => { const target = id(req.params.id), body = academicVersion.parse(req.body); return write(req, actor, kind, 'delete', target, body, () => service.remove(kind, target, actor.userId, body.expectedVersion)); }));
  }
  for (const [path, kind] of [['rules','rule'], ['exceptions','exception']] as const) {
    router.get(`/api/v1/courses/:courseId/${path}`, handle(`${kind}.list`, (req, actor) => { const courseId = id(req.params.courseId); service.get('course', courseId, actor.userId); const query = { ...querySchema.parse(req.query), courseId }; return service.page(service.list(kind, actor.userId, query), actor.userId, `${kind}.list`, query); }));
    router.post(`/api/v1/courses/:courseId/${path}`, handle(`${kind}.create`, (req, actor) => { const parent = id(req.params.courseId), body = service.normalize(kind, req.body); return write(req, actor, kind, 'create', parent, body, () => service.create(kind, actor.userId, body, parent)); }, 201));
    router.get(`/api/v1/courses/:courseId/${path}/:id`, handle(`${kind}.get`, (req, actor) => { const value = service.get<Record<string, unknown>>(kind, id(req.params.id), actor.userId); if (value.courseId !== req.params.courseId) throw new AcademicError('NOT_FOUND', '记录不存在', 404); return value; }));
    if (kind === 'rule') router.patch(`/api/v1/courses/:courseId/${path}/:id`, handle(`${kind}.update`, (req, actor) => { const target = id(req.params.id), parent = id(req.params.courseId), body = service.normalize(kind, req.body, true); return write(req, actor, kind, 'update', target, body, () => service.update(kind, target, actor.userId, body, parent)); }));
    router.delete(`/api/v1/courses/:courseId/${path}/:id`, handle(`${kind}.delete`, (req, actor) => { const target = id(req.params.id), parent = id(req.params.courseId), body = academicVersion.parse(req.body); return write(req, actor, kind, 'delete', target, body, () => service.remove(kind, target, actor.userId, body.expectedVersion, parent)); }));
  }
  router.get('/api/v1/course-rules', handle('rules.list', (req, actor) => { const query = querySchema.parse(req.query); return service.page(service.list('rule', actor.userId, query), actor.userId, 'rules.list', query); }));
  router.get('/api/v1/course-occurrences', handle('occurrences.list', (req, actor) => { const query = querySchema.parse(req.query); return service.page(service.occurrences(actor.userId, query), actor.userId, 'occurrences.list', query); }));
  for (const action of ['start','complete','cancel','restore']) router.post(`/api/v1/tasks/:id/${action}`, handle(`task.${action}`, (req, actor) => {
    const target = id(req.params.id); const body = academicVersion.extend({ note: z.string().max(2000).optional() }).parse(req.body);
    return write(req, actor, 'task', action, target, body, () => service.transition(target, actor.userId, action, body.expectedVersion));
  }));
  router.get('/api/v1/projects/:id/members', handle('project.members', (req, actor) => { const target = id(req.params.id), query = querySchema.parse(req.query); return service.page(service.projectPeople(target, actor.userId), actor.userId, `project.members:${target}`, query); }));
  router.get('/api/v1/people', handle('people.list', (req, actor) => { const query = querySchema.parse(req.query); const items = service.people(actor.userId).filter(person => !query.q || person.name.includes(query.q)); return service.page(items, actor.userId, 'people.list', query); }));
  router.get('/api/v1/contacts', handle('contact.list', (req, actor) => { const query = querySchema.parse(req.query); return service.page(service.contacts(actor.userId), actor.userId, 'contact.list', query); }));
  router.post('/api/v1/contacts', handle('contact.create', (req, actor) => { const body = service.normalize('contact', req.body); return write(req, actor, 'contact', 'create', '', body, () => service.create('contact', actor.userId, body)); }, 201));
  for (const accept of [true, false]) router.post(`/api/v1/contacts/:id/${accept ? 'accept' : 'decline'}`, handle('contact.respond', (req, actor) => { const target = id(req.params.id), body = academicVersion.parse(req.body); return write(req, actor, 'contact', accept ? 'accept' : 'decline', target, body, () => service.acceptContact(target, actor.userId, body.expectedVersion, accept)); }));
  router.delete('/api/v1/contacts/:id', handle('contact.delete', (req, actor) => { const target = id(req.params.id), body = academicVersion.parse(req.body); return write(req, actor, 'contact', 'delete', target, body, () => service.remove('contact', target, actor.userId, body.expectedVersion)); }));
  return router;
}

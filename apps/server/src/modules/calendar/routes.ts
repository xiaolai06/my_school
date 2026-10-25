import { Router, type Request, type Response } from 'express';
import { z, calendarQuery } from '@orulink/shared';
import { CalendarService } from './service.js';
import { AcademicError, type AcademicActor } from '../academics/service.js';
import { academicId, academicNow } from '../academics/repository.js';
import { ApiError } from '../../lib/http.js';
export function createCalendarRouter(service = new CalendarService()): Router {
  const router = Router(), counters = new Map<string, { at: number; count: number }>();
  const handle = (run: (req: Request, actor: AcademicActor) => unknown, status = 200) => (req: Request, res: Response) => {
    const meta = { contractVersion: 1, requestId: academicId('req'), serverTime: academicNow(), eventCursor: null };
    res.set('Cache-Control','private, no-store');res.vary('Authorization');
    try {
      const actor = service.academic.actor(req.headers.authorization), key = `${actor.userId}:${req.method === 'GET' ? 'read' : 'write'}`;
      if (counters.size > 1000) for (const [id, counter] of counters) if (Date.now() - counter.at > 60000) counters.delete(id);
      let counter = counters.get(key);
      if (!counter || Date.now() - counter.at > 60000) { counter = { at: Date.now(), count: 0 }; counters.set(key, counter); }
      if (++counter.count > (req.method === 'GET' ? 240 : 40)) throw new AcademicError('RATE_LIMITED', '操作较频繁，请稍后重试', 429);
      res.status(status).json({ ok: true, data: run(req, actor), meta });
    } catch (error) {
      const known = error instanceof AcademicError || error instanceof ApiError;
      const fields = error instanceof z.ZodError ? Object.fromEntries(error.issues.map(issue => [issue.path.join('.') || 'form', issue.message])) : known ? error.fields : undefined;
      res.status(known ? error.status : error instanceof z.ZodError ? 422 : 500).json({ ok: false, error: { code: known ? error.code : error instanceof z.ZodError ? 'VALIDATION_FAILED' : 'INTERNAL_ERROR', message: known ? error.message : error instanceof z.ZodError ? '请检查日程字段' : '日历读取失败，请稍后重试', ...(fields ? { fields } : {}) }, meta });
    }
  };
  const id = (req: Request) => z.string().min(1).max(96).parse(req.params.id);
  router.get('/api/v1/calendar/window', handle((req, actor) => service.window(actor.userId, req.query)));
  router.get('/api/v1/calendar/event-types', handle((req, actor) => ({ items: service.eventTypes(actor.userId) })));
  router.get('/api/v1/calendar/occurrences', handle((req, actor) => {
    const query = calendarQuery.parse(req.query), data = service.window(actor.userId, query);
    return service.academic.page(data.items, actor.userId, 'calendar.occurrences', query);
  }));
  router.get('/api/v1/calendar-events', handle((req, actor) => {
    const query = z.object({ cursor: z.string().max(4000).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).strict().parse(req.query);
    return service.academic.page(service.list(actor.userId), actor.userId, 'calendar.events', query);
  }));
  router.get('/api/v1/calendar-events/:id', handle((req, actor) => service.get(id(req), actor.userId)));
  router.post('/api/v1/calendar-events', handle((req, actor) => service.write(actor, 'create', '', req.body, req.header('Idempotency-Key') ?? ''), 201));
  router.patch('/api/v1/calendar-events/:id', handle((req, actor) => service.write(actor, 'update', id(req), req.body, req.header('Idempotency-Key') ?? '')));
  router.post('/api/v1/calendar-events/:id/cancel', handle((req, actor) => service.write(actor, 'cancel', id(req), req.body, req.header('Idempotency-Key') ?? '')));
  return router;
}

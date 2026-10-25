import { randomUUID } from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import {
  z, journalIdSchema, journalFilterSchema, journalCreateSchema, journalPatchSchema,
  journalPreferencesPatchSchema, journalUploadSchema, versionInputSchema, JOURNAL_MAX_IMAGE_BYTES, type ZodTypeAny,
} from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { asyncHandler } from '../../middleware/error.js';
import { JournalService, journalParse } from './service.js';

/** Mount only the known journal/upload paths; never authenticate unrelated /api/v1 routes here. */
export function createJournalRouter(service = new JournalService()): Router {
  const root = Router(); const journal = Router(); let activeUploads = 0;
  const counters = new Map<string, { start: number; count: number }>();
  const owner = (res: Response) => res.locals.journalOwner as string;
  const meta = (user: string) => ({ contractVersion: 1, requestId: `req_${randomUUID()}`, serverTime: new Date(service.now()).toISOString(), eventCursor: service.eventCursor(user) });
  journal.use((req, res, next) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      const user = service.actor(req.headers.authorization); res.locals.journalOwner = user;
      const now = service.now(); const key = `${user}:${req.method === 'GET' ? 'read' : 'write'}`;
      for (const [name, bucket] of counters) if (now - bucket.start >= 60_000) counters.delete(name);
      const bucket = counters.get(key) ?? { start: now, count: 0 }; bucket.count++; counters.set(key, bucket);
      if (bucket.count > (req.method === 'GET' ? 300 : 90)) throw new ApiError('RATE_LIMITED');
      next();
    } catch (error) { next(error); }
  });
  const id = (req: Request) => journalParse(journalIdSchema, req.params.id);
  const read = (action: (req: Request, user: string) => unknown) => asyncHandler((req, res) => {
    const payload = service.db.withTransaction(() => ({ ok: true, data: action(req, owner(res)), meta: meta(owner(res)) }));
    res.json(payload);
  });
  const write = (action: (req: Request, user: string) => unknown, schema: ZodTypeAny, status = 200) => asyncHandler((req, res) => {
    const user = owner(res);
    req.body = journalParse(schema, req.body); // Normalize before fingerprinting/replay lookup.
    const payload = service.db.withTransaction(() => {
      const data = service.write(user, req.header('Idempotency-Key') ?? '', `${req.method}:${req.path}`, req.body, () => action(req, user));
      return { ok: true, data, meta: meta(user) };
    });
    res.status(status).json(payload);
  });
  journal.get('/journal-overview', read((req, user) => {
    const query = journalParse(z.object({ month: z.string().optional() }).strict(), req.query);
    return service.overview(user, query.month);
  }));
  journal.get('/journal-preferences', read((_req, user) => service.preferences(user)));
  journal.patch('/journal-preferences', write((req, user) => service.setPreferences(user, journalParse(journalPreferencesPatchSchema, req.body)), journalPreferencesPatchSchema));
  journal.get('/journal-entries', read((req, user) => service.list(user, journalParse(journalFilterSchema, req.query))));
  journal.post('/journal-entries', write((req, user) => service.create(user, journalParse(journalCreateSchema, req.body)), journalCreateSchema, 201));
  journal.get('/journal-entries/:id', read((req, user) => service.get(user, id(req))));
  journal.patch('/journal-entries/:id', write((req, user) => service.update(user, id(req), journalParse(journalPatchSchema, req.body)), journalPatchSchema));
  journal.delete('/journal-entries/:id', write((req, user) => service.delete(user, id(req), journalParse(versionInputSchema, req.body).expectedVersion), versionInputSchema));
  journal.post('/journal-entries/:id/restore', write((req, user) => service.restore(user, id(req), journalParse(versionInputSchema, req.body).expectedVersion), versionInputSchema));
  journal.get('/journal-entries/:id/versions', read((req, user) => {
    const query = journalParse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().max(2048).optional() }).strict(), req.query);
    return service.versions(user, id(req), query.limit, query.cursor);
  }));
  journal.post('/uploads', write((req, user) => { service.media.purge(user); return service.media.reserve(user, journalParse(journalUploadSchema, req.body)); }, journalUploadSchema, 201));
  journal.get('/uploads/:id', read((req, user) => service.media.getUpload(user, id(req))));
  journal.put('/uploads/:id/content', (req, res, next) => {
    try {
      const ticket = service.media.getUpload(owner(res), id(req)); // Reject foreign/expired tickets before allocating bytes.
      if (ticket.state === 'expired') throw new ApiError('NOT_FOUND', { message: '图片上传已过期，请重新上传' });
      const declaredLength = req.header('Content-Length');
      if (declaredLength && Number(declaredLength) > JOURNAL_MAX_IMAGE_BYTES) throw new ApiError('UPLOAD_TOO_LARGE');
      if ((declaredLength && Number(declaredLength) !== ticket.sizeBytes) || req.header('X-Content-Sha256') !== ticket.sha256) throw new ApiError('MEDIA_INVALID', { message: '图片长度或 SHA-256 与上传票据不一致' });
      if (req.is('application/octet-stream') !== 'application/octet-stream') throw new ApiError('MEDIA_INVALID', { message: '图片字节须使用 application/octet-stream' });
      if (activeUploads >= 2) throw new ApiError('RATE_LIMITED', { message: '图片处理繁忙，请稍后重试' });
      activeUploads++;
      let released = false; let decoding = false;
      const release = () => { if (!released) { released = true; activeUploads--; } };
      res.locals.journalBeginUpload = () => { decoding = true; };
      res.locals.journalReleaseUpload = release;
      // A disconnected client must not free a decoder slot while sharp is still running.
      const releaseTransport = () => { if (!decoding) release(); };
      res.once('finish', releaseTransport); res.once('close', releaseTransport);
      next();
    } catch (error) { next(error); }
  }, express.raw({ type: 'application/octet-stream', limit: JOURNAL_MAX_IMAGE_BYTES }), asyncHandler(async (req, res) => {
    const user = owner(res);
    (res.locals.journalBeginUpload as () => void)();
    try {
      const data = await service.media.put(user, id(req), req.body as Buffer, req.header('X-Content-Sha256') ?? '', () => { service.actor(req.headers.authorization); });
      if (!res.destroyed) res.json({ ok: true, data, meta: meta(user) });
    } finally { (res.locals.journalReleaseUpload as () => void)(); }
  }));
  journal.post('/uploads/:id/complete', write((req, user) => service.media.complete(user, id(req), journalParse(versionInputSchema, req.body).expectedVersion), versionInputSchema));
  journal.get('/journal-media/:id', read((req, user) => service.media.get(user, id(req))));
  journal.get('/journal-media/:id/content', asyncHandler((req, res) => {
    const bytes = service.media.content(owner(res), id(req));
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }).send(bytes);
  }));
  root.use('/api/v1', (req, res, next) => {
    if (/^\/(journal-entries|journal-overview|journal-preferences|journal-media|uploads)(\/|$)/.test(req.path)) journal(req, res, next);
    else next();
  });
  return root;
}

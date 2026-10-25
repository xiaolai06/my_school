import { randomUUID } from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import { z, resourceIdSchema, resourceCreateSchema, resourcePatchSchema, achievementCreateSchema, achievementPatchSchema, resourceFolderCreateSchema, resourceFolderPatchSchema, resourceImageUploadSchema, versionInputSchema, RESOURCE_MAX_IMAGE_BYTES, type ZodTypeAny } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { asyncHandler } from '../../middleware/error.js';
import { ResourceService, resourceParse } from './service.js';

export function createResourceRouter(service = new ResourceService()): Router {
  const root = Router(), router = Router(); let activeUploads = 0;
  const counters = new Map<string, { start: number; count: number }>();
  const owner = (res: Response) => res.locals.resourceOwner as string;
  const id = (req: Request) => resourceParse(resourceIdSchema, req.params.id);
  const meta = (user: string) => ({ contractVersion: 1, requestId: `req_${randomUUID()}`, serverTime: new Date(service.now()).toISOString(), eventCursor: service.eventCursor(user) });
  router.use((req, res, next) => {
    try {
      const user = service.actor(req.headers.authorization); res.locals.resourceOwner = user; res.set('Cache-Control', 'private, no-store');
      const at = service.now(), key = `${user}:${req.method === 'GET' ? 'read' : 'write'}`;
      for (const [name, bucket] of counters) if (at - bucket.start >= 60000) counters.delete(name);
      const bucket = counters.get(key) ?? { start: at, count: 0 }; bucket.count++; counters.set(key, bucket);
      if (bucket.count > (req.method === 'GET' ? 300 : 90)) throw new ApiError('RATE_LIMITED');
      next();
    } catch (error) { next(error); }
  });
  const read = (action: (req: Request, user: string) => unknown) => asyncHandler((req, res) => {
    res.json(service.db.withTransaction(() => ({ ok: true, data: action(req, owner(res)), meta: meta(owner(res)) })));
  });
  const write = (schema: ZodTypeAny, action: (req: Request, user: string) => unknown, status = 200) => asyncHandler((req, res) => {
    req.body = resourceParse(schema, req.body);
    const user = owner(res);
    res.status(status).json(service.db.withTransaction(() => ({ ok: true, data: service.write(user, `${req.method}:${req.path}`, req.header('Idempotency-Key') ?? '', req.body, () => action(req, user)), meta: meta(user) })));
  });
  const emptyQuery = (req: Request) => resourceParse(z.object({}).strict(), req.query);
  router.get('/resource-workspace', read((req, user) => { emptyQuery(req); return service.workspace(user); }));
  router.get('/resources', read((req, user) => service.listResources(user, req.query)));
  router.post('/resources', write(resourceCreateSchema, (req, user) => service.createResource(user, req.body), 201));
  router.get('/resources/:id', read((req, user) => service.getResource(user, id(req))));
  router.patch('/resources/:id', write(resourcePatchSchema, (req, user) => service.updateResource(user, id(req), req.body)));
  router.delete('/resources/:id', write(versionInputSchema, (req, user) => service.deleteRecord(user, id(req), req.body.expectedVersion, 'resource')));
  router.get('/achievements', read((req, user) => service.listAchievements(user, req.query)));
  router.post('/achievements', write(achievementCreateSchema, (req, user) => service.createAchievement(user, req.body), 201));
  router.get('/achievements/:id', read((req, user) => service.getAchievement(user, id(req))));
  router.patch('/achievements/:id', write(achievementPatchSchema, (req, user) => service.updateAchievement(user, id(req), req.body)));
  router.delete('/achievements/:id', write(versionInputSchema, (req, user) => service.deleteRecord(user, id(req), req.body.expectedVersion, 'achievement')));
  router.get('/resource-folders', read((req, user) => { emptyQuery(req); return { items: service.folders(user), nextCursor: null, hasMore: false }; }));
  router.post('/resource-folders', write(resourceFolderCreateSchema, (req, user) => service.createFolder(user, req.body), 201));
  router.patch('/resource-folders/:id', write(resourceFolderPatchSchema, (req, user) => service.updateFolder(user, id(req), req.body)));
  router.delete('/resource-folders/:id', write(versionInputSchema, (req, user) => service.deleteFolder(user, id(req), req.body.expectedVersion)));
  router.post('/resource-image-uploads', write(resourceImageUploadSchema, (req, user) => { service.images.purge(user); return service.images.reserve(user, req.body); }, 201));
  router.get('/resource-image-uploads/:id', read((req, user) => service.images.getUpload(user, id(req))));
  router.put('/resource-image-uploads/:id/content', (req, res, next) => {
    try {
      const ticket = service.images.getUpload(owner(res), id(req));
      if (ticket.state === 'expired') throw new ApiError('NOT_FOUND');
      const length = req.header('Content-Length');
      if (length && Number(length) > RESOURCE_MAX_IMAGE_BYTES) throw new ApiError('UPLOAD_TOO_LARGE');
      if ((length && Number(length) !== ticket.sizeBytes) || req.header('X-Content-Sha256') !== ticket.sha256 || req.is('application/octet-stream') !== 'application/octet-stream') throw new ApiError('MEDIA_INVALID', { message: '展示图片长度、摘要或 Content-Type 不匹配' });
      if (activeUploads >= 2) throw new ApiError('RATE_LIMITED', { message: '图片校验繁忙，请稍后重试' });
      activeUploads++; let released = false, decoding = false;
      const release = () => { if (!released) { released = true; activeUploads--; } };
      res.locals.resourceBeginUpload = () => { decoding = true; }; res.locals.resourceReleaseUpload = release;
      const releaseTransport = () => { if (!decoding) release(); };
      res.once('close', releaseTransport); res.once('finish', releaseTransport); next();
    } catch (error) { next(error); }
  }, express.raw({ type: 'application/octet-stream', limit: RESOURCE_MAX_IMAGE_BYTES }), asyncHandler(async (req, res) => {
    const user = owner(res); (res.locals.resourceBeginUpload as () => void)();
    try {
      const data = await service.images.put(user, id(req), req.body as Buffer, req.header('X-Content-Sha256') ?? '', () => { service.actor(req.headers.authorization); });
      if (!res.destroyed) res.json({ ok: true, data, meta: meta(user) });
    } finally { (res.locals.resourceReleaseUpload as () => void)(); }
  }));
  router.post('/resource-image-uploads/:id/complete', write(versionInputSchema, (req, user) => service.images.complete(user, id(req), req.body.expectedVersion)));
  router.get('/resource-images/:id', read((req, user) => service.images.get(user, id(req))));
  router.get('/resource-images/:id/content', asyncHandler((req, res) => { res.set({ 'Content-Type': 'image/webp', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }).send(service.images.content(owner(res), id(req))); }));
  root.use('/api/v1', (req, res, next) => {
    if (/^\/(resources|achievements|resource-folders|resource-workspace|resource-image-uploads|resource-images)(\/|$)/.test(req.path)) router(req, res, next);
    else next();
  });
  return root;
}

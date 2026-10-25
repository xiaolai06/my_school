import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { ledgerFilterSchema, ledgerIdSchema, versionInputSchema, ledgerDay, type LedgerFilter } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { asyncHandler } from '../../middleware/error.js';
import { LedgerService } from './service.js';

export function createLedgerRouter(service = new LedgerService()): Router {
  const router = Router();
  const counters = new Map<string, { start: number; count: number }>();
  const meta = () => ({ contractVersion: 1, requestId: `req_${randomUUID()}`, serverTime: new Date(service.now()).toISOString(), eventCursor: null });
  router.use((req, res, next) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      const owner = service.actor(req.headers.authorization); res.locals.owner = owner;
      const now = service.now(); const key = `${owner}:${req.method === 'GET' ? 'read' : 'write'}`;
      for (const [id, bucket] of counters) if (now - bucket.start >= 60_000) counters.delete(id);
      const bucket = counters.get(key) ?? { start: now, count: 0 }; bucket.count++; counters.set(key, bucket);
      if (bucket.count > (req.method === 'GET' ? 240 : 60)) throw new ApiError('RATE_LIMITED');
      next();
    } catch (error) { next(error); }
  });
  const filter = (req: Request): LedgerFilter => {
    const today = ledgerDay(new Date(service.now()).toISOString());
    const month = req.query.month;
    if (month !== undefined && (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) throw new ApiError('VALIDATION_FAILED', { message: '月份格式须为 YYYY-MM' });
    if (req.query.timezone !== undefined && req.query.timezone !== 'Asia/Shanghai') throw new ApiError('VALIDATION_FAILED', { message: '当前账本按 Asia/Shanghai 统计' });
    const selectedMonth = typeof month === 'string' ? month : today.slice(0, 7);
    const { month: _month, timezone: _timezone, ...query } = req.query;
    const [year = 0, number = 0] = selectedMonth.split('-').map(Number);
    const endDate = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
    const result = ledgerFilterSchema.safeParse({ startDate: `${selectedMonth}-01`, endDate, ...query });
    if (!result.success) throw new ApiError('VALIDATION_FAILED', { message: result.error.issues[0]?.message });
    return result.data;
  };
  const owner = (res: Response): string => res.locals.owner as string;
  const pathId = (req: Request): string => {
    const result = ledgerIdSchema.safeParse(req.params.id);
    if (!result.success) throw new ApiError('VALIDATION_FAILED', { message: '无效的记录标识' });
    return result.data;
  };
  const version = (req: Request): number => {
    const result = versionInputSchema.safeParse(req.body);
    if (!result.success) throw new ApiError('VALIDATION_FAILED', { message: '删除操作须指定 expectedVersion' });
    return result.data.expectedVersion;
  };
  const read = (action: (req: Request, owner: string) => unknown) => asyncHandler((req, res) => {
    res.json({ ok: true, data: action(req, owner(res)), meta: meta() });
  });
  const write = (action: (req: Request, owner: string) => unknown, status = 200) => asyncHandler((req, res) => {
    const data = service.write(owner(res), req.header('Idempotency-Key') ?? '', `${req.method}:${req.path}`, req.body, () => action(req, owner(res)));
    res.status(status).json({ ok: true, data, meta: meta() });
  });
  router.get('/workspace', read((req, user) => service.workspace(user, filter(req))));
  router.get('/accounts', read((_req, user) => ({ items: service.accounts(user), nextCursor: null, hasMore: false })));
  router.get('/summary', read((req, user) => service.summary(user, filter(req))));
  router.get('/transactions', read((req, user) => service.list(user, filter(req))));
  router.get('/transactions/:id', read((req, user) => service.getEntry(user, pathId(req))));
  router.post('/transactions', write((req, user) => service.createEntry(user, req.body), 201));
  router.patch('/transactions/:id', write((req, user) => service.updateEntry(user, pathId(req), req.body)));
  router.delete('/transactions/:id', write((req, user) => service.deleteEntry(user, pathId(req), version(req))));
  router.get('/budgets', read((_req, user) => ({ items: service.budgets(user), nextCursor: null, hasMore: false })));
  router.get('/budgets/:id', read((req, user) => {
    const budget = service.budgets(user).find(b => b.id === pathId(req)); if (!budget) throw new ApiError('NOT_FOUND'); return budget;
  }));
  router.post('/budgets', write((req, user) => service.createBudget(user, req.body), 201));
  router.patch('/budgets/:id', write((req, user) => service.updateBudget(user, pathId(req), req.body)));
  router.delete('/budgets/:id', write((req, user) => service.deleteBudget(user, pathId(req), version(req))));
  router.get('/shops', read((req, user) => { const range = filter(req); return { items: service.shops(user, range.startDate, range.endDate), nextCursor: null, hasMore: false }; }));
  router.post('/shops', write((req, user) => service.createShop(user, req.body), 201));
  router.patch('/shops/:id', write((req, user) => service.updateShop(user, pathId(req), req.body)));
  router.delete('/shops/:id', write((req, user) => service.deleteShop(user, pathId(req), version(req))));
  return router;
}

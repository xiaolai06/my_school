import { Router, type Request, type Response } from 'express';
import {registerCameraRoutes} from './camera-routes.js';
import { z, commandInputSchema, grantCreateSchema, presentationInputSchema, versionInputSchema, pairingInputSchema, deviceOperationSchema, motionSettingsInput, type DeviceCommand, type DeviceOperation } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import { RobotError } from '../../integrations/robot/RobotClient.js';
import { RobotService, batchSchema, interpretUtterance, serviceAuthentication, type Actor } from './service.js';
import { decode, hash, id, now } from './repository.js';
import { RobotVoiceService } from './voice.js';

const counters = new Map<string, { start: number; count: number }>();
export function createRobotRouter(service = new RobotService(), voice?: RobotVoiceService): Router {
  const root = Router(); const user = Router(); const internal = Router();
  const motionReplays = new Map<string,{digest:string;expires:number;result:Promise<unknown>|null}>();
  const meta = () => ({ contractVersion: 1, requestId: id('req'), serverTime: now(), eventCursor: null });
  const fail = (res: Response, error: unknown) => {
    const code = error instanceof RobotError || error instanceof ApiError ? error.code : error instanceof z.ZodError ? 'VALIDATION_FAILED' : 'INTERNAL_ERROR';
    const status = error instanceof RobotError ? error.status : error instanceof ApiError ? error.status : error instanceof z.ZodError ? 422 : 500;
    res.status(status).json({ ok: false, error: { code, message: error instanceof RobotError || error instanceof ApiError ? error.message : error instanceof z.ZodError ? '提交信息不符合严格接口契约' : '机器人服务内部错误' }, meta: meta() });
  };
  const handle = (fn: (req: Request, actor: Actor) => unknown | Promise<unknown>, status = 200) => (req: Request, res: Response) => {
    void Promise.resolve().then(() => fn(req, res.locals.actor as Actor)).then(data => res.status(status).json({ ok: true, data, meta: meta() })).catch(error => fail(res, error));
  };
  const saveOperation = (actor: Actor, operation: DeviceOperation) => {
    const prior = service.db.queryOne<{ dto: string }>('SELECT dto FROM robot_presentations WHERE id=? AND user_id=?', operation.id, actor.userId);
    const saved = prior ? decode<{ operation?: DeviceOperation }>(prior.dto).operation : undefined;
    if (saved && saved.version > operation.version) return saved;
    service.db.execute('INSERT INTO robot_presentations VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET dto=excluded.dto WHERE user_id=excluded.user_id', operation.id, actor.userId, JSON.stringify({ operationId: operation.id, operation }));
    return operation;
  };
  const ownedOperation = (actor: Actor, operationId: string) => {
    const row = service.db.queryOne<{ dto: string }>('SELECT dto FROM robot_presentations WHERE id=? AND user_id=?', operationId, actor.userId);
    if (!row) throw new RobotError('NOT_FOUND', '操作不存在', 404);
    return decode<{ operation?: DeviceOperation }>(row.dto).operation;
  };
  const getOperation = async (actor: Actor, operationId: string) => {
    const saved = ownedOperation(actor, operationId);
    try {
      const operation = deviceOperationSchema.parse(await service.client.request(`/internal/operations/${encodeURIComponent(operationId)}`));
      if (operation.id !== operationId) throw new RobotError('RUNTIME_INCOMPATIBLE', '连接服务返回了其他操作', 503);
      return saveOperation(actor, operation);
    } catch (error) {
      if (saved?.state === 'unknown') return saved;
      throw error;
    }
  };
  const manage = async (req: Request, actor: Actor, kind: 'pair' | 'application_start' | 'application_stop', path: string, input: Record<string, unknown>) => {
    service.admin(actor);
    const operationId = `op_${hash([actor.userId, kind, req.header('Idempotency-Key')]).slice(0, 32)}`;
    const existing = service.db.queryOne('SELECT id FROM robot_presentations WHERE id=? AND user_id=?', operationId, actor.userId);
    if (existing) return getOperation(actor, operationId);
    const physical = await service.physical();
    if (service.session(actor.userId, actor.sessionId).version !== actor.version) throw new RobotError('SESSION_REVOKED', '操作前登录会话已变更', 401);
    if (physical.mode !== 'real' || physical.connector.stale || physical.connector.state !== 'ready' || physical.runtime.stale || physical.runtime.state !== 'ready') {
      throw new RobotError('RUNTIME_UNAVAILABLE', '请先启动本机连接服务与官方设备运行服务', 503);
    }
    const createdAt = now(), expiresAt = new Date(Date.now() + 90_000).toISOString();
    // Register ownership before the physical request. Lost HTTP replies remain queryable.
    const pending: DeviceOperation = { id: operationId, kind, state: 'unknown', version: 1, createdAt, updatedAt: createdAt, deviceSessionId: null, expiresAt,
      error: { code: 'COMMAND_RESULT_UNKNOWN', message: '操作结果暂未确认，请查询此操作，不要重复提交' } };
    saveOperation(actor, pending);
    try {
      const operation = deviceOperationSchema.parse(await service.client.request(path, { contractVersion: 1, operationId, ...input, ...(kind === 'pair' ? { expiresAt } : {}) }));
      if (operation.id !== operationId || operation.kind !== kind) throw new RobotError('RUNTIME_INCOMPATIBLE', '连接服务操作标识不匹配', 503);
      return saveOperation(actor, operation);
    } catch { return pending; }
  };
  user.use((req, res, next) => {
    try {
      const actor = service.actor(req.headers.authorization); res.locals.actor = actor;
      const key = `${actor.userId}:${req.method === 'GET' ? 'read' : 'write'}`;
      if (counters.size > 1000) for (const [name, value] of counters) if (Date.now() - value.start > 60_000) counters.delete(name);
      const old = counters.get(key); const bucket = old && Date.now() - old.start < 60_000 ? old : { start: Date.now(), count: 0 }; bucket.count += 1; counters.set(key, bucket);
      if (bucket.count > (req.method === 'GET' ? 240 : 30)) throw new RobotError('RATE_LIMITED', '机器人接口操作频率过高，请稍后重试', 429);
      if (req.method !== 'GET' && !/^[A-Za-z0-9._:-]{16,128}$/.test(req.header('Idempotency-Key') ?? '')) throw new RobotError('VALIDATION_FAILED', '写操作必须携带有效 Idempotency-Key', 422);
      next();
    } catch (error) { fail(res, error); }
  });
  internal.use((req, res, next) => { try { serviceAuthentication(req.headers.authorization); next(); } catch (error) { fail(res, error); } });
  if (voice) {
    user.get('/robot/music',handle(async(_req,actor)=>{await voice.status(actor);return voice.music.view(actor);}));
    user.post('/robot/music/play',handle((req,actor)=>voice.music.execute(actor,'play',req.body,req.header('Idempotency-Key')!),202));
    user.post('/robot/music/next',handle((req,actor)=>voice.music.execute(actor,'next',req.body,req.header('Idempotency-Key')!),202));
    user.post('/robot/music/stop',handle((req,actor)=>voice.music.execute(actor,'stop',req.body,req.header('Idempotency-Key')!),202));
    user.get('/robot/voice/gateway', handle((_req, actor) => voice.gateway.settings(actor)));
    user.put('/robot/voice/gateway', handle((req, actor) => voice.gateway.execute(actor, 'settings', req.body, req.header('Idempotency-Key')!)));
    user.post('/robot/voice/gateway/check', handle((req, actor) => voice.gateway.execute(actor, 'check', req.body, req.header('Idempotency-Key')!)));
    user.get('/robot/voice/services', handle((_req, actor) => voice.speech.settings(actor)));
    user.get('/robot/voice/services/system-voices', handle((_req, actor) => voice.speech.voices(actor)));
    user.put('/robot/voice/services', handle((req, actor) => voice.speech.execute(actor, 'settings', req.body, req.header('Idempotency-Key')!)));
    user.post('/robot/voice/services/check', handle((req, actor) => voice.speech.execute(actor, 'check', req.body, req.header('Idempotency-Key')!)));
    user.post('/robot/voice/services/preview', (req, res) => {
      void Promise.resolve().then(() => voice.speech.preview(res.locals.actor as Actor, req.body, req.header('Idempotency-Key')!))
        .then(bytes => res.set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(bytes)).catch(error => fail(res, error));
    });
    user.get('/robot/voice', handle((_req, actor) => voice.status(actor)));
    user.get('/robot/voice/diagnostics', handle((_req, actor) => voice.diagnostics(actor)));
    user.put('/robot/voice/settings', handle((req, actor) => voice.execute(actor, 'settings', req.body, req.header('Idempotency-Key')!)));
    user.post('/robot/voice/prepare', handle((req, actor) => voice.execute(actor, 'prepare', req.body, req.header('Idempotency-Key')!), 202));
    user.post('/robot/voice/start', handle((req, actor) => voice.execute(actor, 'start', req.body, req.header('Idempotency-Key')!), 202));
    user.post('/robot/voice/heartbeat', handle((req, actor) => voice.execute(actor, 'heartbeat', req.body, req.header('Idempotency-Key')!)));
    user.post('/robot/voice/stop', handle((req, actor) => voice.execute(actor, 'stop', req.body, req.header('Idempotency-Key')!), 202));
    user.post('/robot/voice/interrupt', handle((req, actor) => voice.execute(actor, 'interrupt', req.body, req.header('Idempotency-Key')!), 202));
    internal.post('/voice/:id/report', handle(req => voice.report(String(req.params.id), req.body)));
    internal.post('/voice/:id/feedback',handle(req=>voice.feedback(String(req.params.id),req.body)));
    internal.post('/voice/:id/streams/:utteranceId/start', handle(req=>voice.streamStart(String(req.params.id),String(req.params.utteranceId),req.body),202));
    internal.post('/voice/:id/streams/:utteranceId/chunks', handle(req=>{
      if(!Buffer.isBuffer(req.body)||req.headers['content-type']!=='application/octet-stream')throw new RobotError('MEDIA_INVALID','实时输入须为 PCM16 字节',422);
      return voice.streamChunk(String(req.params.id),String(req.params.utteranceId),z.coerce.number().int().positive().parse(req.header('X-Voice-Generation')),z.coerce.number().int().nonnegative().parse(req.header('X-Voice-Sequence')),req.body);
    }));
    internal.post('/voice/:id/streams/:utteranceId/end', handle(req=>voice.streamEnd(String(req.params.id),String(req.params.utteranceId),req.body),202));
    internal.post('/voice/:id/streams/:utteranceId/cancel', handle(req=>voice.streamCancel(String(req.params.id),String(req.params.utteranceId),z.object({generation:z.number().int().positive()}).strict().parse(req.body).generation)));
    internal.post('/voice/:id/streams/:utteranceId/playback', handle(req=>voice.streamPlayback(String(req.params.id),String(req.params.utteranceId),req.body)));
    internal.post('/voice/:id/utterances/:utteranceId', handle(req => {
      if (!Buffer.isBuffer(req.body)) throw new RobotError('MEDIA_INVALID', '语音须以 WAV 上传', 422);
      return voice.utterance(String(req.params.id), String(req.params.utteranceId), z.coerce.number().int().positive().parse(req.header('X-Voice-Generation')), req.body, z.coerce.number().int().nonnegative().parse(req.header('X-Voice-Wake-Sequence')));
    }, 202));
  }
  user.get('/devices/status', handle((_req, actor) => service.status(actor)));
  user.put('/devices/motion/settings', handle(async (req, actor) => {
    service.admin(actor);
    const input=motionSettingsInput.parse(req.body),name=`${actor.userId}:${actor.sessionId}:${req.header('Idempotency-Key')}`,digest=hash(input);
    for(const [key,value] of motionReplays)if(value.expires<=Date.now())motionReplays.delete(key);
    const previous=motionReplays.get(name);
    if(previous&&previous.digest!==digest)throw new RobotError('IDEMPOTENCY_CONFLICT','同一设置请求编号不能用于不同中心角');
    if(previous?.result)return previous.result;
    if(!previous&&motionReplays.size>=512)throw new RobotError('RATE_LIMITED','设置操作过于频繁，请稍后重试',429);
    const replay=previous??{digest,expires:Date.now()+30*60_000,result:null};motionReplays.set(name,replay);
    const result=(async()=>{
      const status=await service.status(actor);
      if(status.stale||status.deviceSessionId!==input.deviceSessionId||!status.grant.scopes.includes('robot.behavior'))throw new RobotError('STATUS_STALE','请先连接设备并授权基础动作',503);
      if(status.motion?.stale||status.motion?.supported!==true)throw new RobotError('CAPABILITY_UNSUPPORTED','请更新并启动连接服务与校园应用，确认固件支持运动');
      const pending=service.db.queryOne("SELECT id FROM robot_commands WHERE json_extract(dto,'$.deviceSessionId')=? AND json_extract(dto,'$.state') NOT IN ('succeeded','failed','cancelled','expired') AND COALESCE(json_extract(dto,'$.resourceRelease.state'),'')<>'released' LIMIT 1",input.deviceSessionId);
      if(pending)throw new RobotError('RESOURCE_BUSY','请先结束当前设备操作并确认结果，再修改运动中心');
      if(service.session(actor.userId,actor.sessionId).version!==actor.version)throw new RobotError('SESSION_REVOKED','登录会话已变化',401);
      return z.object({version:z.number().int().positive(),panCenter:z.number().int().min(15).max(165),tiltCenter:z.number().int().min(15).max(165)}).strict().parse(await service.client.request('/internal/motion/settings',input,'PUT'));
    })();replay.result=result;
    try{return await result;}catch(cause){replay.result=null;throw cause;}
  }));
  registerCameraRoutes(user,service);
  user.get('/devices/grants', handle((_req, actor) => ({ items: service.repo.grants(actor.userId), nextCursor: null, hasMore: false })));
  user.post('/devices/grants', handle((req, actor) => service.createGrant(actor, grantCreateSchema.parse(req.body)), 201));
  user.delete('/devices/grants/:id', handle((req, actor) => service.revokeGrant(actor, String(req.params.id), versionInputSchema.parse(req.body).expectedVersion)));
  user.post('/devices/commands', handle((req, actor) => service.submit(actor, commandInputSchema.parse(req.body), req.header('Idempotency-Key') as string), 202));
  user.get('/device-commands', handle((_req, actor) => ({ items: service.db.getDb().prepare('SELECT dto FROM robot_commands WHERE user_id=? ORDER BY rowid DESC LIMIT 30').all(actor.userId).map(r => decode<DeviceCommand>(r.dto as string)), nextCursor: null, hasMore: false })));
  user.get('/device-commands/:id', handle((req, actor) => service.command(actor, String(req.params.id))));
  user.get('/devices/face-tracking/:id',handle(async(req,actor)=>{
    const command=service.command(actor,String(req.params.id));
    if(command.type!=='face_tracking.run'||!['running','accepted'].includes(command.state))throw new RobotError('RESOURCE_BUSY','人脸跟踪尚未开始或已经停止');
    const status=await service.authorize(actor,command.deviceSessionId,'face_tracking.run');
    if(command.connectionEpoch!==status.robot.connectionEpoch||command.grantId!==status.grant.grantId||command.grantRevision!==status.grant.grantRevision)throw new RobotError('DEVICE_NOT_AUTHORIZED','跟踪连接或授权已变化',403);
    return z.object({commandId:z.string().max(96),waiting:z.boolean().optional(),observedAt:z.string().datetime().optional(),width:z.number().int().positive().max(640).optional(),height:z.number().int().positive().max(640).optional(),sequence:z.number().int().nonnegative().optional(),targetVisible:z.boolean().optional(),panVelocity:z.number().finite().optional(),tiltVelocity:z.number().finite().optional(),searchPhase:z.enum(['waiting','searching','following']).optional(),searchStep:z.number().int().min(0).max(6).optional(),state:z.number().int().optional(),faces:z.array(z.object({x:z.number().finite(),y:z.number().finite(),width:z.number().int(),height:z.number().int(),score:z.number().int()})).max(100).optional(),jpeg:z.string().max(45000).regex(/^[A-Za-z0-9+/=]+$/).optional()}).strict().parse(await service.client.request(`/internal/face-tracking/${encodeURIComponent(command.id)}`));
  }));
  user.post('/device-commands/:id/cancel', handle((req, actor) => service.cancel(actor, String(req.params.id), versionInputSchema.parse(req.body).expectedVersion), 202));
  user.get('/device-media', handle((_req, actor) => {service.pruneMedia(actor.userId);return { items: service.db.getDb().prepare("SELECT dto FROM robot_media WHERE user_id=? AND id NOT LIKE 'notice_audio_%' ORDER BY rowid DESC LIMIT 30").all(actor.userId).map(r => decode(r.dto as string)), nextCursor: null, hasMore: false };}));
  user.get('/device-media/:id', (req, res) => {
    try { const row = service.media(res.locals.actor as Actor, String(req.params.id)); const dto = decode<{ mimeType: string }>(row.dto); res.set({ 'Content-Type': dto.mimeType, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(Buffer.from(row.bytes)); }
    catch (error) { fail(res, error); }
  });
  user.delete('/device-media/:id', handle((req, actor) => {
    const row = service.media(actor, String(req.params.id));
    const dto = decode<{ version: number }>(row.dto);
    if (versionInputSchema.parse(req.body).expectedVersion !== dto.version) throw new RobotError('VERSION_CONFLICT', '媒体记录已更新');
    service.db.execute('DELETE FROM robot_media WHERE id=? AND user_id=?', row.id, actor.userId);
    return { id: row.id, deleted: true, version: dto.version + 1 };
  }));
  user.post('/robot-presentations', handle(async (req, actor) => {
    const input = presentationInputSchema.parse(req.body);
    const contextId = 'pres_' + hash([actor.userId, req.header('Idempotency-Key')]).slice(0, 32);
    const existing = service.db.queryOne<{ dto: string }>('SELECT dto FROM robot_presentations WHERE id=? AND user_id=?', contextId, actor.userId);
    const card = { id: contextId, version: 1, createdAt: now(), updatedAt: now(), ...input, physicalTextSupported: false };
    if (existing) {
      const previous = decode<{ text: string; preset: string; deviceSessionId: string }>(existing.dto);
      if (previous.text !== input.text || previous.preset !== input.preset || previous.deviceSessionId !== input.deviceSessionId) throw new RobotError('IDEMPOTENCY_CONFLICT', '同键信息内容不一致');
    }
    service.db.execute('INSERT OR IGNORE INTO robot_presentations VALUES (?, ?, ?)', contextId, actor.userId, JSON.stringify(card));
    const command = await service.submit(actor, { deviceSessionId: input.deviceSessionId, type: 'presentation.set', payload: { preset: input.preset, contextId, contextVersion: 1 } }, req.header('Idempotency-Key') as string);
    return { card: existing ? decode(existing.dto) : card, command };
  }, 202));
  user.get('/robot-presentations', handle((_req, actor) => ({ items: service.db.getDb().prepare('SELECT dto FROM robot_presentations WHERE user_id=? ORDER BY rowid DESC LIMIT 20').all(actor.userId).map(r => decode(r.dto as string)), nextCursor: null, hasMore: false })));
  user.post('/robot/utterances', handle(req => interpretUtterance(z.object({ text: z.string().trim().min(1).max(1000) }).strict().parse(req.body).text)));
  user.post('/robot/transcriptions', handle((req, actor) => { const input = z.object({ mediaId: z.string().min(1).max(96), consent: z.boolean() }).strict().parse(req.body); return voice ? voice.speech.transcribeMedia(actor, input.mediaId, input.consent, req.header('Idempotency-Key')!) : service.transcribe(actor, input.mediaId, input.consent); }));
  user.get('/events', handle((req, actor) => {
    const prefix = `u${hash(actor.userId).slice(0, 12)}:`;
    const cursor = typeof req.query.after === 'string' ? req.query.after : `${prefix}0`;
    if (!cursor.startsWith(prefix) || !/^\d+$/.test(cursor.slice(prefix.length))) throw new RobotError('CURSOR_EXPIRED', '游标不属于本用户', 409);
    const rows = service.db.getDb().prepare('SELECT seq, dto FROM robot_events WHERE user_id=? AND seq>? ORDER BY seq LIMIT 100').all(actor.userId, Number(cursor.slice(prefix.length)));
    const items = rows.map(r => ({ ...decode<Record<string, unknown>>(r.dto as string), cursor: `${prefix}${r.seq}` }));
    return { items, nextCursor: rows.length ? `${prefix}${rows.at(-1)?.seq}` : cursor, hasMore: rows.length === 100, resyncRequired: false };
  }));
  for (const [path, privatePath] of [['/devices/application/start', '/internal/application/start'], ['/devices/application/stop', '/internal/application/stop']] as const) {
    user.post(path, handle((req, actor) => { z.object({}).strict().parse(req.body); return manage(req, actor, path.endsWith('/start') ? 'application_start' : 'application_stop', privatePath, {}); }, 202));
  }
  user.post('/devices/pairings', handle(async (req, actor) => {
    return manage(req, actor, 'pair', '/internal/pairings', pairingInputSchema.parse(req.body));
  }, 202));
  user.get('/device-operations/:id', handle((req, actor) => getOperation(actor, String(req.params.id))));
  user.get('/device-operations', handle((_req, actor) => ({ items: service.db.getDb().prepare("SELECT dto FROM robot_presentations WHERE user_id=? AND json_type(dto, '$.operation')='object' ORDER BY rowid DESC LIMIT 10").all(actor.userId).map(row => decode<{ operation: DeviceOperation }>(row.dto as string).operation), nextCursor: null, hasMore: false })));
  user.post('/device-operations/:id/cancel', handle(async (req, actor) => {
    service.admin(actor); const operationId = String(req.params.id); ownedOperation(actor, operationId);
    const input = versionInputSchema.parse(req.body);
    const result = deviceOperationSchema.parse(await service.client.request(`/internal/operations/${encodeURIComponent(operationId)}/cancel`, input));
    if (result.id !== operationId || result.kind !== 'pair') throw new RobotError('RUNTIME_INCOMPATIBLE', '配对取消结果不匹配', 503);
    return saveOperation(actor, result);
  }, 202));
  internal.post('/commands/:id/authorize-execution', handle(req => {
    const target = z.object({ commandId: z.string().max(96), workerGeneration: z.string().max(96), connectionEpoch: z.string().max(96) }).strict().parse(req.body);
    return service.permit(String(req.params.id), target);
  }));
  internal.post('/events/batches', handle(req => service.ingest(batchSchema.parse(req.body))));
  // Device authentication, quotas and idempotency rules apply only to device routes.
  root.use('/api/v1', (req, res, next) => {
    if (/^\/(devices|device-commands|device-media|device-operations|robot|robot-presentations|events)(\/|$)/.test(req.path)) user(req, res, next);
    else next();
  });
  root.use('/internal/v1/robot', internal);
  return root;
}

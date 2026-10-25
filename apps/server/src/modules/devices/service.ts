import { createHash, timingSafeEqual } from 'node:crypto';
import { z, robotExpressionScenes, commandResourceReleaseSchema, commandResourcesReleased, type PhysicalStatus, type DeviceStatus, type DeviceGrant, type DeviceCommand, type CommandDispatch, type CommandResult, type RobotCommandInput } from '@orulink/shared';
import { defaultDatabase, type DatabaseAccess } from '../../db/index.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { RobotClient, RobotError, loopbackOrigin, boundedBytes } from '../../integrations/robot/RobotClient.js';
import { RobotRepository, decode, now, hash, id, type CommandRow, type MediaRow } from './repository.js';
import { normalizeTtsWav } from '../../integrations/robot/audio.js';

export interface Actor { userId: string; sessionId: string; version: number; expiresAt: string }
export const scopeFor: Record<string, string> = { 'behavior.play': 'robot.behavior', 'motion.play': 'robot.behavior', 'expression.set': 'robot.presentation', 'camera.capture': 'robot.camera','camera.run':'robot.camera','camera.record':'robot.camera', 'microphone.record': 'robot.microphone', 'audio.play': 'robot.audio', 'presentation.set': 'robot.presentation', 'face_tracking.run':'robot.camera' };
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'expired']);
const actionLabels: Record<string, string> = { happy:'开心互动', look_left:'向左看', look_right:'向右看', center:'回到正中', sway:'左右摇摆', nod:'轻轻点头', ...Object.fromEntries(robotExpressionScenes.map(value=>[value.id,value.label])) };
const executionSchema = z.object({ state: z.enum(['not_started', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), sdkJobId: z.number().int().positive().nullable(), sdkState: z.string().max(40).nullable(), completedAt: z.string().datetime().nullable() }).strict();
export const resultSchema = z.object({ commandId: z.string().max(96), execution: executionSchema,
  artifact: z.object({ artifactId: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/), commandId: z.string().max(96), mimeType: z.enum(['image/jpeg', 'audio/wav','video/mp4']), sizeBytes: z.number().int().positive().max(8388608), sha256: z.string().regex(/^[0-9a-f]{64}$/), expiresAt: z.string().datetime() }).strict().nullable(),
  error: z.object({ code: z.string().max(80), message: z.string().max(500) }).strict().nullable() }).strict();
export const batchSchema = z.object({ contractVersion: z.literal(1), connectorGeneration: z.string().max(96), events: z.array(z.object({
  contractVersion: z.literal(1), messageId: z.string().min(1).max(96), sequence: z.number().int().positive(), workerGeneration: z.string().min(1).max(96), connectionEpoch: z.string().min(1).max(96), sentAt: z.string().datetime(),
  kind: z.enum(['command.accepted', 'command.started', 'command.result', 'command.cancel-status', 'artifact.ready', 'input.event', 'worker.draining']), data: z.record(z.unknown()),
}).strict()).max(100) }).strict();

export class RobotService {
  readonly repo: RobotRepository;
  readonly mode: 'real' | 'simulated';
  readonly admins: Set<string>;
  private resourceRecovery: { key:string; until:number; task:Promise<void> }|null = null;
  constructor(readonly db: DatabaseAccess = defaultDatabase, readonly client = new RobotClient(), settings?: { mode?: 'real' | 'simulated'; admins?: string[] }) {
    this.repo = new RobotRepository(db);
    this.mode = settings?.mode ?? (process.env.ORULINK_ROBOT_MODE === 'simulated' ? 'simulated' : 'real');
    if (this.mode === 'simulated' && process.env.NODE_ENV === 'production') throw new Error('Simulation is forbidden in production');
    this.admins = new Set(settings?.admins ?? (process.env.ORULINK_DEVICE_ADMIN_USER_IDS ?? '').split(',').map(v => v.trim()).filter(Boolean));
  }
  session(userId: string, sessionId: string): Actor {
    const user = this.db.queryOne<{ status: string }>('SELECT status FROM users WHERE id=?', userId);
    const session = this.db.queryOne<{ user_id: string; version: number; expires_at: string; revoked_at: string | null }>('SELECT * FROM auth_sessions WHERE id=?', sessionId);
    if (!user || user.status !== 'active' || !session || session.user_id !== userId || session.revoked_at || session.expires_at <= now()) throw new RobotError('SESSION_REVOKED', '业务登录会话已失效，请重新登录', 401);
    return { userId, sessionId, version: session.version, expiresAt: session.expires_at };
  }
  actor(header: string | undefined): Actor {
    if (!header?.startsWith('Bearer ')) throw new RobotError('UNAUTHORIZED', '请先登录', 401);
    const token = verifyAccessToken(header.slice(7));
    if (!token.sessionId) throw new RobotError('SESSION_REVOKED', '旧登录凭证不含设备会话，请退出后重新登录', 401);
    return this.session(token.sub, token.sessionId);
  }
  admin(actor: Actor) { if (!this.admins.has(actor.userId)) throw new RobotError('FORBIDDEN', '仅本机配置的设备管理员可执行此操作', 403); }
  async physical() {
    const status = await this.client.status();
    if (status.mode !== this.mode || status.connectorId !== 'local-campus-connector') throw new RobotError('RUNTIME_INCOMPATIBLE', '连接服务的模式或身份与后端不匹配', 503);
    return status;
  }
  async status(actor: Actor): Promise<DeviceStatus> {
    let physical;
    try { physical = await this.physical(); }
    catch (error) {
      const empty = { observedAt: null, stale: true };
      physical = { connectorId: 'local-campus-connector', mode: this.mode, deviceSessionId: null, identityScope: 'local_session' as const, hardwareDeviceId: null,
        connector: { state: 'unavailable' as const, generation: null, ...empty }, runtime: { state: 'unknown' as const, sdkVersion: null, buildId: null, launchId: null, ...empty },
        application: { state: 'unknown' as const, workerGeneration: null, sdkVersion: null, ...empty }, robot: { state: 'unknown' as const, connectionEpoch: null, ...empty },
        capabilities: [], ...empty, lastError: { code: error instanceof RobotError ? error.code : 'CONNECTOR_UNAVAILABLE', message: '设备链路不可用；没有执行任何操作' } };
    }
    await this.reconcileResources(physical);
    const grant = this.repo.grants(actor.userId).find(g => g.state === 'active' && g.deviceSessionId === physical.deviceSessionId && this.repo.grant(g.id)?.epoch === physical.robot.connectionEpoch);
    const manager = this.admins.has(actor.userId);
    return { ...physical, management: { canPair: manager, canManageApplication: manager, canGrant: manager }, grant: { state: grant ? 'authorized' : 'not_authorized', grantId: grant?.id ?? null, grantRevision: grant?.version ?? null, scopes: grant?.scopes ?? [] } };
  }
  private async reconcileResources(physical:PhysicalStatus) {
    const epoch=physical.robot.connectionEpoch,generation=physical.application.workerGeneration,deviceId=physical.deviceSessionId;
    if(physical.stale||physical.application.state!=='ready'||!epoch||!generation||!deviceId)return;
    const key=`${deviceId}:${epoch}:${generation}`;
    if(this.resourceRecovery?.key===key&&Date.now()<this.resourceRecovery.until)return this.resourceRecovery.task;
    const task=this.reconcileResourceBatch(physical).catch(()=>{
      // Observation failure never becomes permission to ignore an old lease.
    });
    const recovery={key,until:Infinity,task};
    this.resourceRecovery=recovery;
    try { await task; } finally { recovery.until=Date.now()+2000; }
  }
  private async reconcileResourceBatch(physical:PhysicalStatus) {
    const rows=this.db.getDb().prepare(`SELECT * FROM robot_commands WHERE json_extract(dto,'$.deviceSessionId')=?
      AND json_extract(dto,'$.connectionEpoch')=? AND json_extract(dto,'$.state') NOT IN ('succeeded','failed','cancelled','expired')
      AND json_extract(dto,'$.resourceRelease.state') IS NULL AND json_extract(dispatch,'$.workerGeneration')<>? LIMIT 100`)
      .all(physical.deviceSessionId,physical.robot.connectionEpoch,physical.application.workerGeneration) as unknown as CommandRow[];
    if(!rows.length)return;
    const input={deviceSessionId:physical.deviceSessionId,connectionEpoch:physical.robot.connectionEpoch,
      workerGeneration:physical.application.workerGeneration,commandIds:rows.map(row=>row.id)};
    const batch=z.object({deviceSessionId:z.literal(input.deviceSessionId!),connectionEpoch:z.literal(input.connectionEpoch!),
      workerGeneration:z.literal(input.workerGeneration!),items:z.array(commandResourceReleaseSchema).max(100)}).strict()
      .parse(await this.client.request('/internal/command-resource-releases',input));
    const latest=await this.physical();
    if(latest.stale||latest.deviceSessionId!==input.deviceSessionId||latest.robot.connectionEpoch!==input.connectionEpoch
      ||latest.application.workerGeneration!==input.workerGeneration||latest.application.state!=='ready')return;
    const requested=new Set(input.commandIds);
    this.db.withTransaction(()=>{
      for(const proof of batch.items){
        if(!requested.has(proof.commandId))continue;
        const row=this.repo.command(proof.commandId);if(!row)continue;
        const dispatch=this.repo.dispatch(row),dto=this.repo.dto(row);
        if(proof.source==='simulated_reset'&&this.mode!=='simulated')continue;
        if(terminal.has(dto.state)||commandResourcesReleased(dto)||dispatch.workerGeneration!==proof.previousWorkerGeneration
          ||proof.workerGeneration===dispatch.workerGeneration||dispatch.connectionEpoch!==proof.connectionEpoch
          ||dto.deviceSessionId!==input.deviceSessionId||proof.observedAt<dto.createdAt||Date.parse(proof.observedAt)>Date.now()+3000)continue;
        dto.resourceRelease=proof;dto.state='unknown';dto.execution={...dto.execution,state:'unknown'};
        dto.error??={code:'COMMAND_RESULT_UNKNOWN',message:'先前执行结果未知；设备占用已确认释放，可继续操作。'};
        this.repo.updateCommand(row,dto);
      }
    });
  }
  pruneMedia(userId:string){this.db.execute("DELETE FROM robot_media WHERE user_id=? AND id NOT LIKE 'notice_audio_%' AND json_extract(dto,'$.retainedUntil')<=?",userId,now());}
  async authorize(actor: Actor, deviceSessionId: string, type: string) {
    this.session(actor.userId, actor.sessionId);
    const status = await this.status(actor);
    if (status.stale || !status.robot.observedAt || Date.now() - Date.parse(status.robot.observedAt) > 6000 || status.robot.state !== 'connected' || status.application.state !== 'ready' || status.deviceSessionId !== deviceSessionId) throw new RobotError('STATUS_STALE', '设备、Runtime 或应用未就绪，或状态已经过期', 503);
    if (!status.grant.scopes.includes(scopeFor[type] ?? '') || !status.grant.grantId) throw new RobotError('DEVICE_NOT_AUTHORIZED', '当前账号没有此设备能力的授权', 403);
    if(type==='face_tracking.run'&&!status.grant.scopes.includes('robot.behavior'))throw new RobotError('DEVICE_NOT_AUTHORIZED','人脸跟随需要摄像头与运动授权',403);
    if (!status.capabilities.some(c => c.name === type && ['advertised', 'verified'].includes(c.state))) throw new RobotError('CAPABILITY_UNSUPPORTED', '设备未声明此能力；不能以 SDK 方法存在推断可用');
    return status;
  }
  async createGrant(actor: Actor, input: { deviceSessionId: string; recipientUserId: string; role: 'owner' | 'controller' | 'viewer'; scopes: string[] }) {
    this.admin(actor);
    const status = await this.physical();
    if (this.session(actor.userId, actor.sessionId).version !== actor.version) throw new RobotError('SESSION_REVOKED', '授权前登录会话已变更', 401);
    if (status.deviceSessionId !== input.deviceSessionId || !status.robot.connectionEpoch || status.robot.stale || status.robot.state !== 'connected') throw new RobotError('STATUS_STALE', '请确认本次实际设备连接');
    if (!this.db.queryOne("SELECT id FROM users WHERE id=? AND status='active'", input.recipientUserId)) throw new RobotError('NOT_FOUND', '接收账号不存在', 404);
    const existing = this.repo.grants(input.recipientUserId).find(g => g.state === 'active' && g.deviceSessionId === input.deviceSessionId);
    if (existing) {
      if (hash([existing.role, [...existing.scopes].sort()]) !== hash([input.role, [...input.scopes].sort()])) throw new RobotError('IDEMPOTENCY_CONFLICT', '已有不同的有效授权，请先撤销');
      return existing;
    }
    if (input.role === 'viewer' && input.scopes.some(s => s !== 'device.status')) throw new RobotError('FORBIDDEN', '只读角色不能获得执行权限', 403);
    const grant: DeviceGrant = { id: id('grant'), version: 1, createdAt: now(), updatedAt: now(), deviceSessionId: input.deviceSessionId, userId: input.recipientUserId, role: input.role, scopes: [...new Set(input.scopes)].sort(), state: 'active', revokedAt: null };
    this.db.withTransaction(() => this.repo.saveGrant(grant, status.robot.connectionEpoch as string));
    return grant;
  }
  revokeGrant(actor: Actor, grantId: string, version: number) {
    const grant = this.repo.grant(grantId);
    if (!grant || (grant.dto.userId !== actor.userId && !this.admins.has(actor.userId))) throw new RobotError('NOT_FOUND', '授权不存在', 404);
    if (grant.dto.version !== version) throw new RobotError('VERSION_CONFLICT', '授权已更新');
    grant.dto.version += 1; grant.dto.updatedAt = now(); grant.dto.revokedAt = now(); grant.dto.state = 'revoked';
    this.db.withTransaction(() => this.repo.saveGrant(grant.dto, grant.epoch));
    return { id: grantId, version: grant.dto.version, deleted: true };
  }
  command(actor: Actor, commandId: string) {
    const row = this.repo.command(commandId);
    if (!row || row.user_id !== actor.userId) throw new RobotError('NOT_FOUND', '指令不存在', 404);
    return this.repo.dto(row);
  }
  async submit(actor: Actor, input: RobotCommandInput | { deviceSessionId: string; type: 'presentation.set'; payload: Record<string, unknown> }, key: string): Promise<DeviceCommand> {
    const status = await this.authorize(actor, input.deviceSessionId, input.type);
    const digest = hash(input);
    const old = this.repo.byKey(actor.userId, key);
    if (old) { if (old.digest !== digest) throw new RobotError('IDEMPOTENCY_CONFLICT', '同一幂等键不能提交不同指令'); return this.repo.dto(old); }
    let payload: Record<string, unknown> = input.payload;
    if (input.type === 'audio.play') {
      const media = this.media(actor, String(input.payload.mediaId));
      const metadata = decode<{ kind: string; sha256: string }>(media.dto);
      if (metadata.kind !== 'wav') throw new RobotError('MEDIA_INVALID', '只能播放本人的短 WAV');
      const normalized = normalizeTtsWav(Buffer.from(media.bytes));
      const asset = await this.client.playback(normalized, createHash('sha256').update(normalized).digest('hex'));
      payload = { assetId: asset.assetId };
    }
    const commandId = id('cmd');
    if(input.type==='face_tracking.run'&&input.payload.searchWhenLost){await this.authorize(actor,input.deviceSessionId,'motion.play');if(!status.motion?.configured||status.motion.stale)throw new RobotError('VALIDATION_FAILED','主动寻找人脸需要先确认中心角',422);}
    if(input.type==='camera.run'&&input.payload.record){if(input.payload.durationSeconds>60)throw new RobotError('VALIDATION_FAILED','录像单次最多60秒；实时查看可持续5分钟',422);await this.authorize(actor,input.deviceSessionId,'camera.record');}
    const expiresAt = new Date(Date.now() + (input.type==='camera.run'?(input.payload.durationSeconds+45)*1000:input.type==='face_tracking.run'?(input.payload.durationSeconds+15)*1000:input.type==='audio.play'?90000:30000)).toISOString();
    const dispatch: CommandDispatch = { commandId, deviceSessionId: input.deviceSessionId, workerGeneration: status.application.workerGeneration as string,
      connectionEpoch: status.robot.connectionEpoch as string, grantId: status.grant.grantId as string, grantRevision: status.grant.grantRevision as number,
      authority: { kind: 'interactive', id: actor.sessionId, version: actor.version, expiresAt: actor.expiresAt }, expiresAt, type: input.type, payload };
    const actionLabel = input.type === 'behavior.play' || input.type === 'motion.play' || input.type === 'expression.set' ? actionLabels[input.payload.preset] : undefined;
    const dto: DeviceCommand = { id: commandId, version: 1, createdAt: now(), updatedAt: now(), deviceSessionId: input.deviceSessionId, type: input.type, state: 'queued',
      ...(actionLabel ? { actionLabel } : {}),
      connectionEpoch: dispatch.connectionEpoch, grantId: dispatch.grantId, grantRevision: dispatch.grantRevision, expiresAt,
      execution: { state: 'not_started', sdkJobId: null, sdkState: null, completedAt: null }, delivery: { state: ['camera.capture', 'microphone.record'].includes(input.type)||input.type==='camera.run'&&input.payload.record ? 'pending' : 'not_applicable', mediaIds: [] }, error: null };
    const row: CommandRow = { id: commandId, user_id: actor.userId, auth_session_id: actor.sessionId, idem_key: key, digest, dispatch: JSON.stringify(dispatch), dto: JSON.stringify(dto) };
    let concurrent: CommandRow | undefined;
    this.db.withTransaction(() => {
      const previous = this.repo.byKey(actor.userId, key);
      if (previous) {
        if (previous.digest !== digest) throw new RobotError('IDEMPOTENCY_CONFLICT', '同一幂等键不能提交不同指令');
        concurrent = previous; return;
      }
      if (this.session(actor.userId, actor.sessionId).version !== actor.version) throw new RobotError('SESSION_REVOKED', '投递前登录会话已经变化', 401);
      const latest = this.repo.grant(dispatch.grantId);
      if (!latest || latest.dto.state !== 'active' || latest.dto.version !== dispatch.grantRevision) throw new RobotError('DEVICE_NOT_AUTHORIZED', '授权已撤销', 403);
      this.repo.saveCommand(row); this.repo.event(actor.userId, 'device.command.updated', 'command', commandId, 1);
    });
    if (concurrent) return this.repo.dto(concurrent);
    try {
      await this.client.request('/internal/commands', { contractVersion: 1, command: dispatch });
      const latest = this.repo.command(commandId);
      if (latest && this.repo.dto(latest).state === 'queued') { const data = this.repo.dto(latest); data.state = 'accepted'; this.db.withTransaction(() => this.repo.updateCommand(latest, data)); }
    } catch {
      const latest = this.repo.command(commandId);
      if (latest && !terminal.has(this.repo.dto(latest).state)) { const data = this.repo.dto(latest); data.state = 'unknown'; data.execution.state = 'unknown'; data.error = { code: 'COMMAND_RESULT_UNKNOWN', message: '没有取得投递结果；不会自动重复动作，请查询原指令' }; this.db.withTransaction(() => this.repo.updateCommand(latest, data)); }
    }
    return this.command(actor, commandId);
  }
  async permit(commandId: string, target: { commandId: string; workerGeneration: string; connectionEpoch: string }) {
    const row = this.repo.command(commandId);
    if (!row) throw new RobotError('NOT_FOUND', '指令不存在', 404);
    const dispatch = this.repo.dispatch(row);
    let failure = null;
    try {
      if (target.commandId !== commandId || target.workerGeneration !== dispatch.workerGeneration || target.connectionEpoch !== dispatch.connectionEpoch || dispatch.expiresAt <= now() || terminal.has(this.repo.dto(row).state) || this.repo.dto(row).state === 'cancel_requested') throw new RobotError('COMMAND_EXPIRED', '指令或目标已失效');
      const actor = this.session(row.user_id, row.auth_session_id);
      const status = await this.authorize(actor, dispatch.deviceSessionId, dispatch.type);
      if (status.grant.grantId !== dispatch.grantId || status.grant.grantRevision !== dispatch.grantRevision || status.application.workerGeneration !== dispatch.workerGeneration || status.robot.connectionEpoch !== dispatch.connectionEpoch) throw new RobotError('DEVICE_NOT_AUTHORIZED', '执行目标或授权版本已变化');
      const latest = this.repo.command(commandId), grant = this.repo.grant(dispatch.grantId);
      if (!latest || terminal.has(this.repo.dto(latest).state) || this.repo.dto(latest).state === 'cancel_requested'
        || dispatch.expiresAt <= now() || dispatch.authority.expiresAt <= now()
        || this.session(row.user_id, row.auth_session_id).version !== dispatch.authority.version
        || !grant || grant.dto.state !== 'active' || grant.dto.version !== dispatch.grantRevision) {
        throw new RobotError('DEVICE_NOT_AUTHORIZED', '等待期间指令、登录或授权已经失效');
      }
    } catch (error) { failure = { code: error instanceof RobotError ? error.code : 'DEVICE_NOT_AUTHORIZED', message: '当前执行资格无效' }; }
    return { commandId, allowed: failure === null, connectionEpoch: dispatch.connectionEpoch, grantRevision: dispatch.grantRevision, expiresAt: new Date(Date.now() + 5000).toISOString(), error: failure };
  }
  async cancel(actor: Actor, commandId: string, version: number) {
    const dto = this.command(actor, commandId);
    if (terminal.has(dto.state) || commandResourcesReleased(dto)) return dto;
    if(dto.state==='unknown')throw new RobotError('COMMAND_RESULT_UNKNOWN','执行结果未知，不能重新取消旧作业；请重启校园应用确认释放，旧录音或录像需重新连接设备');
    if (dto.version !== version) throw new RobotError('VERSION_CONFLICT', '指令已更新');
    const row = this.repo.command(commandId);
    if (!row) throw new RobotError('NOT_FOUND', '指令不存在', 404);
    dto.state = 'cancel_requested'; this.db.withTransaction(() => this.repo.updateCommand(row, dto));
    // Cancellation addresses the same command and connection. Refresh the
    // private version when concurrent worker events race with the request.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const physical = await this.client.request<{ version: number }>(`/internal/commands/${encodeURIComponent(commandId)}`);
        await this.client.request(`/internal/commands/${encodeURIComponent(commandId)}/cancel`, { expectedVersion: physical.version });
        break;
      } catch {
        const physical=await this.status(actor);
        const current=this.command(actor,commandId),dispatch=this.repo.dispatch(row);
        if(terminal.has(current.state)||commandResourcesReleased(current))return current;
        if(physical.application.workerGeneration!==dispatch.workerGeneration||physical.robot.connectionEpoch!==dispatch.connectionEpoch){
          current.state='unknown';current.execution={...current.execution,state:'unknown'};
          this.db.withTransaction(()=>this.repo.updateCommand(this.repo.command(commandId)!,current));
          throw new RobotError('COMMAND_RESULT_UNKNOWN','旧应用已经结束，不能取消旧作业；请检查设备释放状态');
        }
      }
    }
    return this.command(actor, commandId);
  }
  media(actor: Actor, mediaId: string): MediaRow {
    const row = this.db.queryOne<MediaRow>('SELECT * FROM robot_media WHERE id=? AND user_id=?', mediaId, actor.userId);
    if (!row || decode<{ retainedUntil: string }>(row.dto).retainedUntil <= now()) throw new RobotError('NOT_FOUND', '媒体不存在或已经过期', 404);
    return row;
  }
  async ingest(value: z.infer<typeof batchSchema>) {
    const ack: { acceptedMessageIds: string[]; duplicateMessageIds: string[]; rejected: { messageId: string; error: { code: string; message: string } }[] } = { acceptedMessageIds: [], duplicateMessageIds: [], rejected: [] };
    for (const message of value.events) {
      try {
        let update: { row: CommandRow; dto: DeviceCommand } | undefined;
        const prior = this.db.queryOne<{ digest: string }>('SELECT digest FROM robot_inbox WHERE id=?', message.messageId);
        if (prior) { if (prior.digest !== hash(message)) throw new RobotError('IDEMPOTENCY_CONFLICT', '消息 ID 内容冲突'); ack.duplicateMessageIds.push(message.messageId); continue; }
        const row = typeof message.data.commandId === 'string' ? this.repo.command(message.data.commandId) : undefined;
        if (message.kind.startsWith('command.') && !row) throw new RobotError('NOT_FOUND', '指令不存在', 404);
        if (row) {
          const dispatch = this.repo.dispatch(row);
          if (dispatch.workerGeneration !== message.workerGeneration || dispatch.connectionEpoch !== message.connectionEpoch) throw new RobotError('DEVICE_NOT_AUTHORIZED', '旧实例结果不能覆盖新记录', 403);
          let dto = this.repo.dto(row);
          if (!terminal.has(dto.state)) {
            if (message.kind === 'command.started' && ['queued', 'accepted', 'running', 'cancel_requested'].includes(dto.state)) {
              if (dto.state !== 'cancel_requested') dto.state = 'running';
              dto.execution.state = 'running';
            }
            if (message.kind === 'command.result') {
              const result: CommandResult = resultSchema.parse(message.data);
              dto.execution = result.execution; dto.error = result.error;
              dto.state = result.execution.state === 'unknown' ? 'unknown' : result.error && !['cancelled','succeeded'].includes(result.execution.state) ? 'failed' : result.execution.state;
              if (['camera.capture','microphone.record','camera.run'].includes(dto.type) && ['failed','cancelled'].includes(result.execution.state)) dto.delivery = {state:'not_applicable',mediaIds:[]};
              if ((['camera.capture', 'microphone.record'].includes(dto.type)||dto.type==='camera.run'&&dispatch.payload.record) && result.execution.state === 'succeeded') {
                try {
                  const artifact = result.artifact;
                  if (!artifact || artifact.commandId !== row.id || artifact.expiresAt <= now() || artifact.mimeType !== (dto.type === 'camera.run'?'video/mp4':dto.type === 'camera.capture' ? 'image/jpeg' : 'audio/wav')) throw new RobotError('MEDIA_INVALID', '媒体描述不匹配');
                  this.session(row.user_id, row.auth_session_id);
                  const grant = this.repo.grant(dto.grantId);
                  if (!grant || grant.dto.state !== 'active' || grant.dto.version !== dto.grantRevision) throw new RobotError('DEVICE_NOT_AUTHORIZED', '媒体导入前授权已撤销');
                  const physical = await this.physical();
                  if (physical.deviceSessionId !== dispatch.deviceSessionId || physical.robot.connectionEpoch !== dispatch.connectionEpoch) throw new RobotError('DEVICE_NOT_AUTHORIZED', '连接实例已更换，拒绝新媒体导入');
                  const bytes = await this.client.artifact(artifact.artifactId);
                  if (bytes.length !== artifact.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new RobotError('MEDIA_INVALID', '媒体校验失败');
                  if (artifact.mimeType === 'image/jpeg' ? !(bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217) : artifact.mimeType==='video/mp4'?bytes.toString('ascii',4,8)!=='ftyp':bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new RobotError('MEDIA_INVALID', '媒体格式无效');
                  // Recheck revocation after awaited transfer, before the synchronous commit.
                  this.session(row.user_id, row.auth_session_id);
                  const currentGrant = this.repo.grant(dto.grantId);
                  if (!currentGrant || currentGrant.dto.state !== 'active' || currentGrant.dto.version !== dto.grantRevision) throw new RobotError('DEVICE_NOT_AUTHORIZED', '媒体传输期间授权已撤销');
                  const currentPhysical = await this.physical();
                  if (currentPhysical.deviceSessionId !== dispatch.deviceSessionId || currentPhysical.robot.connectionEpoch !== dispatch.connectionEpoch || currentPhysical.application.workerGeneration !== dispatch.workerGeneration) throw new RobotError('DEVICE_NOT_AUTHORIZED', '媒体传输期间连接实例已经变化');
                  this.session(row.user_id, row.auth_session_id);
                  const finalGrant = this.repo.grant(dto.grantId);
                  if (!finalGrant || finalGrant.dto.state !== 'active' || finalGrant.dto.version !== dto.grantRevision) throw new RobotError('DEVICE_NOT_AUTHORIZED', '媒体提交前授权已撤销');
                  this.pruneMedia(row.user_id);
                  const used = this.db.queryOne<{ total: number }>('SELECT COALESCE(SUM(length(bytes)),0) AS total FROM robot_media WHERE user_id=?', row.user_id)?.total ?? 0;
                  if (used + bytes.length > 64 * 1024 * 1024) throw new RobotError('STORAGE_QUOTA_EXCEEDED', '本人媒体配额已满');
                  const mediaId = `media_${artifact.artifactId}`;
                  const metadata = { id: mediaId, version: 1, createdAt: now(), updatedAt: now(), ownerUserId: row.user_id, commandId: row.id, kind: artifact.mimeType === 'video/mp4'?'mp4':artifact.mimeType === 'image/jpeg' ? 'jpeg' : 'wav', mimeType: artifact.mimeType,
                    sizeBytes: bytes.length, sha256: artifact.sha256, retainedUntil: new Date(Date.now() + 7 * 86400000).toISOString(), contentUrl: `/api/v1/device-media/${mediaId}`, quality: null };
                  this.db.execute('INSERT OR IGNORE INTO robot_media VALUES (?, ?, ?, ?, ?)', mediaId, row.user_id, row.id, JSON.stringify(metadata), bytes);
                  dto.delivery = { state: 'ready', mediaIds: [mediaId] };
                } catch (error) { dto.state = 'failed'; dto.delivery = { state: 'failed', mediaIds: [] }; dto.error = { code: error instanceof RobotError?error.code:'MEDIA_INVALID', message: error instanceof RobotError?error.message:'硬件结果已记录，但媒体校验、授权或交付失败' }; }
              }
            }
            // Re-read after awaited media download to avoid overriding another event.
            const latest = this.repo.command(row.id);
            if (latest && !terminal.has(this.repo.dto(latest).state) && ['command.started', 'command.result'].includes(message.kind)) {
              dto.version = this.repo.dto(latest).version; update = { row: latest, dto };
            }
          }
        }
        const accepted = this.db.withTransaction(() => {
          const priorCommit = this.db.queryOne<{ digest: string }>('SELECT digest FROM robot_inbox WHERE id=?', message.messageId);
          if (priorCommit) {
            if (priorCommit.digest !== hash(message)) throw new RobotError('IDEMPOTENCY_CONFLICT', '并发消息内容冲突');
            return false;
          }
          if (update) {
            const latest = this.repo.command(update.row.id);
            if (latest && !terminal.has(this.repo.dto(latest).state)) { update.dto.version = this.repo.dto(latest).version; this.repo.updateCommand(latest, update.dto); }
          }
          this.db.execute('INSERT INTO robot_inbox VALUES (?, ?)', message.messageId, hash(message));
          return true;
        });
        (accepted ? ack.acceptedMessageIds : ack.duplicateMessageIds).push(message.messageId);
      } catch (error) { ack.rejected.push({ messageId: message.messageId, error: { code: error instanceof RobotError ? error.code : 'VALIDATION_FAILED', message: '事件未通过归属或结构校验' } }); }
    }
    return ack;
  }
  async transcribe(actor: Actor, mediaId: string, consent: boolean) {
    if (!consent) throw new RobotError('PROCESSING_CONSENT_REQUIRED', '请先明确同意把此录音发送到已配置的本机 ASR', 403);
    const origin = process.env.ORULINK_ASR_URL;
    if (!origin) throw new RobotError('MODEL_UNAVAILABLE', '尚未配置本机语音识别服务；录音不会被自动外传', 503);
    const media = this.media(actor, mediaId);
    if (decode<{ kind: string }>(media.dto).kind !== 'wav') throw new RobotError('MEDIA_INVALID', '只能识别本人的 WAV 录音');
    const form = new FormData(); form.append('file', new Blob([new Uint8Array(media.bytes)], { type: 'audio/wav' }), 'recording.wav'); form.append('model', process.env.ORULINK_ASR_MODEL ?? 'whisper-1');
    const response = await fetch(loopbackOrigin(origin) + '/v1/audio/transcriptions', { method: 'POST', redirect: 'error', body: form, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new RobotError('MODEL_UNAVAILABLE', '本机 ASR 未返回可用转写', 503);
    try { const value = JSON.parse((await boundedBytes(response, 65536)).toString('utf8')) as { text?: unknown }; if (typeof value.text !== 'string' || value.text.length > 1000) throw new Error(); return { text: value.text, requiresConfirmation: true }; }
    catch { throw new RobotError('MODEL_UNAVAILABLE', 'ASR 返回内容不合法', 503); }
  }
}

export function serviceAuthentication(header: string | undefined) {
  const expected = process.env.ORULINK_ROBOT_INGRESS_TOKEN ?? '';
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const expectedBytes=Buffer.from(expected), suppliedBytes=Buffer.from(supplied);
  if (expected.length < 32 || suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) throw new RobotError('UNAUTHORIZED', '私有服务认证失败', 401);
}

export function interpretUtterance(text: string) {
  const value = text.trim().replace(/[，。！？!?\s]/g, '');
  if (/不要|别|不想|不能|取消/.test(value)) return { intent: 'none', explanation: '检测到否定或取消，不执行采集。', requiresConfirmation: false };
  if (/^(请|帮我|请帮我)?(拍(个|张)?照(片)?|截(个|张)?图)(吧|一下)?$/.test(value)) return { intent: 'camera.capture', explanation: '将用机器人摄像头拍照，不会截取电脑桌面；请确认。', requiresConfirmation: true };
  const match = /^(请|帮我|请帮我)?(显示|展示)(.+)$/.exec(text.trim());
  if (match?.[3]) return { intent: 'presentation.set', text: match[3].slice(0, 500), explanation: '信息显示在网页，机器人显示对应预设表情，不承诺文字屏。', requiresConfirmation: true };
  return { intent: 'none', explanation: '此处提供拍照和显示信息的操作预览；校园问题可发送给 AI 助手，也可在上方开启机器人语音对话。', requiresConfirmation: false };
}

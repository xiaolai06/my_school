import WebSocket from 'ws';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { boundedBytes, RobotError } from './RobotClient.js';

const resource = z.string().uuid();
const voice = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const sessionSchema = z.object({ session_id: resource }).passthrough();
const jobSchema = z.object({ job_id: resource, status: z.enum(['queued', 'running', 'completed', 'cancelled', 'failed']),
  sample_rate: z.number().optional(), speed: z.number().optional(),
  queue_seconds:z.number().nonnegative().nullable().optional(), synthesis_seconds:z.number().nonnegative().nullable().optional(),
  running_seconds:z.number().nonnegative().nullable().optional() }).passthrough();
export const gatewayCapabilitiesSchema = z.object({ api_version: z.literal('1.0'),
  asr: z.object({ sample_rate: z.literal(16000), channels: z.literal(1), encoding: z.literal('pcm_s16le') }).passthrough(),
  tts: z.object({ upstream_connected: z.boolean(), speed: z.object({ supported: z.boolean(), minimum: z.number(), maximum: z.number(), default: z.number() }).passthrough().optional() }).passthrough(),
  session: z.object({ duplex: z.literal('half') }).passthrough(),
}).passthrough();
export const gatewayVoicesSchema = z.object({ default_voice: voice,
  voices: z.array(z.object({ voice_id: voice, label: z.string().max(120), available: z.boolean() }).passthrough()).max(64),
  stream_transport: z.literal('websocket'),
}).passthrough();

/** The remote service checks Host as well as bind address: use the IPv4 SSH tunnel. */
export function voiceGatewayOrigin(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new RobotError('VALIDATION_FAILED', '网关地址格式无效', 422); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/'
      || url.username || url.password || url.search || url.hash) {
    throw new RobotError('VALIDATION_FAILED', '语音网关请填写 http://127.0.0.1:18765，不附 /v1；先建立 SSH 隧道', 422);
  }
  return url.origin;
}

class GatewayRequestError extends RobotError {
  constructor(message: string, readonly retryable: boolean) {
    super('VOICE_GATEWAY_UNAVAILABLE', message, 503);
  }
}

export class VoiceGatewayClient {
  readonly origin: string;
  constructor(origin: string, private readonly key: string) {
    this.origin = voiceGatewayOrigin(origin);
    if (!/^[\x21-\x7e]{1,512}$/.test(key)) throw new RobotError('MODEL_UNAVAILABLE', '请先填写远端语音网关 API Key', 503);
  }
  private async request(path: string, method = 'GET', body?: unknown, signal?: AbortSignal, key?: string, timeoutMs = 8000): Promise<unknown> {
    try {
      const response = await fetch(this.origin + path, { method, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(key ? { 'Idempotency-Key': key } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!response.ok) {
        let serviceCode='';
        try {
          const result=JSON.parse((await boundedBytes(response,65536)).toString('utf8'));
          const known=new Set(['tts_capacity','sessions_full','asr_capacity','streams_full','session_busy','playback_busy','idempotency_conflict','idempotency_result_unavailable','job_not_found','no_audio','invalid_playback_state']);
          if(known.has(result?.error?.code))serviceCode=result.error.code;
        } catch { await response.body?.cancel().catch(()=>{}); }
        const detail=`（HTTP ${response.status}${serviceCode?'，'+serviceCode:''}）`;
        throw new GatewayRequestError(response.status === 401 || response.status === 403
          ? '网关拒绝认证，请核对客户端密钥和隧道地址'+detail
          : response.status === 409 ? (serviceCode==='idempotency_result_unavailable'?'远端已丢失原合成结果，本句不会自动重复生成':'远端会话或播放状态冲突，请核对上一轮状态')+detail
          : response.status === 429 ? '远端语音队列或音频缓存已满，请稍后再试；已播放结果约保留十分钟'+detail : `远端语音网关返回 HTTP ${response.status}${serviceCode?'（'+serviceCode+'）':''}`,
          [408,425,429,500,502,503,504].includes(response.status));
      }
      return JSON.parse((await boundedBytes(response, 65536)).toString('utf8')) as unknown;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof RobotError) throw error;
      throw new GatewayRequestError(error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)
        ?`远端语音网关请求超过 ${timeoutMs/1000} 秒，请检查隧道与远端负载`:'无法读取远端语音网关，请检查 SSH 隧道和服务状态',
        error instanceof TypeError || error instanceof Error&&['TimeoutError','AbortError'].includes(error.name));
    }
  }
  async inspect(signal?: AbortSignal) {
    const [health, capabilities, voices] = await Promise.all([
      this.request('/health', 'GET', undefined, signal).then(value => z.object({ gateway: z.literal('ok'), asr_websocket: z.literal('connected') }).passthrough().parse(value)),
      this.request('/v1/capabilities', 'GET', undefined, signal).then(value => gatewayCapabilitiesSchema.parse(value)),
      this.request('/v1/voices', 'GET', undefined, signal).then(value => gatewayVoicesSchema.parse(value)),
    ]);
    return { health, capabilities, voices };
  }
  async createSession(deviceId: string, voiceId: string, signal?: AbortSignal) {
    const body = z.object({ device_id: z.string().min(1).max(96), voice_id: voice }).parse({ device_id: deviceId, voice_id: voiceId });
    return sessionSchema.parse(await this.request('/v1/sessions', 'POST', body, signal));
  }
  async releaseSession(sessionId: string, signal?: AbortSignal) {
    return this.request(`/v1/sessions/${resource.parse(sessionId)}`, 'DELETE', undefined, signal);
  }
  openAsr(sessionId: string, signal: AbortSignal, onPartial: (text: string, turnId: string) => void) {
    signal.throwIfAborted();
    return new GatewayAsrTurn(new WebSocket(this.origin.replace(/^http:/, 'ws:') + `/v1/sessions/${resource.parse(sessionId)}/asr`,
      { headers: { Authorization: `Bearer ${this.key}` }, maxPayload: 65536, handshakeTimeout: 5000,
        followRedirects: false, perMessageDeflate: false }), signal, onPartial);
  }
  async synthesize(sessionId: string, turnId: string, text: string, voiceId: string, requestKey: string, signal?: AbortSignal, speed = 1, purpose?:'reply'|'waiting'|'reminder') {
    z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).parse(requestKey);
    const body = z.object({ session_id: resource, turn_id: resource, voice_id: voice,
      text: z.string().trim().min(1), sample_rate: z.literal(24000), speed: z.number().min(0.9).max(1.3),
      purpose:z.enum(['reply','waiting','reminder']).optional() })
      .parse({ session_id: sessionId, turn_id: turnId, voice_id: voiceId, text, sample_rate: 24000, speed, purpose });
    const job = jobSchema.parse(await this.request('/v1/tts', 'POST', body, signal, requestKey));
    if (speed !== 1 && job.speed !== speed) {
      await this.cancelJob(job.job_id, signal).catch(() => {});
      throw new RobotError('MODEL_UNAVAILABLE', '远端未确认所选语速，停止本次声音生成', 503);
    }
    return job;
  }
  async job(jobId: string, signal?: AbortSignal) {
    return jobSchema.parse(await this.request(`/v1/tts/${resource.parse(jobId)}`, 'GET', undefined, signal));
  }
  async cancelJob(jobId: string, signal?: AbortSignal) {
    return jobSchema.parse(await this.request(`/v1/tts/${resource.parse(jobId)}`, 'DELETE', undefined, signal));
  }
  async completedAudio(jobId: string, signal?: AbortSignal, speed = 1): Promise<Buffer> {
    try {return await this.downloadCompletedAudio(jobId,signal,speed);}
    catch(error){
      signal?.throwIfAborted();if(error instanceof RobotError)throw error;
      throw new GatewayRequestError('完整声音下载失败或超时，请检查SSH隧道和模型电脑；未开始播放',true);
    }
  }
  private async downloadCompletedAudio(jobId: string, signal?: AbortSignal, speed = 1): Promise<Buffer> {
    const job = await this.job(jobId, signal);
    if (job.status !== 'completed') throw new RobotError('MEDIA_INVALID', '远端合成尚未完成，不能交给机器人播放');
    const response = await fetch(`${this.origin}/v1/tts/${resource.parse(jobId)}/audio.pcm`, {
      headers: { Authorization: `Bearer ${this.key}` }, redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000) });
    if (!response.ok || response.headers.get('X-Audio-Sample-Rate') !== '24000'
        || response.headers.get('X-Audio-Channels') !== '1' || response.headers.get('X-Audio-Encoding') !== 'pcm_s16le') {
      await response.body?.cancel(); throw new RobotError('MEDIA_INVALID', '远端音频格式不是机器人所需的 24kHz 单声道 PCM16');
    }
    if (Number(response.headers.get('X-Audio-Speed')) !== speed) {
      await response.body?.cancel(); throw new RobotError('MEDIA_INVALID', '完整音频语速与本次设置不一致');
    }
    const pcm = await boundedBytes(response, 32 * 1024 * 1024);
    if (!pcm.length || pcm.length % 2) throw new RobotError('MEDIA_INVALID', '远端音频为空或不完整');
    if (createHash('sha256').update(pcm).digest('hex') !== response.headers.get('X-Audio-Sha256'))
      throw new RobotError('MEDIA_INVALID', '完整音频校验失败，不播放残缺回答');
    return pcm;
  }
  /** Collect every source job before any physical playback. Old gateways advertise/fall back to 500 characters per request. */
  async fullAudio(deviceId: string, voiceId: string, text: string, signal: AbortSignal, speed: number,
    guard: () => void | Promise<void>, progress?: (jobs: number, bytes: number, metrics:{queueMs:number;synthesisMs:number}) => void,
    purpose:'reply'|'waiting'|'reminder'='reply'): Promise<Buffer> {
    const capabilities = gatewayCapabilitiesSchema.parse(await this.request('/v1/capabilities', 'GET', undefined, signal));
    const declared = capabilities.tts.max_text_chars;
    const supportsPurpose=!!capabilities.tts.priorities&&typeof capabilities.tts.priorities==='object';
    const budgets=capabilities.tts.resource_budget as {generation_seconds?:unknown}|undefined;
    const generationMs=typeof budgets?.generation_seconds==='number'&&budgets.generation_seconds>0?budgets.generation_seconds*1000:240000;
    // null explicitly means no business text cap. An absent field denotes the deployed v1 gateway.
    const limit = declared === null ? null : typeof declared === 'number' && Number.isSafeInteger(declared) && declared > 0 ? declared : 500;
    const characters = Array.from(text.trim()), parts: string[] = [];
    for (let offset = 0; offset < characters.length;) {
      let end = limit === null ? characters.length : Math.min(offset + limit, characters.length);
      if (end < characters.length) {
        for (let i = end - 1; i > offset + Math.floor(limit! / 2); i--) {
          if (/[。！？!?；;\n]/u.test(characters[i]!)) { end = i + 1; break; }
        }
      }
      parts.push(characters.slice(offset, end).join('')); offset = end;
    }
    const chunks: Buffer[] = []; let total = 0, completed = 0, queueMs = 0, synthesisMs = 0;
    const deadline = performance.now() + 720000;
    for (const part of parts) {
      signal.throwIfAborted(); await guard();
      if(performance.now()>deadline)throw new RobotError('MODEL_UNAVAILABLE','整轮声音准备超时，未开始播放',503);
      const session = await this.createSession(deviceId, voiceId, signal); let jobId = '', fetched = false;
      try {
        await guard(); signal.throwIfAborted(); const turnId = randomUUID();
        const job = await this.synthesize(session.session_id, turnId, part, voiceId, `full:${turnId}`, signal, speed,supportsPurpose?purpose:undefined); jobId = job.job_id;
        const jobDeadline = Math.min(deadline, performance.now() + generationMs);
        for (;;) {
          signal.throwIfAborted(); await guard();
          const state = await this.readJobState(jobId, signal);
          if (state.status === 'completed') {queueMs+=(state.queue_seconds??0)*1000;synthesisMs+=(state.synthesis_seconds??state.running_seconds??0)*1000;break;}
          if (state.status === 'failed' || state.status === 'cancelled') throw new RobotError('MODEL_UNAVAILABLE', '远端未完成整段声音生成，保留文字，不播放前半段', 503);
          if (performance.now() > jobDeadline) throw new RobotError('MODEL_UNAVAILABLE', '完整声音生成超时，请检查模型电脑负载', 503);
          await delay(400, undefined, { signal });
        }
        const pcm = await this.completedAudio(jobId, signal, speed); await guard(); signal.throwIfAborted();
        total += pcm.length;
        if (total > 32 * 1024 * 1024) throw new RobotError('MEDIA_INVALID', '完整声音超过本机32MiB资源预算；文字完整保留，音频不会截断播放', 422);
        chunks.push(pcm); fetched = true; progress?.(++completed, total, {queueMs,synthesisMs});
      } finally {
        // The completed PCM is local. This generation session is never reused for capture or SDK playback.
        if (jobId && !fetched) await this.cancelJob(jobId).catch(() => {});
        await this.releaseSession(session.session_id).catch(() => {});
      }
    }
    if (!total) throw new RobotError('MEDIA_INVALID', '完整声音为空');
    return Buffer.concat(chunks, total);
  }
  private async readJobState(jobId:string,signal:AbortSignal){
    // Retry metadata reads only. Never repeat synthesis or physical playback.
    for(let attempt=0;;attempt++){
      signal.throwIfAborted();
      try{return await this.job(jobId,signal);}
      catch(error){
        if(!(error instanceof GatewayRequestError)||!error.retryable||attempt>=2)throw error;
        await delay(250*(attempt+1),undefined,{signal});
      }
    }
  }
  /** Legacy PCM stream reader; normal answers, reminders and cues use completedAudio/fullAudio. */
  streamedAudio(jobId: string, signal: AbortSignal, onFirstAudio: () => void, speed = 1): Promise<Buffer> {
    signal.throwIfAborted(); resource.parse(jobId);
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.origin.replace(/^http:/, 'ws:') + `/v1/tts/${jobId}/stream`, {
        headers: { Authorization: `Bearer ${this.key}` }, maxPayload: 65536, handshakeTimeout: 5000,
        followRedirects: false, perMessageDeflate: false });
      let started = false, settled = false, sequence = 0, bytes = 0;
      let expected: number|null = null;
      const chunks: Buffer[] = [];
      const finish = (error?: Error, pcm?: Buffer) => {
        if (settled) return; settled = true; clearTimeout(deadline); signal.removeEventListener('abort', abort);
        socket.terminate(); if (error) reject(error); else resolve(pcm!);
      };
      const abort = () => finish(new RobotError('SESSION_REVOKED', '本轮声音传输已取消', 401));
      const deadline = setTimeout(() => finish(new RobotError('MODEL_UNAVAILABLE', '远端短句合成超时', 503)), 90000);
      deadline.unref(); signal.addEventListener('abort', abort, { once: true });
      socket.on('message', (data, binary) => {
        if (settled) return;
        try {
          if (binary) {
            const pcm = Buffer.from(data as Buffer);
            if (!started || expected === null || pcm.length !== expected || !pcm.length || pcm.length % 2
                || bytes + pcm.length > 24000 * 2 * 60) throw new Error('Invalid PCM frame');
            if (!bytes) onFirstAudio(); bytes += pcm.length; chunks.push(pcm); expected = null; sequence++; return;
          }
          const event = z.object({ type: z.string() }).passthrough().parse(JSON.parse(data.toString()));
          if (event.type === 'heartbeat') return;
          if (event.type === 'audio.start') {
            z.object({ job_id: z.literal(jobId), sample_rate: z.literal(24000), channels: z.literal(1), encoding: z.literal('pcm_s16le'), replay_from_start: z.literal(true) }).passthrough().parse(event);
            if (speed !== 1 && event.speed !== speed) throw new Error('Audio speed differs from requested speed');
            if (started) throw new Error('Duplicate start'); started = true;
          } else if (event.type === 'audio.chunk') {
            z.object({ seq: z.literal(sequence), offset_bytes: z.literal(bytes), bytes: z.number().int().positive().max(32000) }).passthrough().parse(event);
            if (!started || expected !== null) throw new Error('Missing PCM frame'); expected = event.bytes as number;
          } else if (event.type === 'audio.end') {
            z.object({ job_id: z.literal(jobId), status: z.literal('completed'), sample_rate: z.literal(24000) }).passthrough().parse(event);
            if (!started || expected !== null || !bytes) throw new Error('Truncated audio'); finish(undefined, Buffer.concat(chunks, bytes));
          } else throw new Error('Unexpected audio event');
        } catch { finish(new RobotError('MEDIA_INVALID', '远端声音帧缺失、乱序或合成未完成；不会播放残缺音频', 503)); }
      });
      socket.on('error', () => finish(new RobotError('VOICE_GATEWAY_UNAVAILABLE', '远端声音流连接失败', 503)));
      socket.on('close', () => { if (!settled) finish(new RobotError('MEDIA_INVALID', '声音流在完成前断开', 503)); });
      if (signal.aborted) abort();
    });
  }
  async playback(sessionId: string, jobId: string, state: 'started'|'finished'|'interrupted'|'failed', signal?: AbortSignal) {
    const path = `/v1/sessions/${resource.parse(sessionId)}/playback`;
    const body = { job_id: resource.parse(jobId), state };
    // Verified against the deployed gateway: repeated receipts only update
    // session metadata. Never retry robot audio.play or arbitrary mutations.
    // Three 1.5s attempts fit inside the connector's 8s relay deadline.
    for (let attempt=0; ; attempt++) {
      signal?.throwIfAborted();
      try { return await this.request(path, 'POST', body, signal, undefined, 1500); }
      catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof GatewayRequestError) || !error.retryable || attempt >= 2) throw error;
        await delay(attempt === 0 ? 100 : 250, undefined, { signal });
      }
    }
  }
}

const asrEvent = z.object({ type: z.string(), turn_id: resource.optional(), text: z.string().max(1000).optional(),
  stable_text: z.string().max(1000).optional() }).passthrough();
/** Final-only ASR protocol; partial text never becomes Agent input. */
export class GatewayAsrTurn {
  readonly ready: Promise<string>;
  readonly result: Promise<{ turnId: string; text: string }>;
  private resolveReady!: (id: string) => void;
  private rejectReady!: (error: Error) => void;
  private resolveResult!: (value: { turnId: string; text: string }) => void;
  private rejectResult!: (error: Error) => void;
  private id = '';
  private ended = false;
  private final = false;
  private closed = false;
  private bytes = 0;
  private readonly deadline: NodeJS.Timeout;
  private readonly abort = () => this.fail(new RobotError('SESSION_REVOKED', '本轮实时识别已取消', 401));
  constructor(private readonly socket: WebSocket, private readonly signal: AbortSignal, onPartial: (text: string, id: string) => void) {
    this.ready = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
    this.result = new Promise((resolve, reject) => { this.resolveResult = resolve; this.rejectResult = reject; });
    // Abort may happen before the caller awaits either promise.
    void this.ready.catch(() => {}); void this.result.catch(() => {});
    this.deadline = setTimeout(() => this.fail(new RobotError('MODEL_UNAVAILABLE', '远端流式识别超时', 503)), 55000);
    this.deadline.unref(); signal.addEventListener('abort', this.abort, { once: true });
    socket.on('message', (data, binary) => {
      if (this.closed) return;
      try {
        if (binary) throw new Error('Unexpected binary ASR response');
        const event = asrEvent.parse(JSON.parse(data.toString()));
        if (event.type === 'session.ready') {
          if (this.id || !event.turn_id) throw new Error('Invalid ready');
          z.object({ sample_rate: z.literal(16000), channels: z.literal(1), encoding: z.literal('pcm_s16le'), max_seconds: z.number().int().min(30) }).passthrough().parse(event);
          this.id = event.turn_id; this.resolveReady(this.id);
        } else if (event.type.startsWith('asr.')) {
          if (!this.id || event.turn_id !== this.id) throw new Error('ASR turn identity mismatch');
          if (event.type === 'asr.partial' && !this.ended && !this.final) onPartial(((event.stable_text ?? '') + (event.text ?? '')).slice(0,1000), this.id);
          if (event.type === 'asr.turn_final') {
            if (!this.ended || this.final || event.text === undefined) throw new Error('Final before end or duplicate final');
            this.final = true; this.resolveResult({ turnId: this.id, text: event.text });
          }
          if (event.type === 'asr.cancelled') throw new Error('ASR cancelled');
        } else if (event.type === 'error') throw new Error('Remote input failed');
      } catch { this.fail(new RobotError('VOICE_GATEWAY_UNAVAILABLE', '远端识别结果不完整或回合不匹配；本轮不会提交助手', 503)); }
    });
    socket.on('error', () => this.fail(new RobotError('VOICE_GATEWAY_UNAVAILABLE', '实时识别连接失败，请检查隧道和凭据', 503)));
    socket.on('close', () => { if (!this.final) this.fail(new RobotError('VOICE_GATEWAY_UNAVAILABLE', '识别在最终确认前断开，已丢弃半句', 503)); else this.cleanup(); });
    if (signal.aborted) this.abort();
  }
  private cleanup() { this.closed = true; clearTimeout(this.deadline); this.signal.removeEventListener('abort', this.abort); }
  private fail(error: Error) { if (this.closed) return; this.cleanup(); this.rejectReady(error); this.rejectResult(error); this.socket.terminate(); }
  async send(pcm: Buffer) {
    await this.ready; this.signal.throwIfAborted();
    if (this.closed || this.ended || this.socket.readyState !== WebSocket.OPEN) throw new RobotError('SESSION_REVOKED', '实时输入已结束', 401);
    if (!pcm.length || pcm.length % 2 || pcm.length > 32000 || this.bytes + pcm.length > 960000) throw new RobotError('MEDIA_INVALID', '实时 PCM 块无效或超过单句上限', 422);
    if (this.socket.bufferedAmount + pcm.length > 16000) { const error = new RobotError('RESOURCE_BUSY', '实时发送积压超过 0.5 秒，请重新说这一句'); this.fail(error); throw error; }
    this.bytes += pcm.length;
    await new Promise<void>((resolve, reject) => this.socket.send(pcm, error => {
      if (error) { const failure = new RobotError('VOICE_GATEWAY_UNAVAILABLE', '音频发送失败，已丢弃本轮输入', 503); this.fail(failure); reject(failure); }
      else resolve();
    }));
  }
  async finish() {
    await this.ready; this.signal.throwIfAborted();
    if (this.closed || this.ended) throw new RobotError('SESSION_REVOKED', '实时输入已经结束', 401);
    this.ended = true; this.socket.send(JSON.stringify({ type: 'turn.end' })); return this.result;
  }
  cancel() { this.abort(); }
}

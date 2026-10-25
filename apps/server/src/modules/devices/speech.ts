import { createHash, randomBytes } from 'node:crypto';
import { z, speechSettingsInput, speechSettingsSchema, speechCheckInput, speechPreviewInput, siliconFlowSpeech, siliconFlowVoices, bailianSpeech, type SpeechSettings, type SpeechSettingsInput, type VoiceReadiness } from '@orulink/shared';
import { encryptKey, decryptKey } from '../assistant/provider.js';
import { providerFetch, connectionError, endpointUrl } from '../assistant/transport.js';
import { boundedBytes, loopbackOrigin, RobotError } from '../../integrations/robot/RobotClient.js';
import { validateRecordingWav, normalizeTtsWav } from '../../integrations/robot/audio.js';
import { systemVoices, synthesizeSystem, closeSystemSpeech } from '../../integrations/robot/system-speech.js';
import type { RobotService, Actor } from './service.js';

type Stored = Omit<SpeechSettings, 'asr'|'tts'> & {
  asr: Omit<SpeechSettings['asr'], 'hasApiKey'|'credentialSource'> & { encryptedKey: string|null };
  tts: Omit<SpeechSettings['tts'], 'hasApiKey'|'credentialSource'> & { encryptedKey: string|null };
};
type Guard = () => void | Promise<void>;
const noGuard: Guard = () => {};
const checksum = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const serviceName = (provider: SpeechSettings['asr']['provider']) => ({ bailian: '阿里云百炼', custom: '自定义云端', siliconflow: '硅基流动', local: '本机' })[provider];

/** A user-requested probe exercises authentication and inference without opening a microphone. */
function silenceWav(): Buffer {
  const wav = Buffer.alloc(44 + 32000);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(32000, 40);
  return wav;
}

function bailianText(payload: unknown): string {
  const result = z.object({ output: z.object({
    text: z.string().optional(),
    output: z.object({ sentence: z.object({ text: z.string() }).passthrough().optional() }).passthrough().optional(),
    sentence: z.object({ text: z.string() }).passthrough().optional(),
    choices: z.array(z.object({ message: z.object({ content: z.array(z.object({ text: z.string().optional() }).passthrough()) }).passthrough() }).passthrough()).optional(),
  }).passthrough() }).passthrough().parse(payload);
  const output = result.output;
  const text = output.text ?? output.output?.sentence?.text ?? output.sentence?.text
    ?? output.choices?.[0]?.message.content.map(part => part.text ?? '').join('');
  return z.string().max(1000).parse(text).trim();
}

/** Show actionable diagnostics without returning raw provider bodies or credentials. */
async function speechFailure(response: Response, target: 'asr'|'tts'): Promise<string> {
  let providerCode = '', category = '';
  try {
    const payload: unknown = JSON.parse((await boundedBytes(response, 16384)).toString('utf8'));
    if (payload && typeof payload === 'object') {
      const data = payload as Record<string, unknown>;
      const nested = data.error && typeof data.error === 'object' ? data.error as Record<string, unknown> : data;
      const code = nested.code ?? data.code;
      if ((typeof code === 'string' || typeof code === 'number') && /^[A-Za-z0-9_.-]{1,40}$/.test(String(code))) providerCode = String(code);
      category = typeof nested.message === 'string' ? nested.message.slice(0, 1000) : '';
    }
  } catch { /* Non-JSON and oversized errors still retain their HTTP status. */ }
  finally { void response.body?.cancel().catch(() => {}); }
  const status = response.status;
  const reason = /real.?name|identity verification|实名认证|身份认证/i.test(category) ? '服务商要求账号实名认证，请在服务商控制台完成'
    : /balance|credit|insufficient|余额|额度不足/i.test(category) ? '服务商提示余额或额度不足，请在控制台确认'
    : status === 401 || status === 403 ? 'API Key 无效或没有此模型权限，请检查密钥和账号权限'
    : status === 429 ? '服务商限流或额度不足，请稍后手动重试并核对控制台'
    : status === 404 ? '模型或语音接口不存在，请核对服务配置'
    : status === 400 || status === 422 ? /audio|file|format|decode|音频|文件|格式/i.test(category) ? '服务商未接受音频文件，请检查录音格式或使用短录音转写排查' : '服务商拒绝了请求参数，请核对模型和账号限制'
    : status === 402 ? '服务商要求可用余额，请在控制台确认模型计费和额度'
    : status >= 500 ? '语音服务暂时不可用或推理失败，请稍后手动重试'
    : '语音服务没有返回成功结果，请检查服务配置';
  return `${target === 'asr' ? '语音识别 ASR' : '声音合成 TTS'}：${reason}（HTTP ${status}${providerCode ? `，服务代码 ${providerCode}` : ''}）`;
}

/** Per-account speech credentials stay in the backend; workers receive only private audio assets. */
export class RobotSpeechService {
  private replays = new Map<string, { hash: string; expires: number; result: Promise<unknown> }>();
  private previews = new Map<string, { hash: string; expires: number; result: Promise<Buffer> }>();
  private controllers = new Set<AbortController>();
  private closing = false;
  constructor(readonly robot: RobotService, private readonly assertEditable: () => void) {
    robot.db.getDb().exec('CREATE TABLE IF NOT EXISTS robot_speech_settings(owner_id TEXT PRIMARY KEY, dto TEXT NOT NULL)');
  }
  private stored(actor: Actor): Stored {
    this.assertActor(actor);
    const row = this.robot.db.queryOne<{ dto: string }>('SELECT dto FROM robot_speech_settings WHERE owner_id=?', actor.userId);
    if (row) return JSON.parse(row.dto) as Stored;
    const asrLocal = !!process.env.ORULINK_ASR_URL, ttsLocal = !!process.env.ORULINK_TTS_URL;
    return {
      version: 0,
      asr: { provider: asrLocal ? 'local' : 'bailian', apiBaseUrl: asrLocal ? process.env.ORULINK_ASR_URL!.replace(/\/$/,'') + '/v1' : bailianSpeech.baseUrl, model: asrLocal ? process.env.ORULINK_ASR_MODEL ?? 'whisper-1' : bailianSpeech.asrModel, cloudConsent: false, encryptedKey: null },
      tts: { provider: ttsLocal ? 'local' : 'system', apiBaseUrl: ttsLocal ? process.env.ORULINK_TTS_URL!.replace(/\/$/,'') + '/v1' : '', model: ttsLocal ? process.env.ORULINK_TTS_MODEL ?? 'tts-1' : 'windows-speech', voice: ttsLocal ? process.env.ORULINK_TTS_VOICE ?? 'alloy' : '', speed: 1, useAsrKey: false, cloudConsent: false, paidConsent: false, encryptedKey: null },
    };
  }
  private assertActor(actor: Actor) {
    if (this.closing) throw new RobotError('SESSION_REVOKED', '声音服务正在关闭', 503);
    if (this.robot.session(actor.userId, actor.sessionId).version !== actor.version) throw new RobotError('SESSION_REVOKED', '登录会话已变化', 401);
  }
  private environmentKey(stored: Stored, target: 'asr'|'tts') {
    if (stored.version !== 0) return '';
    if (target === 'asr' && stored.asr.provider === 'bailian') return process.env.DASHSCOPE_API_KEY ?? '';
    return process.env[target === 'asr' ? 'ORULINK_ASR_API_KEY' : 'ORULINK_TTS_API_KEY'] ?? '';
  }
  private credentialSource(stored: Stored, target: 'asr'|'tts'): SpeechSettings['asr']['credentialSource'] {
    if (target === 'tts' && stored.tts.provider === 'system') return 'none';
    if (target === 'tts' && stored.tts.useAsrKey) return this.credentialSource(stored, 'asr') === 'none' ? 'none' : 'asr';
    return stored[target].encryptedKey ? 'saved' : this.environmentKey(stored, target) ? 'environment' : 'none';
  }
  settings(actor: Actor): SpeechSettings {
    const stored = this.stored(actor);
    const { encryptedKey: _asr, ...asr } = stored.asr, { encryptedKey: _tts, ...tts } = stored.tts;
    const asrSource = this.credentialSource(stored, 'asr'), ttsSource = this.credentialSource(stored, 'tts');
    return speechSettingsSchema.parse({ version: stored.version, asr: { ...asr, hasApiKey: asrSource !== 'none', credentialSource: asrSource }, tts: { ...tts, hasApiKey: ttsSource !== 'none', credentialSource: ttsSource } });
  }
  private base(provider: SpeechSettings['asr']['provider'], raw: string): URL {
    if (provider !== 'local') {
      let url: URL;
      try { url = endpointUrl(raw); } catch { throw new RobotError('VALIDATION_FAILED', '云端 API 地址须为有效 HTTPS 基础地址，不能包含密钥、查询参数或内网地址', 422); }
      if (url.protocol !== 'https:') throw new RobotError('VALIDATION_FAILED', '云端语音服务须使用 HTTPS 地址', 422);
      url.pathname = url.pathname.replace(/\/(audio\/transcriptions|services\/aigc\/multimodal-generation\/generation)\/?$/, '').replace(/\/$/, '') || '/';
      if (provider === 'bailian' && !url.pathname.endsWith('/api/v1')) throw new RobotError('VALIDATION_FAILED', '百炼请填写以 /api/v1 结尾的 DashScope 地址，支持业务空间专属域名', 422);
      return url;
    }
    let url: URL; try { url = new URL(raw); } catch { throw new RobotError('VALIDATION_FAILED', '本机 API 地址格式无效', 422); }
    if (!['/v1', '/v1/'].includes(url.pathname)) throw new RobotError('VALIDATION_FAILED', '本机服务请填写 http://127.0.0.1:端口/v1', 422);
    try { loopbackOrigin(raw.replace(/\/v1\/?$/, '')); } catch { throw new RobotError('VALIDATION_FAILED', '本机语音服务须使用 127.0.0.1 或 [::1] 的 HTTP 地址', 422); }
    url.pathname = '/v1'; return url;
  }
  private save(actor: Actor, raw: SpeechSettingsInput) {
    this.assertEditable(); const prior = this.stored(actor);
    if (prior.version !== raw.expectedVersion) throw new RobotError('VERSION_CONFLICT', '声音服务配置已更新，请载入最新配置');
    const asrBase = this.base(raw.asr.provider, raw.asr.apiBaseUrl).toString().replace(/\/$/, '');
    if (raw.asr.provider === 'bailian' && /(?:filetrans|streaming|realtime|message)(?:-|$)/i.test(raw.asr.model)) throw new RobotError('VALIDATION_FAILED', '当前百炼接入使用短句 HTTP 识别，请填写 qwen-audio-3.1-asr-flash；实时或长文件模型使用不同协议', 422);
    let ttsBase = '';
    if (raw.tts.provider !== 'system') ttsBase = this.base(raw.tts.provider, raw.tts.apiBaseUrl).toString().replace(/\/$/, '');
    if (raw.tts.provider === 'siliconflow' && ttsBase !== siliconFlowSpeech.baseUrl) throw new RobotError('VALIDATION_FAILED', '硅基流动声音须使用官方 API 基础地址', 422);
    if (raw.tts.provider === 'siliconflow' && (raw.tts.model !== siliconFlowSpeech.ttsModel || !siliconFlowVoices.some(v => raw.tts.voice === v.id))) throw new RobotError('VALIDATION_FAILED', '请选择支持的 CosyVoice2 声音', 422);
    if (raw.tts.useAsrKey && (raw.asr.provider !== 'siliconflow' || raw.tts.provider !== 'siliconflow' || asrBase !== ttsBase)) throw new RobotError('VALIDATION_FAILED', '只有识别和声音都使用同一硅基流动官方地址时才能共用密钥', 422);
    const key = (target: 'asr'|'tts', value: string|null|undefined) => {
      if (target === 'tts' && (raw.tts.provider === 'system' || raw.tts.useAsrKey)) return null;
      if (value === null) return null;
      if (value) return encryptKey(`robot-speech:${actor.userId}:${target}`, value);
      if (prior[target].provider !== raw[target].provider || prior[target].apiBaseUrl.replace(/\/$/, '') !== raw[target].apiBaseUrl.replace(/\/$/, '')) return null;
      const env = this.environmentKey(prior, target);
      return prior[target].encryptedKey ?? (env ? encryptKey(`robot-speech:${actor.userId}:${target}`, env) : null);
    };
    const { apiKey: _asrKey, ...asr } = raw.asr, { apiKey: _ttsKey, ...tts } = raw.tts;
    const stored: Stored = { version: prior.version + 1, asr: { ...asr, apiBaseUrl: asrBase, encryptedKey: key('asr', raw.asr.apiKey) }, tts: { ...tts, apiBaseUrl: ttsBase, model: tts.provider === 'system' ? 'windows-speech' : tts.model, encryptedKey: key('tts', raw.tts.apiKey) } };
    this.assertActor(actor); this.assertEditable();
    this.robot.db.execute('INSERT INTO robot_speech_settings VALUES (?,?) ON CONFLICT(owner_id) DO UPDATE SET dto=excluded.dto', actor.userId, JSON.stringify(stored));
    return this.settings(actor);
  }
  private fresh(actor: Actor, version: number) {
    const stored = this.stored(actor);
    if (stored.version !== version) throw new RobotError('VERSION_CONFLICT', '声音服务配置已变化，请使用新配置重试');
    return stored;
  }
  private key(actor: Actor, stored: Stored, target: 'asr'|'tts'): string {
    if (target === 'tts' && stored.tts.useAsrKey) return this.key(actor, stored, 'asr');
    const encrypted = stored[target].encryptedKey;
    return encrypted ? decryptKey(`robot-speech:${actor.userId}:${target}`, encrypted) : this.environmentKey(stored, target);
  }
  private configured(stored: Stored, target: 'asr'|'tts'): VoiceReadiness {
    const config = stored[target];
    if (config.provider === 'system') return { ready: process.platform === 'win32', message: '本机声音不调用付费 API，需已安装中文语音' };
    try { this.base(config.provider, config.apiBaseUrl); } catch { return { ready: false, message: '语音 API 地址无效，请重新配置' }; }
    if (config.provider !== 'local') {
      const name = serviceName(config.provider);
      if (this.credentialSource(stored, target) === 'none') return { ready: false, message: `${target === 'asr' ? '识别' : '声音'}服务尚未填写${name} API Key` };
      if (!config.cloudConsent) return { ready: false, message: `请在声音服务配置中同意将${target === 'asr' ? '单句录音' : '回答文字'}交给${name}处理` };
      if (target === 'tts' && !stored.tts.paidConsent) return { ready: false, message: '硅基流动 TTS 当前收费，请确认计费或选择本机声音' };
    }
    return { ready: true, message: `${serviceName(config.provider)}${target === 'asr' ? '识别' : '声音'}已配置，实际推理结果在使用时确认` };
  }
  async readiness(actor: Actor) {
    const stored = this.stored(actor); const asr = this.configured(stored, 'asr'); let tts = this.configured(stored, 'tts');
    if (stored.tts.provider === 'system') {
      const installed = await systemVoices(); this.fresh(actor, stored.version);
      const present = installed.voices.some(v => stored.tts.voice ? v.name === stored.tts.voice : v.language.startsWith('zh-'));
      tts = { ready: present, message: present ? 'Windows 本机声音已就绪，不调用付费语音 API' : installed.available ? '本机尚未安装中文语音，请安装或选择已有声音' : installed.message };
    }
    return { asr, tts };
  }
  voices(actor: Actor) { this.assertActor(actor); return systemVoices().then(value => { this.assertActor(actor); return value; }); }
  private async request(actor: Actor, version: number, target: 'asr'|'tts', path: string, body: Buffer|string|undefined, contentType: string|undefined, signal: AbortSignal, guard: Guard): Promise<Response> {
    await guard(); const stored = this.fresh(actor, version), ready = this.configured(stored, target);
    if (!ready.ready) throw new RobotError('MODEL_UNAVAILABLE', ready.message, 503);
    const config = stored[target]; if (config.provider === 'system') throw new RobotError('VALIDATION_FAILED', '本机声音不使用 HTTP API', 422);
    const base = this.base(config.provider, config.apiBaseUrl), key = this.key(actor, stored, target);
    signal.throwIfAborted();
    try {
      const response = await providerFetch(base)(base.toString().replace(/\/$/, '') + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(contentType ? { 'Content-Type': contentType } : {}), ...(config.provider === 'bailian' ? { 'X-DashScope-SSE': 'disable' } : {}), ...(body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body)) }) }, ...(body === undefined ? {} : { body }), signal });
      await guard(); this.fresh(actor, version); signal.throwIfAborted();
      if (!response.ok) {
        throw new RobotError('MODEL_UNAVAILABLE', await speechFailure(response, target), 503);
      }
      return response;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof RobotError) throw error;
      throw new RobotError('MODEL_UNAVAILABLE', `${target === 'asr' ? '语音识别 ASR' : '声音合成 TTS'}：${connectionError(error).replaceAll('模型', '语音')}`, 503);
    }
  }
  private async operation<T>(parent: AbortSignal|undefined, work: (signal: AbortSignal) => Promise<T>) {
    if (this.closing) throw new RobotError('MODEL_UNAVAILABLE', '声音服务正在关闭', 503);
    const controller = new AbortController(); this.controllers.add(controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000), ...(parent ? [parent] : [])]);
    try { return await work(signal); }
    catch (error) { if (signal.aborted) throw new RobotError('MODEL_UNAVAILABLE', '语音请求已停止或超时；回答文字仍可在网页查看', 503); throw error; }
    finally { this.controllers.delete(controller); }
  }
  transcribe(actor: Actor, version: number, bytes: Buffer, signal?: AbortSignal, guard: Guard = noGuard): Promise<string> {
    validateRecordingWav(bytes);
    return this.operation(signal, async current => {
      const stored = this.fresh(actor, version);
      let response: Response;
      if (stored.asr.provider === 'bailian') {
        const audio = `data:audio/wav;base64,${bytes.toString('base64')}`;
        // Qwen-Audio 3.x uses input_audio; the older Qwen3-ASR native API uses audio.
        const legacy = stored.asr.model.startsWith('qwen3-asr-');
        const body = JSON.stringify({ model: stored.asr.model,
          input: { messages: [{ role: 'user', content: [legacy ? { audio } : { type: 'input_audio', input_audio: { data: audio } }] }] },
          parameters: legacy ? { asr_options: { enable_itn: true } } : { format: 'wav', sample_rate: '16000' },
        });
        response = await this.request(actor, version, 'asr', '/services/aigc/multimodal-generation/generation', body, 'application/json', current, guard);
      } else {
        const boundary = 'orulink_' + randomBytes(24).toString('hex');
        const form = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${stored.asr.model}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="utterance.wav"\r\nContent-Type: audio/wav\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
        response = await this.request(actor, version, 'asr', '/audio/transcriptions', form, `multipart/form-data; boundary=${boundary}`, current, guard);
      }
      let text: string;
      try {
        const payload: unknown = JSON.parse((await boundedBytes(response, 65536)).toString('utf8'));
        text = stored.asr.provider === 'bailian' ? bailianText(payload) : z.object({ text: z.string().max(1000) }).passthrough().parse(payload).text.trim();
      }
      catch { throw new RobotError('MODEL_UNAVAILABLE', '识别接口没有返回有效文字', 503); }
      await guard(); this.fresh(actor, version); current.throwIfAborted(); return text;
    });
  }
  synthesize(actor: Actor, version: number, text: string, signal?: AbortSignal, guard: Guard = noGuard, speedOverride?: number): Promise<Buffer> {
    return this.operation(signal, async current => {
      await guard(); const stored = this.fresh(actor, version), config = stored.tts;
      const input = z.string().trim().min(1).parse(text);
      const speed = speedOverride === undefined ? config.speed : z.number().min(0.9).max(1.3).parse(speedOverride);
      let wav: Buffer;
      if (config.provider === 'system') wav = await synthesizeSystem(input, config.voice, speed, current);
      else {
        const body = JSON.stringify({ model: config.model, voice: config.provider === 'siliconflow' ? `${config.model}:${config.voice}` : config.voice, input, speed, response_format: 'wav', sample_rate: 24000 });
        const response = await this.request(actor, version, 'tts', '/audio/speech', body, 'application/json', current, guard);
        wav = normalizeTtsWav(await boundedBytes(response, 4194304));
      }
      await guard(); this.fresh(actor, version); current.throwIfAborted(); return wav;
    });
  }
  transcribeMedia(actor: Actor, mediaId: string, consent: boolean, key: string) {
    if (!consent) throw new RobotError('PROCESSING_CONSENT_REQUIRED', '请先同意使用配置的识别服务处理此录音', 403);
    const row = this.robot.media(actor, mediaId);
    if (JSON.parse(row.dto).kind !== 'wav') throw new RobotError('MEDIA_INVALID', '只能识别本人的 WAV 录音');
    const version = this.settings(actor).version;
    return this.replay(this.replays, actor, 'recording', key, { mediaId, consent }, 512, async () => {
      const text = await this.transcribe(actor, version, Buffer.from(row.bytes), undefined, () => { this.robot.media(actor, mediaId); });
      return { text, requiresConfirmation: true };
    });
  }
  private replay<T>(map: Map<string, { hash: string; expires: number; result: Promise<T> }>, actor: Actor, action: string, key: string, input: unknown, limit: number, work: () => Promise<T>): Promise<T> {
    this.assertActor(actor); const name = `${actor.userId}:${actor.sessionId}:${action}:${key}`, hash = checksum(input);
    for (const [name, entry] of map) if (entry.expires <= Date.now()) map.delete(name);
    const old = map.get(name);
    if (old) { if (old.hash !== hash) throw new RobotError('IDEMPOTENCY_CONFLICT', '同一请求编号的声音操作内容不一致'); return old.result.then(value => { this.assertActor(actor); return value; }); }
    if (map.size >= limit) throw new RobotError('RATE_LIMITED', '声音操作过于频繁，请稍后重试', 429);
    const result = Promise.resolve().then(work); map.set(name, { hash, result, expires: Date.now() + 10 * 60000 }); return result;
  }
  execute(actor: Actor, action: 'settings'|'check', raw: unknown, key: string) {
    const input = (action === 'settings' ? speechSettingsInput : speechCheckInput).parse(raw);
    if (action === 'check') this.fresh(actor, input.expectedVersion);
    return this.replay(this.replays, actor, action, key, input, 512, async () => {
      if (action === 'settings') return this.save(actor, speechSettingsInput.parse(input));
      const check = speechCheckInput.parse(input), stored = this.fresh(actor, check.expectedVersion);
      const ready = (await this.readiness(actor))[check.target];
      if (!ready.ready) return { ...ready, target: check.target, version: stored.version };
      if (check.target === 'tts' && stored.tts.provider === 'system') return { ...ready, target: check.target, version: stored.version };
      if (check.target === 'asr' && stored.asr.provider === 'bailian') {
        await this.transcribe(actor, stored.version, silenceWav());
        this.fresh(actor, stored.version);
        return { target: check.target, version: stored.version, ready: true, message: '百炼已成功处理 1 秒静音，密钥、模型与识别接口调用通过。人声识别效果请用短录音或唤醒对话确认。' };
      }
      return this.operation(undefined, async signal => {
        const response = await this.request(actor, stored.version, check.target, '/models', undefined, undefined, signal, noGuard);
        let models: { data: { id: string }[] };
        try { models = z.object({ data: z.array(z.object({ id: z.string().max(200) })).max(10000) }).parse(JSON.parse((await boundedBytes(response, 2097152)).toString('utf8'))); }
        catch { throw new RobotError('MODEL_UNAVAILABLE', '此服务未提供有效模型目录，请检查后使用录音转写或声音试听确认推理', 503); }
        this.fresh(actor, stored.version); signal.throwIfAborted(); const found = models.data.some(m => m.id === stored[check.target].model);
        return { target: check.target, version: stored.version, ready: found, message: found ? '密钥认证与模型目录检查通过；尚未执行语音推理' : '接口可连接，但模型目录中未找到所选模型，请核对模型权限' };
      });
    });
  }
  preview(actor: Actor, raw: unknown, key: string) {
    const input = speechPreviewInput.parse(raw); this.fresh(actor, input.expectedVersion);
    return this.replay(this.previews, actor, 'preview', key, input, 16, () => this.synthesize(actor, input.expectedVersion, '我在，听到你啦。有什么校园里的事情想一起聊聊？'));
  }
  shutdown() { this.closing = true; for (const controller of this.controllers) controller.abort(); closeSystemSpeech(); this.previews.clear(); this.replays.clear(); }
}

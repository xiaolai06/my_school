import { createHash } from 'node:crypto';
import { voiceGatewaySettingsInput, voiceGatewaySettingsSchema, voiceGatewayCheckInput,
  voiceGatewayCheckSchema, type VoiceGatewaySettings } from '@orulink/shared';
import { encryptKey, decryptKey } from '../assistant/provider.js';
import { RobotError } from '../../integrations/robot/RobotClient.js';
import { VoiceGatewayClient, voiceGatewayOrigin } from '../../integrations/robot/VoiceGatewayClient.js';
import type { RobotService, Actor } from './service.js';

type Stored = { version: number; origin: string; voiceId: string; transferConsent: boolean; encryptedKey: string|null };
/** Account-owned gateway credentials, separate from the legacy HTTP speech providers. */
export class RobotVoiceGatewayService {
  private readonly replays = new Map<string, { hash: string; expires: number; result: Promise<unknown> }>();
  constructor(private readonly robot: RobotService, private readonly assertEditable: () => void) {
    robot.db.getDb().exec('CREATE TABLE IF NOT EXISTS robot_voice_gateway_settings(owner_id TEXT PRIMARY KEY, dto TEXT NOT NULL)');
  }
  private stored(actor: Actor): Stored {
    this.assertActor(actor);
    const row = this.robot.db.queryOne<{ dto: string }>('SELECT dto FROM robot_voice_gateway_settings WHERE owner_id=?', actor.userId);
    return row ? JSON.parse(row.dto) as Stored : { version: 0, origin: 'http://127.0.0.1:18765', voiceId: 'march7', transferConsent: false, encryptedKey: null };
  }
  private assertActor(actor: Actor) {
    if (this.robot.session(actor.userId, actor.sessionId).version !== actor.version) throw new RobotError('SESSION_REVOKED', '登录会话已变化', 401);
  }
  settings(actor: Actor): VoiceGatewaySettings {
    const { encryptedKey, ...fields } = this.stored(actor);
    return voiceGatewaySettingsSchema.parse({ ...fields, hasApiKey: !!encryptedKey, integration: 'streaming' });
  }
  async execute(actor: Actor, action: 'settings'|'check', raw: unknown, key: string): Promise<unknown> {
    this.assertActor(actor);
    const input = action === 'settings' ? voiceGatewaySettingsInput.parse(raw) : voiceGatewayCheckInput.parse(raw);
    const name = `${actor.userId}:${actor.sessionId}:${action}:${key}`;
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    for (const [name, value] of this.replays) if (value.expires <= Date.now()) this.replays.delete(name);
    const previous = this.replays.get(name);
    if (previous) {
      if (previous.hash !== hash) throw new RobotError('IDEMPOTENCY_CONFLICT', '同一网关请求编号对应不同内容');
      return previous.result;
    }
    if (this.replays.size >= 512) throw new RobotError('RATE_LIMITED', '网关请求过于频繁，请稍后重试', 429);
    const result = (async () => action === 'settings' ? this.save(actor, input) : this.check(actor, input))();
    this.replays.set(name, { hash, expires: Date.now() + 20 * 60_000, result });
    return result;
  }
  private save(actor: Actor, raw: unknown) {
    const input = voiceGatewaySettingsInput.parse(raw), previous = this.stored(actor);
    this.assertEditable();
    if (input.expectedVersion !== previous.version) throw new RobotError('VERSION_CONFLICT', '网关配置已更新，请重新载入');
    const origin = voiceGatewayOrigin(input.origin);
    const encryptedKey = input.apiKey === null ? null : input.apiKey
      ? encryptKey(`robot-voice-gateway:${actor.userId}`, input.apiKey)
      : origin === previous.origin ? previous.encryptedKey : null;
    const saved: Stored = { version: previous.version + 1, origin, voiceId: input.voiceId, transferConsent: input.transferConsent, encryptedKey };
    this.assertActor(actor); this.assertEditable();
    this.robot.db.execute('INSERT INTO robot_voice_gateway_settings VALUES (?,?) ON CONFLICT(owner_id) DO UPDATE SET dto=excluded.dto', actor.userId, JSON.stringify(saved));
    return this.settings(actor);
  }
  /** Callers still verify device/worker/generation on the live audio run. */
  client(actor: Actor, version: number): VoiceGatewayClient {
    const saved = this.stored(actor);
    if (saved.version !== version) throw new RobotError('VERSION_CONFLICT', '网关配置发生变化，请重新开启');
    if (!saved.transferConsent) throw new RobotError('FORBIDDEN', '请确认唤醒后录音和回答文字交给自己的模型电脑处理', 403);
    return this.authenticated(actor, saved);
  }
  private authenticated(actor: Actor, saved: Stored) {
    if (!saved.encryptedKey) throw new RobotError('MODEL_UNAVAILABLE', '请填写远端客户端 API Key；不要使用配对码或账号编号', 503);
    return new VoiceGatewayClient(saved.origin, decryptKey(`robot-voice-gateway:${actor.userId}`, saved.encryptedKey));
  }
  private async check(actor: Actor, raw: unknown) {
    const { expectedVersion } = voiceGatewayCheckInput.parse(raw), saved = this.stored(actor);
    if (expectedVersion !== saved.version) throw new RobotError('VERSION_CONFLICT', '请保存或重新载入网关配置后检查');
    const result = await this.authenticated(actor, saved).inspect();
    this.assertActor(actor);
    if (this.stored(actor).version !== saved.version) throw new RobotError('VERSION_CONFLICT', '检查期间配置改变，请重新检查');
    const available = result.voices.voices.some(v => v.voice_id === saved.voiceId && v.available);
    return voiceGatewayCheckSchema.parse({ version: saved.version, checkedAt: new Date().toISOString(),
      reachable: true, asrConnected: true, ttsConnected: result.capabilities.tts.upstream_connected,
      inferenceVerified: false, robotPlaybackVerified: false, streamingAsr: true,
      streamingTts: result.voices.stream_transport === 'websocket', halfDuplex: true,
      defaultVoice: result.voices.default_voice,
      speed: result.capabilities.tts.speed ? { supported: result.capabilities.tts.speed.supported,
        min: result.capabilities.tts.speed.minimum, max: result.capabilities.tts.speed.maximum, default: result.capabilities.tts.speed.default } : undefined,
      voices: result.voices.voices.map(v => ({ voiceId: v.voice_id, label: v.label, available: v.available })),
      message: !available ? '网关已连接，但所选音色未就绪，请换一个可用音色'
        : !result.capabilities.tts.upstream_connected ? 'ASR 已连接，TTS 上游未就绪'
        : '网关、ASR 与 TTS 已接通；选择「模型电脑流式」并开启监听后使用。这次只检查连接，不进行推理或播放' });
  }
}

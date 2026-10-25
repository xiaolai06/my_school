import { z } from 'zod';

export const voiceGatewaySettingsInput = z.object({
  expectedVersion: z.number().int().nonnegative(),
  origin: z.string().trim().max(200),
  voiceId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  apiKey: z.string().trim().min(1).max(512).regex(/^[\x21-\x7e]+$/).nullable().optional(),
  transferConsent: z.boolean(),
}).strict();
export const voiceGatewaySettingsSchema = voiceGatewaySettingsInput.omit({ expectedVersion: true, apiKey: true }).extend({
  version: z.number().int().nonnegative(), hasApiKey: z.boolean(),
  integration: z.literal('streaming'),
}).strict();
export const voiceGatewayCheckInput = z.object({ expectedVersion: z.number().int().nonnegative() }).strict();
export const voiceGatewayCheckSchema = z.object({
  version: z.number().int().nonnegative(), checkedAt: z.string().datetime(),
  reachable: z.boolean(), asrConnected: z.boolean(), ttsConnected: z.boolean(),
  inferenceVerified: z.literal(false), robotPlaybackVerified: z.literal(false),
  streamingAsr: z.boolean(), streamingTts: z.boolean(), halfDuplex: z.boolean(),
  defaultVoice: z.string().max(80),
  speed: z.object({ supported: z.boolean(), min: z.number(), max: z.number(), default: z.number() }).strict()
    .default({ supported: false, min: 1, max: 1, default: 1 }),
  voices: z.array(z.object({ voiceId: z.string().max(80), label: z.string().max(120), available: z.boolean() }).strict()).max(64),
  message: z.string().max(300),
}).strict();
export type VoiceGatewaySettings = z.infer<typeof voiceGatewaySettingsSchema>;
export type VoiceGatewayCheck = z.infer<typeof voiceGatewayCheckSchema>;

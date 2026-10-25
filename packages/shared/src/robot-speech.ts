import { z } from 'zod';

export const siliconFlowSpeech = {
  baseUrl: 'https://api.siliconflow.cn/v1',
  asrModel: 'FunAudioLLM/SenseVoiceSmall',
  ttsModel: 'FunAudioLLM/CosyVoice2-0.5B',
} as const;
export const bailianSpeech = {
  baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
  singaporeBaseUrl: 'https://dashscope-intl.aliyuncs.com/api/v1',
  asrModel: 'qwen-audio-3.1-asr-flash',
  docsUrl: 'https://www.alibabacloud.com/help/en/model-studio/fun-asr-flash-recorded-speech-recognition-http-api',
  keyDocsUrl: 'https://help.aliyun.com/zh/model-studio/get-api-key',
} as const;
export const siliconFlowVoices = [
  { id: 'claire', label: 'Claire · 温柔女声' }, { id: 'diana', label: 'Diana · 欢快女声' },
  { id: 'anna', label: 'Anna · 沉稳女声' }, { id: 'bella', label: 'Bella · 热情女声' },
  { id: 'alex', label: 'Alex · 沉稳男声' }, { id: 'benjamin', label: 'Benjamin · 低沉男声' },
  { id: 'charles', label: 'Charles · 磁性男声' }, { id: 'david', label: 'David · 欢快男声' },
] as const;
const model = z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9._:/-]+$/);
// Empty inputs retain an existing key; null explicitly removes it. Keys never appear in a read DTO.
const apiKey = z.string().trim().min(1).max(512).regex(/^[\x21-\x7e]+$/).nullable().optional();
const baseUrl = z.string().trim().max(200);
const asrFields = {
  provider: z.enum(['bailian', 'custom', 'siliconflow', 'local']), apiBaseUrl: baseUrl, model,
  cloudConsent: z.boolean(),
};
const ttsFields = {
  provider: z.enum(['system', 'siliconflow', 'local']), apiBaseUrl: baseUrl, model,
  voice: z.string().trim().max(160), speed: z.number().min(0.5).max(2),
  useAsrKey: z.boolean(), cloudConsent: z.boolean(), paidConsent: z.boolean(),
};
export const speechSettingsInput = z.object({
  expectedVersion: z.number().int().nonnegative(),
  asr: z.object({ ...asrFields, apiKey }).strict(),
  tts: z.object({ ...ttsFields, apiKey }).strict(),
}).strict();
const keyState = { hasApiKey: z.boolean(), credentialSource: z.enum(['none', 'saved', 'environment', 'asr']) };
export const speechSettingsSchema = z.object({
  version: z.number().int().nonnegative(),
  asr: z.object({ ...asrFields, ...keyState }).strict(),
  tts: z.object({ ...ttsFields, ...keyState }).strict(),
}).strict();
export const speechCheckInput = z.object({ expectedVersion: z.number().int().nonnegative(), target: z.enum(['asr', 'tts']) }).strict();
export const speechPreviewInput = z.object({ expectedVersion: z.number().int().nonnegative() }).strict();
export const speechCheckSchema = z.object({ target: z.enum(['asr', 'tts']), version: z.number().int().nonnegative(), ready: z.boolean(), message: z.string().max(300) }).strict();
export const systemVoicesSchema = z.object({
  available: z.boolean(), message: z.string().max(300),
  voices: z.array(z.object({ name: z.string().max(160), language: z.string().max(32) }).strict()).max(100),
}).strict();
export type SpeechSettings = z.infer<typeof speechSettingsSchema>;
export type SpeechSettingsInput = z.infer<typeof speechSettingsInput>;
export type SpeechCheck = z.infer<typeof speechCheckSchema>;
export type SystemVoices = z.infer<typeof systemVoicesSchema>;

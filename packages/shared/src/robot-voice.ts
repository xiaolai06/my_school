import { z } from 'zod';

export const voiceSettingsInput = z.object({
  expectedVersion: z.number().int().nonnegative(),
  mode:z.enum(['conversation','wake_only']).default('conversation'),
  transport: z.enum(['http', 'gateway']).default('http'),
  wakeWord: z.string().trim().regex(/^[\u4e00-\u9fff]{3,8}$/, '请输入 3–8 个汉字的唤醒词'),
  profileId: z.string().min(1).max(100),
  silenceMs: z.number().int().min(450).max(1500).default(700),
  // null: keep listening; 0: require wake after each reply; positive: idle timeout.
  idleToWakeSeconds: z.number().int().min(0).max(600).nullable().default(null),
  // Legacy clients only. New workers use idleToWakeSeconds.
  followupSeconds: z.number().int().min(0).max(20).default(12),
  spokenReply: z.boolean().default(true),
  speechSpeed: z.number().min(0.9).max(1.3).default(1),
  expressionStyle: z.enum(['varied', 'calm']).default('varied'),
  interaction: z.enum(['expressions', 'natural']).default('expressions'),
  motionAmplitude: z.enum(['gentle','normal','wide']).default('normal'),
  waitingSpeech: z.boolean().default(true),
  // Compatibility field; the experimental full-duplex path has been retired.
  automaticInterruption: z.literal(false).default(false),
}).strict();
export const voiceSettingsSchema = voiceSettingsInput.omit({ expectedVersion: true }).extend({ version: z.number().int().nonnegative() });
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;
export const voiceStartInput = z.object({ deviceSessionId: z.string().min(1).max(96), clientId: z.string().uuid(), consent: z.literal(true) }).strict();
export const voiceControlInput = z.object({ sessionId: z.string().regex(/^voice_[a-zA-Z0-9_-]{1,80}$/), clientId: z.string().uuid() }).strict();
export const voicePhaseSchema = z.enum(['off','starting','armed','listening','transcribing','thinking','synthesizing','speaking','followup','awaiting_confirmation','stopping','error']);
export const voiceReadinessSchema = z.object({ ready: z.boolean(), message: z.string().max(300) }).strict();
export const voiceDiagnosticsSchema = z.object({ items: z.array(z.object({
  id: z.string().max(96), occurredAt: z.string().datetime(), phase: voicePhaseSchema,
  message: z.string().min(1).max(300), automaticInterruption: z.boolean(),
  transport: z.enum(['http','gateway']), timings: z.record(z.number().finite().nonnegative()),
}).strict()).max(10) }).strict();
export const voiceResourceSchema = z.enum(['idle', 'owned', 'uncertain']);
const identity = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/);
const generation = z.number().int().positive();
const reportFields = {
  generation, phase: voicePhaseSchema, microphoneOpen: z.boolean(),
  resourceState: voiceResourceSchema, wakeSequence: z.number().int().nonnegative(), error: z.string().max(300).nullable(),
};
export const voiceReportSchema = z.object({ ...reportFields, workerGeneration: identity, connectionEpoch: identity }).strict();
export const voiceWorkerControlSchema = z.object({
  sessionId: identity, generation, workerGeneration: identity, connectionEpoch: identity,
  leaseUntil: z.string().datetime(), expiresAt: z.string().datetime(), settings: voiceSettingsSchema, enabled: z.boolean(),
  resumeListening: z.boolean().default(false),
}).strict();
export const voiceWorkerExchangeSchema = z.object({
  ...reportFields, generation: z.number().int().nonnegative(), sessionId: identity.nullable(),
  workerGeneration: identity, readiness: voiceReadinessSchema,
  duplexReadiness: voiceReadinessSchema,
}).strict();
export const voiceOutputSchema = z.object({ utteranceId: identity, generation, assetId: identity.nullable(),
  sequence: z.number().int().nonnegative().optional(), done: z.boolean().optional(),
  assets: z.array(z.object({sequence:z.number().int().nonnegative(),assetId:identity}).strict()).max(16).optional() }).strict();
export const voicePrepareInput = z.object({expectedVersion:z.number().int().nonnegative(),consent:z.literal(true)}).strict();
export const voiceWaitingFeedbackSchema = z.object({state:z.enum(['disabled','preparing','ready','unavailable']),readyClips:z.number().int().nonnegative(),message:z.string().max(300)}).strict();
export const voiceStreamStartSchema = z.object({ generation, wakeSequence: z.number().int().nonnegative().max(999999) }).strict();
export const voiceStreamEndSchema = z.object({ generation, chunks: z.number().int().positive().max(2000),
  silenceMs: z.number().int().min(450).max(2000), heardSpeech: z.literal(true) }).strict();
export const voicePlaybackSchema = z.object({ generation, sequence: z.number().int().nonnegative().max(64),
  assetId: identity, state: z.enum(['started','finished','interrupted','failed']) }).strict();
export const voiceFeedbackInput = z.object({generation, utteranceId:identity,
  phase:z.enum(['transcribing','thinking','synthesizing'])}).strict();
export const voiceFeedbackSchema = z.object({generation,utteranceId:identity,
  assetId:identity.nullable(),text:z.string().max(80).nullable()}).strict();
export const voiceReplySchema = z.union([
  z.object({ stopped: z.literal(true) }).strict(),
  z.object({ generation, phase: voicePhaseSchema, output: voiceOutputSchema.nullable(), error: z.string().max(300).nullable(), awaitingConfirmation: z.boolean() }).strict(),
]);
export const voiceExchangeResultSchema = z.object({ control: voiceWorkerControlSchema.nullable(), reply: voiceReplySchema.nullable() }).strict();
export const voiceBridgeStatusSchema = z.object({
  sessionId: identity.nullable(), generation: z.number().int().nonnegative(), reportedGeneration: z.number().int().nonnegative(),
  workerGeneration: identity.nullable(), connectionEpoch: identity.nullable(),
  phase: voicePhaseSchema, microphoneOpen: z.boolean(), resourceState: voiceResourceSchema,
  wakeSequence: z.number().int().nonnegative(), error: z.string().max(300).nullable(), stateFresh: z.boolean(), readiness: voiceReadinessSchema,
  duplexReadiness: voiceReadinessSchema,
}).strict();
export const voiceSessionSchema = z.object({
  id: identity, generation, phase: voicePhaseSchema, expiresAt: z.string().datetime(), leaseUntil: z.string().datetime(),
  conversationId: identity, turnId: identity.nullable(), transcript: z.string().max(1000), answer: z.string(),
  wakeSequence: z.number().int().nonnegative(), microphoneOpen: z.boolean(),
  stateFresh: z.boolean(), cleanupConfirmed: z.boolean(), awaitingConfirmation: z.boolean(), error: z.string().max(300).nullable(),
  timings: z.record(z.number().nonnegative()), ownedByClient: z.string().uuid(),
  activity: z.string().max(160).default(''),
  waitingFeedback: voiceWaitingFeedbackSchema.optional(),
  phaseStartedAt: z.string().datetime().optional(), roundStartedAt: z.string().datetime().optional(),
}).strict();
export const voiceStatusSchema = z.object({
  settings: voiceSettingsSchema, session: voiceSessionSchema.nullable(),
  waitingFeedback: voiceWaitingFeedbackSchema.optional(),
  readiness: z.object({ device: voiceReadinessSchema, wake: voiceReadinessSchema, asr: voiceReadinessSchema, agent: voiceReadinessSchema, tts: voiceReadinessSchema }).strict(),
  halfDuplex: z.boolean(),
  bargeIn: voiceReadinessSchema.default({ready:false,message:'当前为半双工：回答时暂停收音，回答后继续倾听；可手动打断'}),
}).strict();
export type VoicePhase = z.infer<typeof voicePhaseSchema>;
export type VoiceReadiness = z.infer<typeof voiceReadinessSchema>;
export type VoiceSessionView = z.infer<typeof voiceSessionSchema>;
export type VoiceStatus = z.infer<typeof voiceStatusSchema>;

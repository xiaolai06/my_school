import { z } from 'zod';
import { faceTrackingInput } from './campus.js';

// P1 implementation subset of contracts/api/v1/openapi.json. Strict writes;
// cross-language contract tests validate real responses against the canonical DTOs.
export const robotId = z.string().min(1).max(96).regex(/^[A-Za-z0-9._:-]+$/);
const stamp = z.string().datetime().nullable();
const observation = { observedAt: stamp, stale: z.boolean() };
export const robotExpressionScenes = [
  { id:'standby', label:'自然待机', hint:'轻轻眨眼，陪你待着', preset:'standby', parameters:{} },
  { id:'thinking', label:'认真思考', hint:'思考标记与专注眼神', preset:'thinking', parameters:{style:'watcher_focus',tag:'thinking'} },
  { id:'speaking', label:'正在说话', hint:'柔和的说话节奏', preset:'speaking', parameters:{style:'watcher_pulse'} },
  { id:'happy_eyes', label:'开心眯眼', hint:'弯弯眼睛，暖色回应', preset:'standby', parameters:{openness:0.35,roundness:1,color:'#FFBD69'} },
  { id:'love', label:'爱心陪伴', hint:'爱心标记，温柔看着你', preset:'standby', parameters:{tag:'love',color:'#FF8FB5',openness:0.8} },
  { id:'curious', label:'好奇一下', hint:'睁大眼睛，带着问号', preset:'standby', parameters:{style:'watcher_open',tag:'question',openness:1.1} },
  { id:'wink', label:'俏皮眨眼', hint:'一只眼睛悄悄眯起来', preset:'standby', parameters:{left_openness:0.15,right_openness:1.0,color:'#83C7FF'} },
  { id:'sleepy', label:'困困的', hint:'半睁眼睛，慢慢眨眼', preset:'standby', parameters:{openness:0.3,blink_interval_ms:5000,color:'#B9ACFF'} },
  { id:'focused', label:'陪你专注', hint:'收拢眼神，安静陪伴', preset:'standby', parameters:{style:'watcher_focus',openness:0.65,color:'#8FCBB8'} },
  { id:'surprised', label:'小小惊喜', hint:'圆圆的大眼睛', preset:'standby', parameters:{style:'watcher_open',roundness:1,openness:1.2,color:'#FFC978'} },
  { id:'angel', label:'暖心守护', hint:'小光环与爱心标记', preset:'standby', parameters:{accessory:'halo',tag:'love',color:'#FFD88A'} },
  { id:'hero', label:'给你打气', hint:'英雄眼罩，准备出发', preset:'standby', parameters:{accessory:'hero_mask',style:'watcher_focus',color:'#7EC8FF'} },
  { id:'gentle_listening', label:'温柔倾听', hint:'柔和眼神，认真听你说', preset:'standby', parameters:{style:'watcher_open',openness:0.95,color:'#73DBCC',gaze_y:0.08} },
  { id:'thoughtful_glance', label:'想一想', hint:'略微侧看的思考眼神', preset:'thinking', parameters:{style:'watcher_focus',gaze_x:0.22,color:'#B9ACFF'} },
  { id:'bright_reply', label:'灵动回应', hint:'明亮眼睛，轻快地回应', preset:'speaking', parameters:{style:'watcher_pulse',openness:1.05,color:'#83C7FF'} },
  { id:'soft_smile', label:'温柔笑意', hint:'轻轻眯眼，暖色陪伴', preset:'standby', parameters:{openness:0.6,roundness:0.95,color:'#FFD88A'} },
  { id:'off', label:'恢复默认屏幕', hint:'结束自定义表情显示', preset:'off', parameters:{} },
] as const;
export const robotExpressionPresetSchema = z.enum(['standby','thinking','speaking','happy_eyes','love','curious','wink','sleepy','focused','surprised','angel','hero','gentle_listening','thoughtful_glance','bright_reply','soft_smile','off']);
export const robotTelemetrySchema = z.object({
  model:z.string().max(100).nullable(), firmware:z.string().max(100).nullable(),
  battery:z.object({percent:z.number().min(0).max(100).nullable(),charging:z.boolean().nullable(),voltageMv:z.number().int().min(0).max(20000).nullable(),supported:z.boolean(),...observation}).strict(),
}).strict();
export const motionConfigurationSchema = z.object({
  supported:z.boolean().nullable(), configured:z.boolean(), version:z.number().int().nonnegative(),
  panCenter:z.number().int().min(15).max(165).nullable(),tiltCenter:z.number().int().min(15).max(165).nullable(),
  source:z.enum(['environment','saved','missing','simulated']),...observation,
}).strict();
export const motionSettingsInput = z.object({
  deviceSessionId:robotId,expectedVersion:z.number().int().nonnegative(),panCenter:z.number().int().min(15).max(165),
  tiltCenter:z.number().int().min(15).max(165),confirmed:z.literal(true),
}).strict();
export const capabilitySchema = z.object({ name: z.string().max(128), state: z.enum(['unknown', 'advertised', 'verified', 'unsupported']), verifiedAt: stamp }).strict();
export const physicalStatusSchema = z.object({
  connectorId: robotId, deviceSessionId: robotId.nullable(), identityScope: z.enum(['local_session', 'hardware']), hardwareDeviceId: z.string().nullable(),
  connector: z.object({ state: z.enum(['ready', 'unavailable', 'unknown']), generation: robotId.nullable(), ...observation }).strict(),
  runtime: z.object({ state: z.enum(['ready', 'unavailable', 'incompatible', 'draining', 'unknown']), sdkVersion: z.string().nullable(), buildId: robotId.nullable(), launchId: robotId.nullable(), ...observation }).strict(),
  application: z.object({ state: z.enum(['not_running', 'starting', 'ready', 'draining', 'failed', 'unknown']), workerGeneration: robotId.nullable(), sdkVersion: z.string().nullable(), ...observation }).strict(),
  robot: z.object({ state: z.enum(['idle', 'discovering', 'connecting', 'connected', 'reconnecting', 'disconnected', 'unknown']), connectionEpoch: robotId.nullable(), ...observation }).strict(),
  capabilities: z.array(capabilitySchema).max(200), observedAt: stamp, stale: z.boolean(), lastError: z.object({ code: z.string(), message: z.string() }).nullable(),
  mode: z.enum(['real', 'simulated']),
  telemetry:robotTelemetrySchema.optional(),motion:motionConfigurationSchema.optional(),
}).strict();
export type PhysicalStatus = z.infer<typeof physicalStatusSchema>;
export const deviceScopes = ['device.status', 'device.pair', 'device.application.manage', 'robot.behavior', 'robot.camera', 'robot.microphone', 'robot.audio', 'robot.inputs', 'robot.presentation'] as const;
export const commandInputSchema = z.discriminatedUnion('type', [
  z.object({ deviceSessionId: robotId, type: z.literal('behavior.play'), payload: z.object({ preset: z.literal('happy'), repeat: z.literal(1) }).strict() }).strict(),
  z.object({ deviceSessionId: robotId, type: z.literal('motion.play'), payload: z.object({ preset: z.enum(['look_left', 'look_right', 'look_up', 'look_down', 'center', 'sway', 'nod']), repeat: z.literal(1),amplitude:z.enum(['gentle','normal','wide']).default('normal') }).strict() }).strict(),
  z.object({ deviceSessionId: robotId, type: z.literal('expression.set'), payload: z.object({ preset: robotExpressionPresetSchema }).strict() }).strict(),
  z.object({ deviceSessionId: robotId, type: z.literal('camera.capture'), payload: z.object({}).strict() }).strict(),
  z.object({deviceSessionId:robotId,type:z.literal('camera.run'),payload:z.object({durationSeconds:z.number().int().min(10).max(300).default(60),fps:z.number().int().min(1).max(24).default(10),record:z.boolean().default(false)}).strict()}).strict(),
  z.object({ deviceSessionId: robotId, type: z.literal('microphone.record'), payload: z.object({ durationSeconds: z.number().int().min(1).max(10) }).strict() }).strict(),
  z.object({ deviceSessionId: robotId, type: z.literal('audio.play'), payload: z.object({ mediaId: robotId }).strict() }).strict(),
  z.object({ deviceSessionId: robotId, type: z.literal('face_tracking.run'), payload: faceTrackingInput }).strict(),
]);
export type RobotCommandInput = z.infer<typeof commandInputSchema>;
export const presentationInputSchema = z.object({ deviceSessionId: robotId, text: z.string().trim().min(1).max(500), preset: z.enum(['idle', 'focusing', 'listening', 'thinking', 'speaking', 'completed', 'error']).default('idle') }).strict();
export const grantCreateSchema = z.object({ deviceSessionId: robotId, recipientUserId: robotId, role: z.enum(['owner', 'controller', 'viewer']), scopes: z.array(z.enum(deviceScopes)).min(1).max(20) }).strict();
export const versionInputSchema = z.object({ expectedVersion: z.number().int().positive() }).strict();
export interface DeviceGrant { id: string; version: number; createdAt: string; updatedAt: string; deviceSessionId: string; userId: string; role: 'owner' | 'controller' | 'viewer'; scopes: string[]; state: 'active' | 'revoked'; revokedAt: string | null }
export type DeviceStatus = PhysicalStatus & {
  grant: { state: 'authorized' | 'not_authorized' | 'revoked'; grantId: string | null; grantRevision: number | null; scopes: string[] };
  management?: { canPair: boolean; canManageApplication: boolean; canGrant: boolean };
};
export const pairingInputSchema = z.object({ pairingCode: z.string().regex(/^\d{6}$/) }).strict();
export const deviceOperationSchema = z.object({
  id: robotId, version: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  kind: z.enum(['pair', 'application_start', 'application_stop', 'disconnect', 'cleanup']),
  state: z.enum(['queued', 'accepted', 'running', 'succeeded', 'failed', 'cancel_requested', 'cancelled', 'expired', 'unknown']),
  deviceSessionId: robotId.nullable(), expiresAt: z.string().datetime(), error: z.object({ code: z.string(), message: z.string() }).nullable(),
}).strict();
export type DeviceOperation = z.infer<typeof deviceOperationSchema>;
export interface ExecutionEvidence { state: 'not_started' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'; sdkJobId: number | null; sdkState: string | null; completedAt: string | null }
export const commandResourceReleaseSchema = z.object({
  commandId:robotId, connectionEpoch:robotId, previousWorkerGeneration:robotId, workerGeneration:robotId,
  state:z.literal('released'), source:z.enum(['confirmed_sdk_stop','confirmed_worker_terminal','simulated_reset']), observedAt:z.string().datetime(),
}).strict();
export type CommandResourceRelease = z.infer<typeof commandResourceReleaseSchema>;
export interface DeviceCommand {
  id: string; version: number; createdAt: string; updatedAt: string; deviceSessionId: string; type: string; state: string;
  actionLabel?: string;
  connectionEpoch: string; grantId: string; grantRevision: number; expiresAt: string; execution: ExecutionEvidence;
  delivery: { state: 'not_applicable' | 'pending' | 'ready' | 'failed'; mediaIds: string[] }; error: { code: string; message: string } | null;
  resourceRelease?: CommandResourceRelease;
}
export const commandResourcesReleased = (command:DeviceCommand) => command.resourceRelease?.state === 'released'
  && command.resourceRelease.commandId === command.id && command.resourceRelease.connectionEpoch === command.connectionEpoch;
export interface Artifact { artifactId: string; commandId: string; mimeType: 'image/jpeg' | 'audio/wav'|'video/mp4'; sizeBytes: number; sha256: string; expiresAt: string }
export interface CommandResult { commandId: string; execution: ExecutionEvidence; artifact: Artifact | null; error: { code: string; message: string } | null }
export interface CommandDispatch {
  commandId: string; deviceSessionId: string; workerGeneration: string; connectionEpoch: string; grantId: string; grantRevision: number;
  authority: { kind: 'interactive'; id: string; version: number; expiresAt: string }; expiresAt: string; type: string; payload: Record<string, unknown>;
}

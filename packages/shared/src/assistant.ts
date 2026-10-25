import { z } from './zod.js';

export const ASSISTANT_MODULES = ['summary','courses','projects','tasks','calendar','organizations','resources','journal','ledger','devices','campus','focus','reminders'] as const;
export type AssistantModule = (typeof ASSISTANT_MODULES)[number];
export const assistantModule = z.enum(ASSISTANT_MODULES);
export const assistantSettingsInput = z.object({
  expectedVersion: z.number().int().nonnegative(),
  apiBaseUrl: z.string().trim().url().max(500),
  model: z.string().trim().min(1).max(160),
  protocol: z.enum(['responses','chat_completions']),
  strictTools:z.boolean().default(false),
  streaming:z.boolean().default(true),
  modelIds:z.array(z.string().trim().min(1).max(160)).max(100).default([]),
  modelNames:z.record(z.string().trim().min(1).max(160),z.string().trim().min(1).max(80)).refine(value=>Object.keys(value).length<=100,'最多保存 100 个模型显示名称').default({}),
  reasoningEffort:z.enum(['auto','none','minimal','low','medium','high']).default('auto'),
  apiKey: z.string().trim().max(4096).optional(),
  clearApiKey: z.boolean().default(false),
  enabledModules: z.array(assistantModule).min(1).max(13),
  processingConsent: z.boolean(),
}).strict();
export interface AssistantSettings {
  version: number; apiBaseUrl: string; model: string; protocol: 'responses' | 'chat_completions'; strictTools:boolean; streaming:boolean;
  hasApiKey: boolean; enabledModules: AssistantModule[]; processingConsent: boolean; configured: boolean;
  modelIds?:string[]; modelNames?:Record<string,string>; reasoningEffort?:'auto'|'none'|'minimal'|'low'|'medium'|'high';
}
export const assistantProfileInput = assistantSettingsInput.extend({
  name: z.string().trim().min(1).max(60),
  agentName: z.string().trim().min(1).max(60).default('拾光助手'),
  instructions: z.string().trim().max(2000).default(''),
});
export interface AssistantProfile extends AssistantSettings {
  id: string; name: string; agentName: string; instructions: string;
}
export function assistantModelIdentity(profileId:string,model:string){return JSON.stringify([profileId,model]);}
export function assistantModelDirectory(profiles:AssistantProfile[]){
 return profiles.flatMap(profile=>[...new Set([profile.model,...(profile.modelIds??[])].filter(Boolean))].map(model=>({
  value:assistantModelIdentity(profile.id,model),profileId:profile.id,model,profileName:profile.name,
  label:profile.modelNames?.[model]||model,group:profile.name,groupId:profile.id,searchText:`${model} ${profile.name}`,configured:profile.configured,
 })));
}
export function assistantProfileStatus(profile:AssistantSettings):string {
  if(!profile.model||!profile.hasApiKey)return profile.version>0?'待补充密钥或模型':'待配置';
  return profile.processingConsent?'可使用':'待授权';
}
export function normalizeAssistantBaseUrl(raw:string):string {
  try{const url=new URL(raw.trim());url.pathname=url.pathname.replace(/\/(chat\/completions|responses|models)\/?$/,'').replace(/\/$/,'')||'/';return url.toString().replace(/\/$/,'');}catch{return raw.trim();}
}
export function deepSeekCompatibility(base:string):boolean {try{const url=new URL(base);return url.hostname==='api.deepseek.com'&&!url.pathname.startsWith('/beta');}catch{return false;}}
export const assistantModelDiscoveryInput = z.object({
  apiBaseUrl: z.string().trim().url().max(500),
  profileId: z.string().min(1).max(100).optional(),
  apiKey: z.string().trim().min(1).max(4096).optional(),
}).strict();
export interface AssistantModelCatalog {
  items: { id: string; owner: string | null }[];
  source: 'provider'; fetchedAt: string; truncated: boolean;
}
export const assistantConnectionInput=assistantModelDiscoveryInput.extend({
  model:z.string().trim().min(1).max(160),protocol:z.enum(['chat_completions','responses']),strictTools:z.boolean().default(false),
  reasoningEffort:assistantSettingsInput.shape.reasoningEffort,
}).strict();
export interface AssistantConnectionReport {
  connected:boolean;model:string;protocol:'chat_completions'|'responses';checkedAt:string;durationMs:number;
  toolsVerified:boolean;message:string;
}
export const assistantConversationCreate = z.object({ title: z.string().trim().min(1).max(100).default('新的对话') }).strict();
export const assistantMessageCreate = z.object({ text: z.string().trim().min(1).max(12000), profileId:z.string().max(100).default('default'), model:z.string().trim().min(1).max(160).optional(), routingMode:z.enum(['auto','manual']).optional(), modules:z.array(assistantModule).max(13).nullable().default(null), sensitiveModules:z.array(z.enum(['ledger','journal','devices'])).max(3).default([]) }).strict();
export const assistantConfirmation = z.object({ expectedVersion:z.number().int().positive(), contentHash:z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export interface AssistantSourceRef { module: string; resourceId: string; version: number | null; title: string; url: string; readTool?:string; parentId?:string; }
export interface AssistantToolResult {
  status: 'ok'|'empty'|'partial'|'unavailable'|'forbidden'|'validation_failed'; data: unknown;
  coverage: { complete: boolean; truncated: boolean; reason: string | null };
  sourceRefs: AssistantSourceRef[]; observedAt: string;
}
export interface AssistantToolInfo {
  name:string; functionName:string; module:AssistantModule; mode:'read'|'draft'|'plan'|'action';
  description:string; parameters:Record<string,unknown>; registered:boolean; available:boolean; unavailableReason:string|null;
}
export interface AssistantConversation { id:string; title:string; version:number; settingsVersion:number; createdAt:string; updatedAt:string; archived:boolean; deletedAt?:string|null; source?:'robot_voice'|'record_management'; voiceSessionId?:string; }
export const PERSONAL_RECORD_KINDS=['task','project','calendar','journal','transaction','budget','shop'] as const;
export type PersonalRecordKind=(typeof PERSONAL_RECORD_KINDS)[number];
export interface AssistantPersonalRecord {kind:PersonalRecordKind;id:string;version:number;title:string;summary:string;url:string;}
export interface AssistantMessage { id:string; conversationId:string; turnId:string|null; role:'user'|'assistant'|'system'; text:string; sourceRefs:AssistantSourceRef[]; createdAt:string; }
export type AssistantTurnState = 'queued'|'planning'|'awaiting_confirmation'|'complete'|'failed'|'cancelled';
export interface AssistantPlanStep {
  id:string;title:string;module:AssistantModule;action:'read'|'create'|'update'|'delete'|'plan';dependsOn:string[];
  state:'pending'|'running'|'complete'|'awaiting_confirmation'|'failed'|'cancelled';
  toolName?:string;draftIds?:string[];error?:string|null;
}
export interface AssistantOperationFeedback {label:string;detail:string;url:string;observedAt:string;}
export interface AssistantTurn {
  interactionMode?: 'web'|'robot_voice';
  id:string; conversationId:string; state:AssistantTurnState; error:string|null; createdAt:string; updatedAt:string; lastSeq:number;
  requestedSensitiveModules:('ledger'|'journal'|'devices')[];
  profileId?:string; profileName?:string; agentName?:string; model?:string; selectedModules?:AssistantModule[]|null; routingMode?:'auto'|'manual'; usedModules?:AssistantModule[];
  activeModules?:AssistantModule[]; loadedToolCount?:number; historyCharacters?:number;
  durationMs?:number; firstTokenMs?:number|null;
  usage?:{inputTokens:number;outputTokens:number;totalTokens:number;requests:number}|null;
  toolActivity?:{name:string;status:string;durationMs?:number;feedback?:AssistantOperationFeedback}[];
  plan?:AssistantPlanStep[];
}
export interface AssistantDraft {
  id:string; conversationId:string; turnId:string|null; toolName:string; title:string; version:number; contentHash:string;
  state:'pending'|'executing'|'succeeded'|'failed'|'rejected'|'expired'|'unknown'|'undone';
  before:unknown; proposed:unknown; dependencies:string[]; result:unknown; error:string|null;
  createdAt:string; committedAt?:string; expiresAt:string; effects:'database'|'device';
  profileId?:string;
  executionMode?:'automatic'|'confirmed';
  undo?:{available:boolean;reason:string|null;undoneAt?:string;result?:unknown};
  target?:AssistantSourceRef|null;
  receipt?:{status:'saved'|'deleted'|'submitted';verification:'read_back'|'service_result';observedAt:string;message:string;sourceRefs:AssistantSourceRef[]};
}
export interface AssistantEvent { seq:number; type:string; data:Record<string,unknown>; createdAt:string; }
export interface AssistantConversationDetail { conversation:AssistantConversation; messages:AssistantMessage[]; turns:AssistantTurn[]; drafts:AssistantDraft[]; }

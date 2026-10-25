import { randomUUID } from 'node:crypto';
import * as s from '@orulink/shared';
import type { DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { encryptKey, decryptKey, validateEndpoint, providerModel, providerModels, providerConnection } from './provider.js';

const defaultModules:s.AssistantModule[]=['summary','courses','projects','tasks','calendar','resources'];
/** All model credentials and provider selection stay behind this account scoped gateway. */
export class AssistantGateway {
 private discovering=new Map<string,AbortController>();
 constructor(private db:DatabaseAccess){}
 profile(owner:string,id='default'):s.AssistantProfile {
  const row=id==='default'
   ?this.db.queryOne<{dto:string;encrypted_key:string|null}>('SELECT dto,encrypted_key FROM assistant_settings WHERE owner_id=?',owner)
   :this.db.queryOne<{dto:string;encrypted_key:string|null}>('SELECT dto,encrypted_key FROM assistant_profiles WHERE id=? AND owner_id=?',id,owner);
  if(!row&&id!=='default')throw new ApiError('NOT_FOUND',{message:'模型配置不存在'});
  const value=row?JSON.parse(row.dto):{version:0,apiBaseUrl:'https://api.openai.com/v1',model:'',protocol:'chat_completions',strictTools:false,streaming:true,enabledModules:defaultModules,processingConsent:false};
  return {...value,modelIds:[...new Set<string>([value.model,...(value.modelIds??[])].filter(Boolean))],modelNames:value.modelNames??{},reasoningEffort:value.reasoningEffort??'auto',id,name:value.name??'默认模型',agentName:value.agentName??'拾光助手',instructions:value.instructions??'',hasApiKey:!!row?.encrypted_key,configured:!!row?.encrypted_key&&!!value.model&&value.processingConsent};
 }
 list(owner:string){return {items:[this.profile(owner),...(this.db.getDb().prepare('SELECT id FROM assistant_profiles WHERE owner_id=? ORDER BY rowid').all(owner) as {id:string}[]).map(row=>this.profile(owner,row.id))]};}
 private credential(owner:string,base:string,body:{profileId?:string;apiKey?:string}):string {
  const profile=body.profileId?this.profile(owner,body.profileId):null;
  if(body.apiKey)return body.apiKey;
  if(profile){
   if(new URL(base).origin!==new URL(profile.apiBaseUrl).origin)throw new ApiError('VALIDATION_FAILED',{message:'服务地址已切换，请填写新服务的密钥。',fields:{apiKey:'切换服务后不能复用原密钥。'}});
   const row=profile.id==='default'?this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_settings WHERE owner_id=?',owner):this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_profiles WHERE id=? AND owner_id=?',profile.id,owner);
   if(row?.encrypted_key)return decryptKey(profile.id==='default'?owner:`${owner}:${profile.id}`,row.encrypted_key);
  }
  throw new ApiError('VALIDATION_FAILED',{message:'请先填写 API 密钥。',fields:{apiKey:'连接模型服务需要密钥。'}});
 }
 async testConnection(owner:string,raw:unknown,assertAuthorized:()=>void,signal?:AbortSignal){
  const body=s.assistantConnectionInput.parse(raw);assertAuthorized();
  this.discovering.get(owner)?.abort();const controller=new AbortController();this.discovering.set(owner,controller);
  const requestSignal=AbortSignal.any([controller.signal,...(signal?[signal]:[])]);
  try{const base=await validateEndpoint(body.apiBaseUrl);assertAuthorized();requestSignal.throwIfAborted();const key=this.credential(owner,base,body);const result=await providerConnection({...body,apiBaseUrl:base},key,requestSignal);assertAuthorized();return result;}finally{if(this.discovering.get(owner)===controller)this.discovering.delete(owner);}
 }
 async discoverModels(owner:string,raw:unknown,assertAuthorized:()=>void,signal?:AbortSignal){
  const body=s.assistantModelDiscoveryInput.parse(raw);assertAuthorized();
  this.discovering.get(owner)?.abort();const controller=new AbortController();this.discovering.set(owner,controller);
  const requestSignal=AbortSignal.any([controller.signal,...(signal?[signal]:[])]);
  try{
   const base=await validateEndpoint(body.apiBaseUrl);assertAuthorized();
   if(requestSignal.aborted)throw new ApiError('INTERNAL_ERROR',{status:499,message:'模型列表请求已取消。'});
   // An existing credential is reusable only by its owner and on the saved origin.
   const key=this.credential(owner,base,body);
   assertAuthorized();const value=await providerModels(base,key,requestSignal);assertAuthorized();return value;
  }finally{if(this.discovering.get(owner)===controller)this.discovering.delete(owner);}
 }
 async save(owner:string,id:string|null,raw:unknown,assertAuthorized:()=>void){
  const body=s.assistantProfileInput.parse(raw),base=await validateEndpoint(body.apiBaseUrl);assertAuthorized();
  if(new Set([body.model,...body.modelIds]).size>100)throw new ApiError('VALIDATION_FAILED',{message:'每套配置最多保存 100 个可选模型',fields:{modelIds:'默认模型与可选模型合计最多 100 个。'}});
  return this.db.withTransaction(()=>{
   if(!id&&(this.db.queryOne<{total:number}>('SELECT COUNT(*) total FROM assistant_profiles WHERE owner_id=?',owner)?.total??0)>=50)throw new ApiError('VALIDATION_FAILED',{message:'最多保存 50 套额外模型配置，请编辑已有配置'});
   const current=id?this.profile(owner,id):null;
   if((current?.version??0)!==body.expectedVersion)throw new ApiError('VERSION_CONFLICT');
   const profileId=id??`profile_${randomUUID()}`;
   const row=id==='default'?this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_settings WHERE owner_id=?',owner):id?this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_profiles WHERE id=? AND owner_id=?',id,owner):null;
   const aad=profileId==='default'?owner:`${owner}:${profileId}`;
   const changed=current&&new URL(current.apiBaseUrl).origin!==new URL(base).origin;
   const key=body.clearApiKey?null:body.apiKey?encryptKey(aad,body.apiKey):changed?null:row?.encrypted_key??null;
   const {apiKey,clearApiKey,expectedVersion,...safe}=body;
   const modelIds=[...new Set([body.model,...body.modelIds])];
   const suppliedNames=raw&&typeof raw==='object'&&'modelNames' in raw?body.modelNames:current?.modelNames??{};
   const modelNames=Object.fromEntries(Object.entries(suppliedNames).filter(([model])=>modelIds.includes(model)));
   const value={...safe,modelIds,modelNames,strictTools:s.deepSeekCompatibility(base)?false:safe.strictTools,apiBaseUrl:base,enabledModules:[...new Set<s.AssistantModule>(['summary',...body.enabledModules])],version:(current?.version??0)+1};
   if(profileId==='default')this.db.execute('INSERT INTO assistant_settings VALUES (?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,dto=excluded.dto,encrypted_key=excluded.encrypted_key',owner,value.version,JSON.stringify(value),key);
   else this.db.execute('INSERT INTO assistant_profiles VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,dto=excluded.dto,encrypted_key=excluded.encrypted_key',profileId,owner,value.version,JSON.stringify(value),key);
   return this.profile(owner,profileId);
  });
 }
 model(owner:string,profile:s.AssistantProfile){
  const row=profile.id==='default'?this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_settings WHERE owner_id=?',owner):this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_profiles WHERE id=? AND owner_id=?',profile.id,owner);
  if(!profile.configured||!row?.encrypted_key)throw new ApiError('VALIDATION_FAILED',{message:'请先完成模型配置和数据处理授权'});
  return providerModel(profile,decryptKey(profile.id==='default'?owner:`${owner}:${profile.id}`,row.encrypted_key));
 }
 async duplicate(owner:string,id:string,assertAuthorized:()=>void){
  assertAuthorized();const profile=this.profile(owner,id),row=id==='default'?this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_settings WHERE owner_id=?',owner):this.db.queryOne<{encrypted_key:string|null}>('SELECT encrypted_key FROM assistant_profiles WHERE id=? AND owner_id=?',id,owner);
  return this.save(owner,null,{...s.assistantProfileInput.parse({expectedVersion:0,name:(profile.name+' · 副本').slice(0,60),agentName:profile.agentName,instructions:profile.instructions,apiBaseUrl:profile.apiBaseUrl,model:profile.model,modelIds:profile.modelIds,modelNames:profile.modelNames,protocol:profile.protocol,strictTools:profile.strictTools,streaming:profile.streaming,reasoningEffort:profile.reasoningEffort,enabledModules:profile.enabledModules,processingConsent:profile.processingConsent}),...(row?.encrypted_key?{apiKey:decryptKey(id==='default'?owner:`${owner}:${id}`,row.encrypted_key)}:{})},assertAuthorized);
 }
}

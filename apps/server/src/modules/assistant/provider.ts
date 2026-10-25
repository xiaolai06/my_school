import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import OpenAI from 'openai';
import { OpenAIChatCompletionsModel, OpenAIResponsesModel } from '@openai/agents';
import { config } from '../../env.js';
import { ApiError } from '../../lib/http.js';
import { deepSeekCompatibility, type AssistantSettings, type AssistantModelCatalog, type AssistantConnectionReport } from '@orulink/shared';
import { endpointUrl, validateEndpoint, providerFetch, connectionError } from './transport.js';
import { reasoningReplay } from './reasoning.js';
export { endpointUrl, validateEndpoint } from './transport.js';

function masterKey(create=true):Buffer {
  const file=process.env.ASSISTANT_KEY_FILE??join(config.databaseFile===':memory:'?'var/assistant':dirname(config.databaseFile),'assistant.key');
  mkdirSync(dirname(file),{recursive:true});
  if(!existsSync(file)&&!create)throw new Error('助手加密文件不存在');
  if(!existsSync(file))try{writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});}catch(error){if(!existsSync(file))throw error;}
  const key=readFileSync(file);if(key.length!==32)throw new Error('助手密钥加密文件无效');return key;
}
export function encryptKey(owner:string,key:string):string {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',masterKey(),iv);cipher.setAAD(Buffer.from(owner));
  const content=Buffer.concat([cipher.update(key,'utf8'),cipher.final()]);return [iv,cipher.getAuthTag(),content].map(b=>b.toString('base64')).join('.');
}
export function decryptKey(owner:string,value:string):string {
  try{const [iv,tag,content]=value.split('.').map(v=>Buffer.from(v,'base64'));if(!iv||!tag||!content)throw Error();const decipher=createDecipheriv('aes-256-gcm',masterKey(false),iv);decipher.setAAD(Buffer.from(owner));decipher.setAuthTag(tag);return Buffer.concat([decipher.update(content),decipher.final()]).toString('utf8');}
  catch{throw new ApiError('VALIDATION_FAILED',{message:'无法读取模型密钥，请重新填写；迁移时需一起保留 assistant.key'});}
}
/** Discover metadata using the same origin checks and pinned DNS as inference. */
export async function providerModels(apiBaseUrl:string,key:string,signal?:AbortSignal):Promise<AssistantModelCatalog> {
  const base=endpointUrl(apiBaseUrl),deadline=AbortSignal.timeout(10000);
  const requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
  try {
    const response=await providerFetch(base)(base.toString().replace(/\/$/,'')+'/models',{
      method:'GET',headers:{Authorization:`Bearer ${key}`,Accept:'application/json'},signal:requestSignal,
    });
    if(!response.ok){
      await response.body?.cancel();
      if(response.status===401||response.status===403)throw new ApiError('VALIDATION_FAILED',{message:'模型服务拒绝访问，请检查密钥和模型列表权限',fields:{apiKey:'密钥无效，或没有读取模型列表的权限。'}});
      if(response.status===404||response.status===405)throw new ApiError('VALIDATION_FAILED',{message:'这套服务未提供模型列表接口，请手动填写模型 ID。'});
      if(response.status===429)throw new ApiError('RATE_LIMITED',{message:'模型服务请求过于频繁，请稍后重新获取。'});
      throw new ApiError('INTERNAL_ERROR',{status:502,message:'模型服务暂时无法提供列表，请稍后重试或手动填写模型 ID。'});
    }
    let payload:unknown;
    try{payload=await response.json();}catch{requestSignal.throwIfAborted();throw new ApiError('VALIDATION_FAILED',{message:'服务返回的模型列表格式无法识别，请手动填写模型 ID。'});}
    const raw=Array.isArray(payload)?payload:payload&&typeof payload==='object'&&'data' in payload?(payload as {data:unknown}).data:payload&&typeof payload==='object'&&'models' in payload?(payload as {models:unknown}).models:null;
    if(!Array.isArray(raw))throw new ApiError('VALIDATION_FAILED',{message:'服务返回的模型列表格式无法识别，请手动填写模型 ID。'});
    const items:AssistantModelCatalog['items']=[],ids=new Set<string>();
    for(const value of raw){
      const id=typeof value==='string'?value:value&&typeof value==='object'?value.id:undefined;
      if(typeof id!=='string'||!id.trim()||id.length>160||/[\x00-\x1f\x7f]/.test(id)||ids.has(id))continue;
      ids.add(id);const owner=value&&typeof value==='object'&&typeof value.owned_by==='string'?value.owned_by.slice(0,160):null;
      if(items.length<1000)items.push({id,owner});
    }
    return {items:items.sort((a,b)=>a.id.localeCompare(b.id)),source:'provider',fetchedAt:new Date().toISOString(),truncated:ids.size>1000};
  }catch(error){
    if(error instanceof ApiError)throw error;
    if(signal?.aborted)throw new ApiError('INTERNAL_ERROR',{status:499,message:'模型列表请求已取消。'});
    throw new ApiError('INTERNAL_ERROR',{status:deadline.aborted?504:502,message:deadline.aborted?'获取模型列表超时，请重试或手动填写模型 ID。':connectionError(error)});
  }
}
export function providerModel(settings:AssistantSettings,key:string) {
  const base=endpointUrl(settings.apiBaseUrl),client=new OpenAI({apiKey:key,baseURL:base.toString().replace(/\/$/,''),fetch:compatibleFetch(base,providerFetch(base),settings),maxRetries:0,timeout:180000});
  return settings.protocol==='responses'?new OpenAIResponsesModel(client,settings.model):new OpenAIChatCompletionsModel(client,settings.model);
}
/** Apply explicit compatibility options and replay Chat tool reasoning within one run. */
export function compatibleFetch(base:URL,fetcher:typeof fetch=providerFetch(base),settings?:Pick<AssistantSettings,'reasoningEffort'>):typeof fetch {
  const replay=reasoningReplay();
  return (input,init)=>{
    const url=String(input instanceof Request?input.url:input);
    if(typeof init?.body==='string'&&(url.endsWith('/chat/completions')||url.endsWith('/responses'))){
      const body=JSON.parse(init.body);
      // Optional provider features are sent only when explicitly selected.
      if(body.parallel_tool_calls===false)delete body.parallel_tool_calls;
      if(settings?.reasoningEffort&&settings.reasoningEffort!=='auto'){
        if(url.endsWith('/responses'))body.reasoning={...body.reasoning,effort:settings.reasoningEffort};else body.reasoning_effort=settings.reasoningEffort;
      }
      if(deepSeekCompatibility(base.toString())&&url.endsWith('/chat/completions')){
        body.thinking={type:'disabled'};for(const item of body.tools??[])if(item.function)item.function.strict=false;
      }
      if(url.endsWith('/chat/completions')){replay.restore(body);return fetcher(input,{...init,body:JSON.stringify(body)}).then(response=>replay.observe(response));}
      return fetcher(input,{...init,body:JSON.stringify(body)});
    }
    return fetcher(input,init);
  };
}
export async function providerConnection(input:{apiBaseUrl:string;model:string;protocol:'responses'|'chat_completions';strictTools:boolean;reasoningEffort?:AssistantSettings['reasoningEffort']},key:string,signal?:AbortSignal):Promise<AssistantConnectionReport>{
  const started=Date.now(),base=endpointUrl(input.apiBaseUrl),deadline=AbortSignal.timeout(25000),requestSignal=AbortSignal.any([deadline,...(signal?[signal]:[])]),fetcher=compatibleFetch(base,providerFetch(base),input);
  const responses=input.protocol==='responses',url=base.toString().replace(/\/$/,'')+(responses?'/responses':'/chat/completions');
  const prompt='调用 connection_ping 工具检查连接，然后用一句话回答连接正常。';
  const strict=deepSeekCompatibility(base.toString())?false:input.strictTools;
  const definition={name:'connection_ping',description:'连接检查工具，不读取业务数据，不修改任何记录。',parameters:{type:'object',properties:{},required:[],additionalProperties:false},strict};
  const post=async(body:unknown)=>{
    const response=await fetcher(url,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body),signal:requestSignal});
    if(!response.ok){await response.body?.cancel();if([401,403].includes(response.status))throw new ApiError('VALIDATION_FAILED',{message:'密钥或模型访问权限被拒绝，请检查密钥是否属于当前服务。',fields:{apiKey:'密钥无效或没有使用此模型的权限。'}});if(response.status===402)throw new ApiError('VALIDATION_FAILED',{message:'模型账号余额不足，请到服务商控制台检查余额。'});if(response.status===404)throw new ApiError('VALIDATION_FAILED',{message:'模型 ID 或调用协议路径不存在，请获取模型列表并检查协议。',fields:{model:'请使用服务返回的模型 ID。'}});if(response.status===400||response.status===422)throw new ApiError('VALIDATION_FAILED',{message:'服务拒绝了模型或工具调用参数，请检查模型 ID、调用协议与严格工具选项。'});if(response.status===429)throw new ApiError('RATE_LIMITED',{message:'模型服务额度或频率受限，请稍后测试。'});throw new ApiError('INTERNAL_ERROR',{status:502,message:`模型服务返回 ${response.status}，请稍后重试。`});}
    try{return await response.json() as Record<string,any>;}catch{requestSignal.throwIfAborted();throw new ApiError('VALIDATION_FAILED',{message:'模型服务返回的内容不是有效协议响应，请检查 API 基础地址。'});}
  };
  try{
    const inputMessage=responses?[{role:'user',content:prompt}]:[{role:'user',content:prompt}];
    const body=responses?{model:input.model,input:inputMessage,tools:[{type:'function',...definition}],tool_choice:{type:'function',name:'connection_ping'},max_output_tokens:128,store:false}:{model:input.model,messages:inputMessage,tools:[{type:'function',function:definition}],tool_choice:{type:'function',function:{name:'connection_ping'}},max_tokens:128,stream:false};
    const first=await post(body),message=first.choices?.[0]?.message;
    const call=responses?first.output?.find((item:any)=>item.type==='function_call'):message?.tool_calls?.[0];
    const name=responses?call?.name:call?.function?.name,args=responses?call?.arguments:call?.function?.arguments;
    let toolsVerified=false;
    if(name==='connection_ping'&&typeof args==='string'&&typeof (responses?call.call_id:call.id)==='string'){
      let parsed;try{parsed=JSON.parse(args);}catch{throw new ApiError('VALIDATION_FAILED',{message:'模型返回了无效的工具参数；这套模型暂时无法可靠调用工具。'});}
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||Object.keys(parsed).length)throw new ApiError('VALIDATION_FAILED',{message:'模型未按工具约定返回连接检查参数。'});
      const secondBody=responses?{model:input.model,input:[...inputMessage,...first.output,{type:'function_call_output',call_id:call.call_id,output:'{"ok":true}'}],max_output_tokens:128,store:false}:{model:input.model,messages:[...inputMessage,{role:'assistant',content:message.content??null,tool_calls:message.tool_calls},{role:'tool',tool_call_id:call.id,content:'{"ok":true}'}],max_tokens:128,stream:false};
      const second=await post(secondBody);
      const text=responses?second.output?.filter((v:any)=>v.type==='message').flatMap((v:any)=>v.content??[]).filter((v:any)=>v.type==='output_text').map((v:any)=>v.text).join(''):second.choices?.[0]?.message?.content;
      if(typeof text!=='string'||!text.trim())throw new ApiError('VALIDATION_FAILED',{message:'工具调用完成后没有收到模型回答，请检查模型协议兼容性。'});
      toolsVerified=true;
    }else{
      const text=responses?first.output?.some((v:any)=>v.type==='message'&&v.content?.some((c:any)=>c.type==='output_text'&&c.text?.trim())):typeof message?.content==='string'&&!!message.content.trim();
      if(!text)throw new ApiError('VALIDATION_FAILED',{message:'服务未返回回答或有效工具调用，请检查模型 ID 与协议。'});
    }
    return {connected:true,toolsVerified,model:input.model,protocol:input.protocol,checkedAt:new Date().toISOString(),durationMs:Date.now()-started,message:toolsVerified?'连接成功，模型回答与工具调用均已验证。':'模型可以回答，但未按要求调用工具；业务助手能力尚未验证。'};
  }catch(error){if(error instanceof ApiError)throw error;if(signal?.aborted)throw new ApiError('INTERNAL_ERROR',{status:499,message:'连接测试已取消。'});throw new ApiError('INTERNAL_ERROR',{status:deadline.aborted?504:502,message:deadline.aborted?'连接测试超时，可以取消并继续编辑配置。':connectionError(error)});}
}
export function providerError(error:unknown):string {
  if(error instanceof OpenAI.APIConnectionError)return error.cause instanceof ApiError?error.cause.message:connectionError(error.cause);
  if(error instanceof OpenAI.APIError){if(error.status===401||error.status===403)return '模型服务拒绝访问，请检查密钥、模型权限和 API 地址';if(error.status===429)return '模型服务额度或调用频率受限，请稍后重试';if(error.status===404)return '模型或协议路径不存在，请检查模型名称，并尝试切换协议';return `模型服务请求失败${error.status?`（${error.status}）`:''}，请检查兼容协议与服务状态`;}
  if(error instanceof ApiError)return error.message;
  const diagnostic=providerDiagnostic(error);
  if(diagnostic.exception==='ModelBehaviorError')return '模型返回的工具调用或响应格式不完整（ModelBehaviorError），本轮已停止；请检查模型协议兼容性';
  if(diagnostic.exception==='MaxTurnsExceededError')return '助手已达到本轮推理次数上限，请缩小问题范围后重新发起';
  if(diagnostic.exception==='UserError')return '助手工具或模型配置不符合运行要求（UserError），请查看本轮故障记录';
  if(error instanceof Error&&error.message==='Empty model output')return '模型结束本轮但没有返回回答文字，请检查模型与调用协议';
  return '助手运行未完成（'+diagnostic.exception+'），请查看本轮故障记录；正式保存结果以操作回执为准';
}

/** Persist diagnostic types/codes only; raw exceptions may contain user input or keys. */
export function providerDiagnostic(error:unknown) {
  const identify=(value:unknown)=>{
    const item:{constructor?:{name?:string};code?:unknown;status?:unknown}=value&&typeof value==='object'?value:{};
    const name=item.constructor?.name??'UnknownError';
    return {exception:/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(name)?name:'UnknownError',
      code:typeof item.code==='string'&&/^[A-Za-z0-9_]{1,64}$/.test(item.code)?item.code:null,
      httpStatus:typeof item.status==='number'&&Number.isInteger(item.status)&&item.status>=100&&item.status<=599?item.status:null};
  };
  const causes:ReturnType<typeof identify>[]=[];
  let next=error&&typeof error==='object'?(error as {cause?:unknown}).cause:undefined;
  for(let count=0;next&&count<3;count++){
    causes.push(identify(next));next=typeof next==='object'?(next as {cause?:unknown}).cause:undefined;
  }
  return {...identify(error),causes};
}

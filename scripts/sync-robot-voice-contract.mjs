// Add only the voice extension; command WS and unrelated OpenAPI paths are preserved.
import { readFileSync, writeFileSync } from 'node:fs';
import * as shared from '../packages/shared/dist/index.js';
const ref=name=>({$ref:`#/components/schemas/${name}`});
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const ident={type:'string',pattern:'^[A-Za-z0-9_-]{1,96}$'},integer={type:'integer',minimum:1},bool={type:'boolean'};
function convert(schema){
 const d=schema._def;
 if(d.typeName==='ZodDefault')return {...convert(d.innerType),default:d.defaultValue()};
 if(d.typeName==='ZodOptional')return convert(d.innerType);
 if(d.typeName==='ZodArray')return {type:'array',items:convert(d.type),...(d.minLength?{minItems:d.minLength.value}:{}),...(d.maxLength?{maxItems:d.maxLength.value}:{})};
 if(d.typeName==='ZodObject'){const shape=d.shape();return object(Object.fromEntries(Object.entries(shape).map(([k,v])=>[k,convert(v)])),Object.entries(shape).filter(([,v])=>!v.isOptional()).map(([k])=>k));}
 if(d.typeName==='ZodBoolean')return bool;
 if(d.typeName==='ZodEnum')return {type:'string',enum:d.values};
 if(d.typeName==='ZodNullable')return {anyOf:[convert(d.innerType),{type:'null'}]};
 if(d.typeName==='ZodUnion')return {anyOf:d.options.map(convert)};
 if(d.typeName==='ZodRecord')return {type:'object',additionalProperties:convert(d.valueType)};
 if(d.typeName==='ZodLiteral')return {const:d.value,type:typeof d.value};
 if(d.typeName==='ZodString'){const result={type:'string'};for(const c of d.checks){if(c.kind==='min')result.minLength=c.value;if(c.kind==='max')result.maxLength=c.value;if(c.kind==='regex')result.pattern=c.regex.source;if(c.kind==='uuid')result.format='uuid';if(c.kind==='datetime')result.format='date-time';}return result;}
 if(d.typeName==='ZodNumber'){const result={type:d.checks.some(c=>c.kind==='int')?'integer':'number'};for(const c of d.checks){if(c.kind==='min')result[c.inclusive?'minimum':'exclusiveMinimum']=c.value;if(c.kind==='max')result[c.inclusive?'maximum':'exclusiveMaximum']=c.value;}return result;}
 throw new Error(`Unsupported voice input type: ${d.typeName}`);
}
// All Python and HTTP DTOs come from the same schemas used at runtime in TS.
const schemas=Object.fromEntries(Object.entries({
 RobotVoicePrepareInput:shared.voicePrepareInput,RobotVoiceWaitingFeedback:shared.voiceWaitingFeedbackSchema,
 RobotVoiceSettingsInput:shared.voiceSettingsInput,RobotVoiceStartInput:shared.voiceStartInput,RobotVoiceControlInput:shared.voiceControlInput,
 RobotVoiceSettings:shared.voiceSettingsSchema,RobotVoicePhase:shared.voicePhaseSchema,RobotVoiceReadiness:shared.voiceReadinessSchema,
 RobotVoiceSession:shared.voiceSessionSchema,RobotVoiceStatus:shared.voiceStatusSchema,RobotVoiceWorkerControl:shared.voiceWorkerControlSchema,
 RobotVoiceWorkerExchange:shared.voiceWorkerExchangeSchema,RobotVoiceReport:shared.voiceReportSchema,RobotVoiceOutput:shared.voiceOutputSchema,
 RobotVoiceReply:shared.voiceReplySchema,RobotVoiceExchangeResult:shared.voiceExchangeResultSchema,RobotVoiceBridgeStatus:shared.voiceBridgeStatusSchema,
 RobotVoiceStreamStart:shared.voiceStreamStartSchema,RobotVoiceStreamEnd:shared.voiceStreamEndSchema,RobotVoicePlayback:shared.voicePlaybackSchema,
 RobotVoiceDiagnostics:shared.voiceDiagnosticsSchema,
 RobotVoiceFeedbackInput:shared.voiceFeedbackInput,RobotVoiceFeedback:shared.voiceFeedbackSchema,
 RobotVoiceGatewaySettingsInput:shared.voiceGatewaySettingsInput,RobotVoiceGatewaySettings:shared.voiceGatewaySettingsSchema,
 RobotVoiceGatewayCheckInput:shared.voiceGatewayCheckInput,RobotVoiceGatewayCheck:shared.voiceGatewayCheckSchema,
 RobotSpeechSettingsInput:shared.speechSettingsInput,RobotSpeechSettings:shared.speechSettingsSchema,
 RobotSpeechCheckInput:shared.speechCheckInput,RobotSpeechCheck:shared.speechCheckSchema,RobotSpeechPreviewInput:shared.speechPreviewInput,RobotSystemVoices:shared.systemVoicesSchema,
}).map(([name,schema])=>[name,convert(schema)]));
for(const name of ['RobotVoiceSettingsInput','RobotVoiceSettings']){
 schemas[name].properties.idleToWakeSeconds.description='null keeps listening between replies; 0 requires wake after each reply; positive seconds count only while the microphone is ready and no speech has begun. Explicit idleToWakeSeconds takes precedence over legacy followupSeconds.';
 schemas[name].properties.silenceMs.description='Continuous PCM silence required to finish an utterance; renewed speech resets this timer. Does not include ASR, Agent or TTS latency.';
 schemas[name].properties.followupSeconds.deprecated=true;
 schemas[name].properties.followupSeconds.description='Legacy timeout for clients that omit idleToWakeSeconds. Existing saved values including 0 retain their meaning.';
}
schemas.RobotVoiceWorkerControl.properties.expiresAt.description='Bounded authority window renewed by the owning visible page after authorization. Never extends beyond the active account session; renewal cannot revive an expired listener.';
const voice={contractVersion:1,description:'Continuous turn-based managed voice with optional idle-to-wake timeout, streaming ASR and complete-answer playback; bounded renewable authority, independent of command WS.',components:{schemas}};
writeFileSync('contracts/robot/v1/voice.schema.json',JSON.stringify(voice,null,2)+'\n');
const apiPath='contracts/api/v1/openapi.json',api=JSON.parse(readFileSync(apiPath,'utf8'));
delete api.components.schemas.RobotVoiceBargeInput;
Object.assign(api.components.schemas,schemas);
const envelope=(name,data)=>{api.components.schemas[name]=object({ok:{const:true},data:ref(data),meta:ref('ResponseMeta')});return ref(name);};
for(const [method,suffix,input,output,status] of [['get','',null,'RobotVoiceStatus','200'],['get','/diagnostics',null,'RobotVoiceDiagnostics','200'],['put','/settings','RobotVoiceSettingsInput','RobotVoiceSettings','200'],['post','/start','RobotVoiceStartInput','RobotVoiceSession','202'],...['heartbeat','interrupt','stop'].map(v=>['post','/'+v,'RobotVoiceControlInput','RobotVoiceSession',v==='heartbeat'?'200':'202'])]){
 const path='/api/v1/robot/voice'+suffix,name='robotVoice'+(suffix.slice(1)||'Status');
 api.paths[path]??={};api.paths[path][method]={operationId:name,tags:['RobotVoice'],security:[{BearerAuth:[]}],parameters:method==='get'?[]:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{16,128}$'}}],...(input?{requestBody:{required:true,content:{'application/json':{schema:ref(input)}}}}:{}),responses:{[status]:{description:'Authenticated voice result',content:{'application/json':{schema:envelope(name+'Response',output)}}}},'x-authorization':'Active account session, explicit consent, mic/audio/presentation grants; single volatile voice owner. No automatic write confirmation.'};
}
api.paths['/api/v1/robot/voice/prepare']={post:{operationId:'robotVoicePrepare',tags:['RobotVoice'],security:[{BearerAuth:[]}],parameters:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{16,128}$'}}],requestBody:{required:true,content:{'application/json':{schema:ref('RobotVoicePrepareInput')}}},responses:{'202':{description:'Optional background TTS cue preparation accepted. No microphone or playback started.',content:{'application/json':{schema:envelope('RobotVoicePrepareResponse','RobotVoiceWaitingFeedback')}}}},'x-authorization':'Account-owned saved TTS and processing consent. Background lease 45s, renewed by visible page; foreground speech cancels warming. Cache is isolated by account/provider version/speed.'}};
for(const [method,suffix,input,output] of [['get','/services',null,'RobotSpeechSettings'],['put','/services','RobotSpeechSettingsInput','RobotSpeechSettings'],['get','/services/system-voices',null,'RobotSystemVoices'],['post','/services/check','RobotSpeechCheckInput','RobotSpeechCheck'],['post','/services/preview','RobotSpeechPreviewInput',null]]){
 const path='/api/v1/robot/voice'+suffix,name='robotSpeech'+suffix.replaceAll('/','_')+'_'+method;
 api.paths[path]??={};api.paths[path][method]={operationId:name,tags:['RobotVoice'],security:[{BearerAuth:[]}],parameters:method==='get'?[]:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{16,128}$'}}],...(input?{requestBody:{required:true,content:{'application/json':{schema:ref(input)}}}}:{}),responses:{'200':{description:output?'Account-scoped speech configuration or service check; Bailian ASR check submits one second of generated silence and can incur charges, other checks inspect metadata':'Private normalized PCM WAV preview; identical idempotency key replays the same synthesis',content:output?{'application/json':{schema:envelope(name+'Response',output)}}:{'audio/wav':{schema:{type:'string',format:'binary',maxLength:4194304}}}}},'x-authorization':'Active account session; encrypted keys never appear in read DTOs. Cloud ASR/TTS consent and paid TTS acknowledgement required before inference. Configuration writes require listener cleanup.'};
}
for(const [method,suffix,input,output] of [['get','/gateway',null,'RobotVoiceGatewaySettings'],['put','/gateway','RobotVoiceGatewaySettingsInput','RobotVoiceGatewaySettings'],['post','/gateway/check','RobotVoiceGatewayCheckInput','RobotVoiceGatewayCheck']]){
 const name='robotVoiceGateway_'+method+suffix.replaceAll('/','_');api.paths['/api/v1/robot/voice'+suffix]??={};
 api.paths['/api/v1/robot/voice'+suffix][method]={operationId:name,tags:['RobotVoice'],security:[{BearerAuth:[]}],parameters:method==='get'?[]:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{16,128}$'}}],
 ...(input?{requestBody:{required:true,content:{'application/json':{schema:ref(input)}}}}:{}),responses:{'200':{description:'Account-owned gateway configuration or metadata-only connection check; no inference/playback verification',content:{'application/json':{schema:envelope(name+'Response',output)}}}},
 'x-authorization':'Active account. Keys encrypted and write-only. Loopback IPv4 SSH tunnel. Settings immutable during a voice run. Selecting transport=gateway and explicit start required before streaming audio.'};
}
for(const [suffix,input,output] of [['report','RobotVoiceReport','RobotVoiceReply'],['feedback','RobotVoiceFeedbackInput','RobotVoiceFeedback'],['utterances/{utteranceId}',null,null]]){
 const path='/internal/v1/robot/voice/{id}/'+suffix;api.paths[path]??={};api.paths[path].post={operationId:'robotVoiceInternal'+(suffix==='feedback'?'Feedback':input?'Report':'Utterance'),tags:['RobotVoice'],security:[{ServiceBearerAuth:[]}],parameters:[{name:'id',in:'path',required:true,schema:ident},...(input?[]:[{name:'utteranceId',in:'path',required:true,schema:ident},{name:'X-Voice-Generation',in:'header',required:true,schema:integer},{name:'X-Voice-Wake-Sequence',in:'header',required:true,schema:{type:'integer',minimum:0,maximum:999999}}])],requestBody:{required:true,content:input?{'application/json':{schema:ref(input)}}:{'audio/wav':{schema:{type:'string',format:'binary',maxLength:330000}}}},responses:{[input?'200':'202']:{description:suffix==='feedback'?'Optional cached waiting cue; null asset when unavailable or a real reply is ready':input?'Voice authority report and reply':'Utterance accepted; deduplicated by generation, utterance ID and content hash',...(output?{content:{'application/json':{schema:envelope(suffix==='feedback'?'RobotVoiceFeedbackResponse':'RobotVoiceReportResponse',output)}}}:{})}},'x-authorization':'Connector ingress secret plus live voice session and generation. No browser access.'};
}
api.components.securitySchemes??={};api.components.securitySchemes.BearerAuth??={type:'http',scheme:'bearer'};api.components.securitySchemes.ServiceBearerAuth??={type:'http',scheme:'bearer'};
for(const [action,input] of [['start','RobotVoiceStreamStart'],['end','RobotVoiceStreamEnd'],['playback','RobotVoicePlayback'],['cancel',null],['chunks',null]]){
 const parameters=[{name:'id',in:'path',required:true,schema:ident},{name:'utteranceId',in:'path',required:true,schema:ident}];
 if(action==='chunks')parameters.push({name:'X-Voice-Generation',in:'header',required:true,schema:integer},{name:'X-Voice-Sequence',in:'header',required:true,schema:{type:'integer',minimum:0,maximum:1999}});
 api.paths['/internal/v1/robot/voice/{id}/streams/{utteranceId}/'+action]={post:{operationId:'robotVoiceStream_'+action,tags:['RobotVoice'],security:[{ServiceBearerAuth:[]}],parameters,
 requestBody:{required:true,content:action==='chunks'?{'application/octet-stream':{schema:{type:'string',format:'binary',maxLength:1920}}}:{'application/json':{schema:input?ref(input):object({generation:integer})}}},
 responses:{[action==='start'||action==='end'?'202':'200']:{description:'Generation-scoped live voice operation accepted'}},
 'x-authorization':'Private connector bearer plus live voice/device/worker generation. PCM16 mono 16kHz, <=60ms per ordered frame, <=30s per turn. Only explicit continuous-silence confirmation ends ASR. Agent accepts turn_final only. Playback acknowledgements are bound to utterance, generation, sequence and asset.'}};
}
delete api.paths['/internal/v1/robot/voice/{id}/barge-in'];
writeFileSync(apiPath,JSON.stringify(api,null,2)+'\n');
console.log('Generated voice/speech schemas and synchronized voice and speech API operations.');

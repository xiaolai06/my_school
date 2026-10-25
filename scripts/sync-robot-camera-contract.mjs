import {readFileSync,writeFileSync} from 'node:fs';
const path='contracts/api/v1/openapi.json',api=JSON.parse(readFileSync(path,'utf8')),s=api.components.schemas;
const ref=name=>({$ref:'#/components/schemas/'+name}),object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
s.CameraPreview=object({commandId:{type:'string',maxLength:96},waiting:{type:'boolean'},observedAt:{type:'string',format:'date-time'},sequence:{type:'integer',minimum:0},width:{type:'integer',minimum:1,maximum:640},height:{type:'integer',minimum:1,maximum:640},recording:{type:'boolean'},targetFps:{type:'number',minimum:1,maximum:24},receivedFps:{type:'number',minimum:0,maximum:1000},jpeg:{type:'string',maxLength:55000,pattern:'^[A-Za-z0-9+/=]+$'}},['commandId']);
// All command unions, including expanded request schemas, share the SDK limit.
function syncFps(value){
  if(!value||typeof value!=='object')return;
  if(value.properties?.type?.const==='camera.run'&&value.properties.payload?.properties?.fps)value.properties.payload.properties.fps.maximum=24;
  for(const child of Object.values(value))syncFps(child);
}
syncFps(api);
s.CameraFinishInput=object({});s.CameraFinish=object({commandId:{type:'string',maxLength:96},finishing:{const:true}});
const catalogPath='contracts/api/v1/operation-catalog.json',catalog=JSON.parse(readFileSync(catalogPath,'utf8'));
for(const [method,path,operationId,dataSchema,internal,stream,requestSchema] of [
  ['GET','/api/v1/devices/camera/{id}/stream','deviceCameraStream','CameraPreview',false,true,null],
  ['GET','/api/v1/devices/face-tracking/{id}/stream','deviceFaceTrackingStream','FaceTrackingPreview',false,true,null],
  ['POST','/api/v1/devices/camera/{id}/finish','deviceCameraFinish','CameraFinish',false,false,'CameraFinishInput'],
  ['GET','/internal/camera/{id}','connectorCameraFrame','CameraPreview',true,false,null],
  ['POST','/internal/camera/{id}/finish','connectorCameraFinish','CameraFinish',true,false,'CameraFinishInput'],
  ['GET','/internal/face-tracking/{id}','connectorFaceTrackingFrame','FaceTrackingPreview',true,false,null],
]){
  const responseName=operationId+'Response';s[responseName]=object({ok:{const:true},data:ref(dataSchema),meta:ref('ResponseMeta')});
  const op={operationId,tags:[internal?'robot-transport':'Devices'],security:[{[internal?'BackendToConnector':'BearerAuth']:[]}],summary:stream?'Authenticated latest-frame SSE; maximum 5 frames/second; no event replay':'Read latest frame or request orderly stop of a currently owned capture',parameters:[{name:'id',in:'path',required:true,schema:{type:'string',maxLength:96}}],responses:{200:{description:stream?'SSE events: frame, waiting, error, ended. Frame payload matches the linked schema.':'Typed result',content:{[stream?'text/event-stream':'application/json']:{schema:stream?{type:'string'}:ref(responseName)}}}},'x-implementation':'implemented','x-stage':'P1','x-exposure':'none','x-idempotency':method==='GET'||internal?'none':'required','x-authorization':internal?'Backend service secret plus running command, current device epoch and worker generation.':'Current account-owned running command with matching login, device epoch, camera grant; tracking also requires motion grant.'};
  if(stream)op['x-event-data-schema']=ref(dataSchema);
  if(requestSchema)op.requestBody={required:true,content:{'application/json':{schema:ref(requestSchema)}}};
  if(op['x-idempotency']==='required')op.parameters.push({name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',minLength:16,maxLength:128}});
  for(const status of [401,403,404,409,422,429,500,503])op.responses[status]={description:'Typed failure; uncertain capture results must be confirmed before starting another.',content:{'application/json':{schema:ref('Failure')}}};
  api.paths[path]??={};api.paths[path][method.toLowerCase()]=op;
  const row={operationId,method,path,module:internal?'Robot Transport':'Devices',requestSchema,dataSchema,status:200,stage:'P1',exposure:'none',implementation:'implemented',idempotency:op['x-idempotency'],authorization:op['x-authorization']};const index=catalog.findIndex(value=>value.operationId===operationId);if(index<0)catalog.push(row);else catalog[index]=row;
}
writeFileSync(path,JSON.stringify(api,null,2)+'\n');writeFileSync(catalogPath,JSON.stringify(catalog,null,2)+'\n');
console.log('Camera streaming, recording and preview contracts synchronized.');

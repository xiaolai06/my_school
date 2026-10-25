import {readFileSync,writeFileSync} from 'node:fs';
import * as shared from '../packages/shared/dist/index.js';

const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
function convert(schema){
  const d=schema._def;
  if(d.typeName==='ZodOptional'||d.typeName==='ZodDefault')return convert(d.innerType);
  if(d.typeName==='ZodObject'){const shape=d.shape();return object(Object.fromEntries(Object.entries(shape).map(([k,v])=>[k,convert(v)])),Object.entries(shape).filter(([,v])=>!v.isOptional()).map(([k])=>k));}
  if(d.typeName==='ZodBoolean')return {type:'boolean'};
  if(d.typeName==='ZodEnum')return {type:'string',enum:d.values};
  if(d.typeName==='ZodNullable')return {anyOf:[convert(d.innerType),{type:'null'}]};
  if(d.typeName==='ZodLiteral')return {const:d.value,type:typeof d.value};
  if(d.typeName==='ZodString'){const result={type:'string'};for(const c of d.checks){if(c.kind==='min')result.minLength=c.value;if(c.kind==='max')result.maxLength=c.value;if(c.kind==='regex')result.pattern=c.regex.source;if(c.kind==='datetime')result.format='date-time';}return result;}
  if(d.typeName==='ZodNumber'){const result={type:d.checks.some(c=>c.kind==='int')?'integer':'number'};for(const c of d.checks){if(c.kind==='min')result[c.inclusive?'minimum':'exclusiveMinimum']=c.value;if(c.kind==='max')result[c.inclusive?'maximum':'exclusiveMaximum']=c.value;}return result;}
  throw new Error('Unsupported controls schema: '+d.typeName);
}
const path='contracts/api/v1/openapi.json',api=JSON.parse(readFileSync(path,'utf8'));
const ref=name=>({$ref:'#/components/schemas/'+name});
api.components.schemas.RobotTelemetry=convert(shared.robotTelemetrySchema);
api.components.schemas.MotionConfiguration=convert(shared.motionConfigurationSchema);
api.components.schemas.MotionSettingsInput=convert(shared.motionSettingsInput);
api.components.schemas.MotionSettingsResult=object({version:{type:'integer',minimum:1},panCenter:{type:'integer',minimum:15,maximum:165},tiltCenter:{type:'integer',minimum:15,maximum:165}});
for(const name of ['CommandInput','CommandDispatch'])for(const type of ['motion.play','camera.run']){
  const choices=api.components.schemas[name].oneOf,input=shared.commandInputSchema.options.find(value=>value.shape.type.value===type);
  const branch=structuredClone(choices.find(value=>value.properties.type.const==='motion.play'));branch.properties.type={const:type};branch.properties.payload=convert(input.shape.payload);
  const index=choices.findIndex(value=>value.properties.type.const===type);if(index<0)choices.push(branch);else choices[index]=branch;
}
const types=api.components.schemas.DeviceCommand.properties.type.enum;if(!types.includes('camera.run'))types.push('camera.run');
const mediaKinds=api.components.schemas.DeviceMedia.properties.kind.enum;if(!mediaKinds.includes('mp4'))mediaKinds.push('mp4');
const mimes=api.components.schemas.Artifact.properties.mimeType.enum;if(!mimes.includes('video/mp4'))mimes.push('video/mp4');
for(const name of ['PhysicalStatus','DeviceStatus']){
  api.components.schemas[name].properties.telemetry=ref('RobotTelemetry');
  api.components.schemas[name].properties.motion=ref('MotionConfiguration');
}
api.components.schemas.WorkerSnapshot.properties.telemetry=ref('RobotTelemetry');
api.components.schemas.WorkerSnapshot.properties.motion=ref('MotionConfiguration');
api.components.schemas.MotionSettingsResponse=object({ok:{const:true},data:ref('MotionSettingsResult'),meta:ref('ResponseMeta')});
api.paths['/api/v1/devices/motion/settings']={put:{operationId:'deviceMotionSettings',tags:['Devices'],security:[{BearerAuth:[]}],summary:'Save confirmed centers for the current connected robot; does not move motors',parameters:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',minLength:16,maxLength:128}}],requestBody:{required:true,content:{'application/json':{schema:ref('MotionSettingsInput')}}},responses:{200:{description:'Confirmed settings saved; worker readiness follows its next observation',content:{'application/json':{schema:ref('MotionSettingsResponse')}}}},'x-implementation':'implemented','x-stage':'P1','x-exposure':'none','x-idempotency':'required','x-authorization':'Configured device administrator plus robot.behavior grant, matching device session, no active command or voice owner.'}};
writeFileSync(path,JSON.stringify(api,null,2)+'\n');
writeFileSync('contracts/robot/v1/expression-scenes.json',JSON.stringify(shared.robotExpressionScenes,null,2)+'\n');
const catalogPath='contracts/api/v1/operation-catalog.json',catalog=JSON.parse(readFileSync(catalogPath,'utf8'));
const row={operationId:'deviceMotionSettings',method:'PUT',path:'/api/v1/devices/motion/settings',module:'Devices',requestSchema:'MotionSettingsInput',dataSchema:'MotionSettingsResult',status:200,stage:'P1',exposure:'none',implementation:'implemented',idempotency:'required',authorization:api.paths['/api/v1/devices/motion/settings'].put['x-authorization']};
const index=catalog.findIndex(value=>value.operationId===row.operationId);if(index<0)catalog.push(row);else catalog[index]=row;
writeFileSync(catalogPath,JSON.stringify(catalog,null,2)+'\n');
console.log('Synchronized expression scenes, telemetry and confirmed motion configuration.');

import {readFileSync,writeFileSync} from 'node:fs';
import * as shared from '../packages/shared/dist/index.js';
const path='contracts/api/v1/openapi.json',api=JSON.parse(readFileSync(path,'utf8'));
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
function convert(schema){const d=schema._def;
  if(d.typeName==='ZodEffects')return convert(d.schema);
  if(['ZodOptional','ZodDefault'].includes(d.typeName))return convert(d.innerType);
  if(d.typeName==='ZodObject'){const shape=d.shape();return object(Object.fromEntries(Object.entries(shape).map(([k,v])=>[k,convert(v)])),Object.entries(shape).filter(([,v])=>!v.isOptional()).map(([k])=>k));}
  if(d.typeName==='ZodNullable')return {anyOf:[convert(d.innerType),{type:'null'}]};
  if(d.typeName==='ZodArray'){const value={type:'array',items:convert(d.type)};if(d.minLength)value.minItems=d.minLength.value;if(d.maxLength)value.maxItems=d.maxLength.value;return value;}
  if(d.typeName==='ZodBoolean')return {type:'boolean'};
  if(d.typeName==='ZodLiteral')return {const:d.value};
  if(d.typeName==='ZodEnum')return {type:'string',enum:d.values};
  if(d.typeName==='ZodString'){const value={type:'string'};for(const c of d.checks){if(c.kind==='min')value.minLength=c.value;if(c.kind==='max')value.maxLength=c.value;if(c.kind==='regex')value.pattern=c.regex.source;if(c.kind==='datetime')value.format='date-time';if(c.kind==='url')value.format='uri';}return value;}
  if(d.typeName==='ZodNumber'){const value={type:d.checks.some(c=>c.kind==='int')?'integer':'number'};for(const c of d.checks){if(c.kind==='min')value.minimum=c.value;if(c.kind==='max')value.maximum=c.value;}return value;}
  throw new Error('Unsupported schema '+d.typeName);
}
api.components.schemas.CampusReminderInput=convert(shared.reminderCreate);
api.components.schemas.CampusSubscriptionInput=convert(shared.subscriptionInput);
api.components.schemas.CampusQuizInput=convert(shared.quizCreate);
api.components.schemas.FaceTrackingInput=convert(shared.faceTrackingInput);
api.components.schemas.CampusAutomationInput=convert(shared.campusAutomationInput);
const ref=name=>({$ref:'#/components/schemas/'+name}),list=items=>({type:'array',items}),nullable=value=>({anyOf:[value,{type:'null'}]});
const string={type:'string'},time={type:'string',format:'date-time'},integer={type:'integer',minimum:1},boolean={type:'boolean'};
const schemas=api.components.schemas;
schemas.CampusReminder=object({...schemas.CampusReminderInput.properties,id:string,version:integer,state:{enum:['active','completed','cancelled']},createdAt:time,source:{enum:['manual','task','organization','assistant','focus','automation']},sourceId:nullable(string),webDeliveredAt:nullable(time),readAt:nullable(time),robotState:{enum:['disabled','pending','preparing','playing','delivered','failed','unknown','skipped']},robotMessage:string,robotDeliveredAt:nullable(time),commandId:nullable(string),occurrence:integer});
schemas.CampusReminder.required=schemas.CampusReminder.required.filter(key=>key!=='recurrence');
const {expectedVersion,...automationFields}=schemas.CampusAutomationInput.properties;
schemas.CampusAutomationSettings=object({...automationFields,version:{type:'integer',minimum:0}});
schemas.CampusReminderAction=object({expectedVersion:integer,action:{enum:['complete','cancel','snooze','read','retry']},minutes:{type:'integer',minimum:1,maximum:1440},deviceSessionId:{...string,maxLength:96}},['expectedVersion','action']);
schemas.CampusReminderList=object({items:list(ref('CampusReminder')),deliveries:list(ref('CampusReminder'))});
schemas.CampusSubscription=object({...schemas.CampusSubscriptionInput.properties,id:string,version:integer,lastCheckedAt:nullable(time),lastSuccessAt:nullable(time),error:nullable(string)});
schemas.CampusSubscriptionUpdate=object({...schemas.CampusSubscriptionInput.properties,expectedVersion:integer},[...schemas.CampusSubscriptionInput.required,'expectedVersion']);
schemas.CampusArticle=object({id:string,title:string,content:string,sourceUrl:string,sourceName:string,sourceId:nullable(string),publishedAt:nullable(time),updatedAt:time,readAt:nullable(time),sourceType:string});
schemas.CampusArticleRead=object({id:string,readAt:time});
schemas.CampusInformationInput=object({title:{...string,minLength:1,maxLength:200},content:{...string,minLength:1,maxLength:30000},sourceUrl:{...string,format:'uri',maxLength:2000},category:{...string,maxLength:50},date:{...string,pattern:'^\\d{4}-\\d{2}-\\d{2}$'},expiresAt:nullable(time)},['title','content','sourceUrl','category','date']);
schemas.CampusInformation=object({...schemas.CampusInformationInput.properties,id:string,version:integer,sourceType:{const:'user_registered'},createdAt:time});
schemas.CampusFocusInput=object({title:{...string,minLength:1,maxLength:100},durationMinutes:{type:'integer',minimum:1,maximum:240},taskId:nullable(string),remindBeforeMinutes:{type:'integer',minimum:0,maximum:239},robotCompanion:boolean,robotSpeech:boolean,withMotion:boolean,deviceSessionId:nullable(string)},['title','durationMinutes']);
schemas.CampusCompanion=nullable(object({enabled:boolean,robotSpeech:boolean,withMotion:boolean,state:string,message:string,commandId:nullable(string)}));
schemas.CampusFocusCompanionInput=object({robotCompanion:boolean,robotSpeech:boolean,withMotion:boolean,deviceSessionId:nullable(string),expectedVersion:integer},['expectedVersion']);
schemas.CampusFocusAction=object({expectedVersion:integer,action:{enum:['pause','resume','finish']}});
schemas.CampusFocusSession=object({...schemas.CampusFocusInput.properties,id:string,version:integer,state:{enum:['running','paused','finished']},startedAt:time,resumedAt:time,elapsedSeconds:{type:'integer',minimum:0},finishedAt:nullable(time),companion:ref('CampusCompanion')});
schemas.CampusFocusSession.required=schemas.CampusFocusSession.required.filter(key=>!['remindBeforeMinutes','robotCompanion','robotSpeech','withMotion','deviceSessionId','companion'].includes(key));
schemas.CampusResourceTextInput=object({expectedResourceVersion:integer,text:{...string,minLength:1,maxLength:48000}});
schemas.CampusResourceTextReceipt=object({resourceId:string,resourceVersion:integer,characters:{type:'integer',minimum:1}});
schemas.CampusStudyQuestion=object({id:string,resourceId:string,resourceVersion:integer,textVersion:integer,paragraph:integer,prompt:string});
schemas.CampusQuiz=object({id:string,version:integer,title:string,createdAt:time,nextReviewAt:time,completed:{type:'integer',minimum:0},questions:list(ref('CampusStudyQuestion'))});
schemas.CampusQuizAnswerInput=object({questionId:{...string,maxLength:96},answer:{...string,maxLength:1000},reveal:boolean},['questionId','answer']);
schemas.CampusQuizAnswer=object({correct:nullable(boolean),expected:string,excerpt:string,paragraph:integer,resourceId:string,resourceVersion:integer,textVersion:integer,nextReviewAt:time,judgement:string});
schemas.CampusOverview=object({date:string,generatedAt:time,timezone:{const:'Asia/Shanghai'},agenda:list(ref('CalendarOccurrence')),tasks:list(ref('Task')),studyTasks:list(ref('Task')),reminders:list(ref('CampusReminder')),deliveries:list(ref('CampusReminder')),articles:list(ref('CampusArticle')),subscriptions:list(ref('CampusSubscription')),focus:nullable(ref('CampusFocusSession')),resources:list(object({id:string,title:string,version:integer,updatedAt:time,textAvailable:boolean})),reviews:list(object({id:string,title:string,createdAt:time,nextReviewAt:time,questions:integer,completed:{type:'integer',minimum:0}}))});
schemas.FaceTrackingPreview=object({commandId:{...string,maxLength:96},waiting:boolean,observedAt:time,width:{type:'integer',minimum:1,maximum:640},height:{type:'integer',minimum:1,maximum:640},sequence:{type:'integer',minimum:0},targetVisible:boolean,panVelocity:{type:'number'},tiltVelocity:{type:'number'},searchPhase:{enum:['waiting','searching','following']},searchStep:{type:'integer',minimum:0,maximum:6},state:{type:'integer'},faces:list(object({x:{type:'number'},y:{type:'number'},width:{type:'integer'},height:{type:'integer'},score:{type:'integer'}})),jpeg:{...string,maxLength:45000,pattern:'^[A-Za-z0-9+/=]+$'}},['commandId']);
const payload=api.components.schemas.FaceTrackingInput;
for(const name of ['CommandInput','CommandDispatch']){const schema=api.components.schemas[name];schema.oneOf=schema.oneOf.filter(v=>v.properties.type.const!=='face_tracking.run');const sample=structuredClone(schema.oneOf.find(v=>v.properties.type.const==='motion.play'));sample.properties.type={const:'face_tracking.run'};sample.properties.payload=payload;schema.oneOf.push(sample);}
const commandEnum=api.components.schemas.DeviceCommand.properties.type.enum;if(!commandEnum.includes('face_tracking.run'))commandEnum.push('face_tracking.run');
const catalogPath='contracts/api/v1/operation-catalog.json',catalog=JSON.parse(readFileSync(catalogPath,'utf8'));
const operations=[
 ['GET','/api/v1/campus/overview','campusOverview',null,'CampusOverview'],['GET','/api/v1/campus/reminders','campusReminders',null,'CampusReminderList'],
 ['GET','/api/v1/campus/automation','campusAutomationSettings',null,'CampusAutomationSettings'],['PUT','/api/v1/campus/automation','campusAutomationSave','CampusAutomationInput','CampusAutomationSettings'],
 ['POST','/api/v1/campus/reminders','campusReminderCreate','CampusReminderInput','CampusReminder'],['POST','/api/v1/campus/reminders/{id}/actions','campusReminderAction','CampusReminderAction','CampusReminder'],
 ['POST','/api/v1/campus/subscriptions','campusSubscriptionCreate','CampusSubscriptionInput','CampusSubscription'],['PUT','/api/v1/campus/subscriptions/{id}','campusSubscriptionUpdate','CampusSubscriptionUpdate','CampusSubscription'],['POST','/api/v1/campus/subscriptions/{id}/refresh','campusSubscriptionRefresh',null,'CampusSubscription'],
 ['POST','/api/v1/campus/articles/{id}/read','campusArticleRead',null,'CampusArticleRead'],['POST','/api/v1/campus/information','campusInformationCreate','CampusInformationInput','CampusInformation'],
 ['POST','/api/v1/campus/focus/{id}/companion','campusFocusCompanion','CampusFocusCompanionInput','CampusCompanion'],
 ['POST','/api/v1/campus/focus','campusFocusStart','CampusFocusInput','CampusFocusSession'],['POST','/api/v1/campus/focus/{id}/actions','campusFocusAction','CampusFocusAction','CampusFocusSession'],
 ['PUT','/api/v1/campus/resources/{id}/text','campusResourceText','CampusResourceTextInput','CampusResourceTextReceipt'],
 ['POST','/api/v1/campus/quizzes','campusQuizCreate','CampusQuizInput','CampusQuiz'],['GET','/api/v1/campus/quizzes/{id}','campusQuizGet',null,'CampusQuiz'],['POST','/api/v1/campus/quizzes/{id}/answers','campusQuizAnswer','CampusQuizAnswerInput','CampusQuizAnswer'],
 ['GET','/api/v1/devices/face-tracking/{id}','deviceFaceTrackingPreview',null,'FaceTrackingPreview'],
];
for(const [method,path,operationId,requestSchema,dataSchema] of operations){const responseName=operationId+'Response';schemas[responseName]=object({ok:{const:true},data:ref(dataSchema),meta:ref('ResponseMeta')});const op={operationId,tags:[path.includes('/campus/')?'Campus':'Devices'],security:[{BearerAuth:[]}],summary:operationId,parameters:[],responses:{200:{description:'Account-owned result. Web delivery means durable inbox availability; robot delivery requires execution acknowledgement.',content:{'application/json':{schema:ref(responseName)}}}},'x-implementation':'implemented','x-stage':'P1','x-exposure':'none','x-idempotency':method==='GET'||operationId==='campusSubscriptionRefresh'?'none':'required','x-authorization':'Current account. Robot actions additionally require current device connection and capability grants.'};
 for(const status of [400,401,403,404,409,422,429,500,503])op.responses[status]={description:'Typed failure; inspect error code and retain uncertain hardware commands.',content:{'application/json':{schema:ref('Failure')}}};
 if(path.includes('{id}'))op.parameters.push({name:'id',in:'path',required:true,schema:{type:'string',maxLength:96}});
 if(op['x-idempotency']==='required')op.parameters.push({name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',minLength:16,maxLength:128}});
 if(requestSchema)op.requestBody={required:true,content:{'application/json':{schema:{$ref:'#/components/schemas/'+requestSchema}}}};
 api.paths[path]??={};api.paths[path][method.toLowerCase()]=op;
 const row={operationId,method,path,module:path.includes('/campus/')?'Campus':'Devices',requestSchema,dataSchema,status:200,stage:'P1',exposure:'none',implementation:'implemented',idempotency:op['x-idempotency'],authorization:op['x-authorization']};const index=catalog.findIndex(v=>v.operationId===operationId);if(index<0)catalog.push(row);else catalog[index]=row;
}
writeFileSync(path,JSON.stringify(api,null,2)+'\n');writeFileSync(catalogPath,JSON.stringify(catalog,null,2)+'\n');
console.log('Campus and standalone face tracking contracts synchronized.');

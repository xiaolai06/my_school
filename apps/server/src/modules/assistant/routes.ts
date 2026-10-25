import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from '@orulink/shared';
import { AssistantService } from './service.js';
import { entityId } from './schema.js';
import type { AcademicActor } from '../academics/service.js';
import { informationInput } from './extensions.js';

export function createAssistantRouter(service=new AssistantService()):Router {
 const root=Router(),router=Router(),actor=(res:Response)=>res.locals.assistantActor as AcademicActor;
 const param=(req:Request,key='id')=>entityId.parse(req.params[key]);
 const handle=(action:(req:Request,actor:AcademicActor)=>unknown|Promise<unknown>,status=200)=>async(req:Request,res:Response)=>{
  try{const data=await action(req,actor(res));if(!res.destroyed)res.status(status).json({ok:true,data,meta:{contractVersion:1,requestId:`req_${randomUUID()}`,serverTime:new Date().toISOString(),eventCursor:null}});}
  catch(error){sendError(res,error);}
 };
 router.use((req,res,next)=>{try{res.set({'Cache-Control':'private, no-store','Pragma':'no-cache'});res.vary('Authorization');res.locals.assistantActor=service.actor(req.headers.authorization);next();}catch(error){sendError(res,error);}});
 router.get('/assistant/settings',handle((_req,a)=>service.settings(a.userId)));
 router.put('/assistant/settings',handle((req,a)=>service.saveSettings(a,req.body)));
 router.get('/assistant/profiles',handle((_req,a)=>service.profiles(a)));
 router.post('/assistant/profiles',handle((req,a)=>service.saveProfile(a,null,req.body),201));
 router.put('/assistant/profiles/:id',handle((req,a)=>service.saveProfile(a,String(req.params.id),req.body)));
 router.post('/assistant/profiles/:id/duplicate',handle((req,a)=>service.duplicateProfile(a,String(req.params.id)),201));
 router.post('/assistant/models/discover',async(req,res)=>{
  const abort=new AbortController(),closed=()=>{if(!res.writableEnded)abort.abort();};res.on('close',closed);
  try{await handle((request,a)=>service.discoverModels(a,request.body,abort.signal))(req,res);}finally{res.off('close',closed);}
 });
 router.post('/assistant/models/test',async(req,res)=>{
  const abort=new AbortController(),closed=()=>{if(!res.writableEnded)abort.abort();};res.on('close',closed);
  try{await handle((request,a)=>service.testConnection(a,request.body,abort.signal))(req,res);}finally{res.off('close',closed);}
 });
 router.get('/assistant/capabilities',handle((_req,a)=>({settings:service.settings(a.userId),tools:service.tools(a),runtime:'openai_agents_sdk',maxActiveBusinessModules:2,maxTurnSeconds:180,maxModelIterations:24,maxToolCalls:60,personalWrites:'direct_with_undo',reminderChannels:['web_inbox','authorized_robot_audio'],fullTextSource:'user_provided_text',campusSources:['registered_information','visible_organization_announcements']})));
 router.get('/assistant/tools',handle((req,a)=>({items:service.tools(a,z.string().max(100).default('default').parse(req.query.profileId))})));
 router.post('/assistant/tools/:name/invoke',handle((req,a)=>{const body=z.object({conversationId:entityId,turnId:entityId.nullable().default(null),profileId:z.string().max(100).default('default'),arguments:z.unknown()}).strict().parse(req.body);const ctx=service.context(a,body.conversationId,body.turnId,body.profileId);ctx.executionKey=req.header('Idempotency-Key');return service.invoke(ctx,String(req.params.name),body.arguments);}));
 router.get('/assistant/records',handle((req,a)=>service.personalRecords(a,req.query)));
 router.get('/assistant/records/executions',handle((_req,a)=>service.personalRecordExecutions(a)));
 router.post('/assistant/records/:kind/:id/delete',handle((req,a)=>service.deletePersonalRecord(a,z.enum(['task','project','calendar','journal','transaction','budget','shop']).parse(req.params.kind),param(req),req.body,req.header('Idempotency-Key')??'')));
 router.post('/assistant/records/executions/:id/undo',handle((req,a)=>service.undoPersonalRecord(a,param(req),req.body)));
 router.get('/assistant/conversations',handle((req,a)=>service.conversations(a,z.enum(['active','archived','trash']).default('active').parse(req.query.view))));
 router.post('/assistant/conversations',handle((req,a)=>service.createConversation(a,req.body),201));
 router.post('/assistant/conversations/cleanup',handle((req,a)=>service.cleanupConversations(a,req.body)));
 router.get('/assistant/conversations/:id',handle((req,a)=>service.detail(a,param(req))));
 router.patch('/assistant/conversations/:id',handle((req,a)=>service.updateConversation(a,param(req),req.body)));
 router.delete('/assistant/conversations/:id',handle((req,a)=>service.trashConversation(a,param(req),req.body)));
 router.post('/assistant/conversations/:id/restore',handle((req,a)=>service.trashConversation(a,param(req),req.body,true)));
 router.get('/assistant/conversations/:id/messages',handle((req,a)=>({items:service.detail(a,param(req)).messages})));
 router.post('/assistant/conversations/:id/messages',handle((req,a)=>service.submit(a,param(req),req.body,req.header('Idempotency-Key')??''),202));
 router.get('/assistant/turns/:id',handle((req,a)=>service.turn(a,param(req))));
 router.post('/assistant/turns/:id/cancel',handle((req,a)=>service.cancel(a,param(req))));
 router.get('/assistant/turns/:id/events',(req,res)=>{
  try{const user=actor(res),id=param(req);let after=z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0).parse(req.query.after??req.header('Last-Event-ID'));
   const initial=service.events(user,id,after);if(!String(req.header('Accept')??'').includes('text/event-stream')){res.json({ok:true,data:initial});return;}
   res.status(200).set({'Content-Type':'text/event-stream','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();
   let timer:NodeJS.Timeout|undefined,closed=false;const stop=()=>{if(closed)return;closed=true;if(timer)clearInterval(timer);res.end();};
   const send=()=>{if(closed)return;try{const batch=service.events(user,id,after);for(const event of batch.items){if(res.writableLength>256000){stop();return;}res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);after=event.seq;}if(['complete','failed','cancelled','awaiting_confirmation'].includes(batch.state)&&batch.items.length<100)stop();else res.write(': heartbeat\n\n');}catch{stop();}};
   timer=setInterval(send,500);res.on('close',()=>{closed=true;if(timer)clearInterval(timer);});send();
  }catch(error){sendError(res,error);}
 });
 router.get('/assistant/day-summary',handle((req,a)=>{const input=z.object({conversationId:entityId,date:z.string(),modules:z.string().optional()}).strict().parse(req.query);return service.invoke(service.context(a,input.conversationId,null),'summary.day.read',{date:input.date,modules:input.modules?.split(',')??['calendar','tasks']});}));
 router.get('/action-confirmations',handle((req,a)=>{const id=entityId.parse(req.query.conversationId);return {items:service.detail(a,id).drafts};}));
 router.get('/action-confirmations/:id',handle((req,a)=>service.draft(a,param(req))));
 router.post('/action-confirmations/:id/confirm',handle((req,a)=>service.confirm(a,param(req),req.body)));
 router.post('/action-confirmations/:id/reject',handle((req,a)=>service.reject(a,param(req),req.body)));
 router.get('/action-executions/:id',handle((req,a)=>service.draft(a,param(req))));
 router.post('/action-executions/:id/undo',handle((req,a)=>service.undo(a,param(req),req.body)));
 router.post('/assistant/actions/undo-group',handle((req,a)=>service.undoGroup(a,req.body)));
 router.put('/assistant/resources/:id/text',handle((req,a)=>service.registry.extensions.setText(a.userId,param(req),req.body)));
 router.get('/assistant/information',handle((_req,a)=>({items:service.registry.extensions.information(a.userId)})));
 router.post('/assistant/information',handle((req,a)=>service.registry.extensions.addInformation(a.userId,informationInput.parse(req.body)),201));
 router.get('/assistant/notices',handle((_req,a)=>({items:service.registry.extensions.notices(a.userId),schedules:service.registry.extensions.schedules(a.userId)})));
 router.post('/assistant/notices/:id/acknowledge',handle((req,a)=>service.registry.extensions.acknowledge(a.userId,param(req))));
 router.delete('/assistant/recurring-reminders/:id',handle((req,a)=>service.registry.extensions.cancelSchedule(a.userId,param(req),z.object({expectedVersion:z.number().int().positive()}).strict().parse(req.body).expectedVersion)));
 root.use('/api/v1',(req,res,next)=>{if(/^\/(assistant|action-confirmations|action-executions)(\/|$)/.test(req.path))router(req,res,next);else next();});
 return root;
}
function sendError(res:Response,error:unknown){if(res.headersSent||res.destroyed)return;const value=error as {status?:number;code?:string;message?:string;fields?:Record<string,string>},validation=error instanceof z.ZodError;const status=validation?422:(value.status??500);res.status(status).json({ok:false,error:{code:validation?'VALIDATION_FAILED':value.code??'INTERNAL_ERROR',message:validation?'工具或表单字段有误，请检查输入':value.code?value.message:'助手处理失败，请稍后重试',...(validation?{fields:Object.fromEntries(error.issues.map(v=>[v.path.join('.'),v.message]))}:value.fields?{fields:value.fields}:{})}});}

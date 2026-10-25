import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from '@orulink/shared';
import { randomUUID } from 'node:crypto';
import { CampusService } from './service.js';
import { informationInput } from '../assistant/extensions.js';
import { ApiError } from '../../lib/http.js';
import { RobotError } from '../../integrations/robot/RobotClient.js';
import type { Actor } from '../devices/service.js';
import { AcademicError } from '../academics/service.js';

export function createCampusRouter(service:CampusService){
  const root=Router(),router=Router();
  const counters=new Map<string,{expires:number;count:number}>();
  router.use((req,res,next)=>{try{res.set('Cache-Control','private, no-store');res.locals.campusActor=service.robot.actor(req.headers.authorization);next();}catch(error){next(error);}});
  router.use((req,res,next)=>{const now=Date.now();for(const [key,value] of counters)if(value.expires<=now)counters.delete(key);const key=`${res.locals.campusActor.userId}:${req.method==='GET'?'read':'write'}`,value=counters.get(key)??{expires:now+60000,count:0};value.count++;counters.set(key,value);if(value.count>(req.method==='GET'?180:40))return next(new ApiError('RATE_LIMITED',{status:429}));next();});
  const meta=()=>({contractVersion:1,requestId:`req_${randomUUID()}`,serverTime:new Date().toISOString(),eventCursor:null});
  const handle=(action:(req:Request,actor:Actor,key:string)=>unknown)=>(req:Request,res:Response,next:NextFunction)=>{void Promise.resolve().then(()=>action(req,res.locals.campusActor as Actor,req.header('Idempotency-Key')??'')).then(data=>res.json({ok:true,data,meta:meta()})).catch(error=>{if(error instanceof RobotError||error instanceof AcademicError){res.status(error.status).json({ok:false,error:{code:error.code,message:error.message},meta:meta()});return;}next(error instanceof z.ZodError?new ApiError('VALIDATION_FAILED',{status:422,message:error.issues[0]?.message??'请检查输入内容'}):error);});};
  router.get('/overview',handle((_req,a)=>service.overview(a)));
  router.get('/automation',handle((_req,a)=>service.automation.settings(a.userId)));
  router.put('/automation',handle((req,a,key)=>service.automation.save(a,req.body,key)));
  router.get('/reminders',handle((_req,a)=>({items:service.reminders(a.userId),deliveries:service.deliveries(a.userId)})));
  router.post('/reminders',handle((req,a,key)=>service.createReminder(a,req.body,key)));
  router.post('/reminders/:id/actions',handle((req,a,key)=>service.changeReminder(a,z.string().max(96).parse(req.params.id),req.body,key)));
  router.post('/subscriptions',handle((req,a,key)=>service.saveSource(a,null,req.body,key)));
  router.put('/subscriptions/:id',handle((req,a,key)=>service.saveSource(a,String(req.params.id),req.body,key)));
  router.post('/subscriptions/:id/refresh',handle((req,a)=>service.refreshSource(a.userId,String(req.params.id))));
  router.post('/articles/:id/read',handle((req,a,key)=>service.readArticle(a,String(req.params.id),key)));
  router.post('/information',handle((req,a,key)=>service.write(a,key,{action:'information',input:req.body},()=>service.assistant.registry.extensions.addInformation(a.userId,informationInput.parse(req.body)))));
  router.post('/focus',handle((req,a,key)=>service.companion.start(a,req.body,key)));
  router.post('/focus/:id/companion',handle((req,a,key)=>service.companion.configure(a,String(req.params.id),req.body,key)));
  router.post('/focus/:id/actions',handle((req,a,key)=>{const input=z.object({action:z.enum(['pause','resume','finish']),expectedVersion:z.number().int().positive()}).strict().parse(req.body);return service.write(a,key,{action:'focusControl',id:req.params.id,input},()=>service.assistant.registry.extensions.focusWrite(a.userId,input.action,{id:req.params.id,expectedVersion:input.expectedVersion}));}));
  router.post('/quizzes',handle((req,a,key)=>service.createQuiz(a,req.body,key)));
  router.put('/resources/:id/text',handle((req,a,key)=>service.write(a,key,{action:'resourceText',id:req.params.id,input:req.body},()=>service.assistant.registry.extensions.setText(a.userId,String(req.params.id),req.body))));
  router.get('/quizzes/:id',handle((req,a)=>service.quiz(a.userId,String(req.params.id))));
  router.post('/quizzes/:id/answers',handle((req,a,key)=>service.answerQuiz(a,String(req.params.id),req.body,key)));
  root.use('/api/v1/campus',router);return root;
}

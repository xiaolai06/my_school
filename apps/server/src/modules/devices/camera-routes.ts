import type {Router,Response} from 'express';
import {z} from '@orulink/shared';
import {RobotError} from '../../integrations/robot/RobotClient.js';
import {RobotService,type Actor} from './service.js';
import {id,now} from './repository.js';

const frameSchema=z.object({commandId:z.string().max(96),waiting:z.boolean().optional(),observedAt:z.string().datetime().optional(),sequence:z.number().int().nonnegative().optional(),width:z.number().int().min(1).max(640).optional(),height:z.number().int().min(1).max(640).optional(),recording:z.boolean().optional(),targetFps:z.number().finite().min(1).max(24).optional(),receivedFps:z.number().finite().nonnegative().max(1000).optional(),jpeg:z.string().max(55000).regex(/^[A-Za-z0-9+/=]+$/).optional()}).strict();
const faceSchema=frameSchema.omit({recording:true,targetFps:true,receivedFps:true}).extend({jpeg:z.string().max(45000).regex(/^[A-Za-z0-9+/=]+$/).optional(),targetVisible:z.boolean().optional(),panVelocity:z.number().finite().optional(),tiltVelocity:z.number().finite().optional(),searchPhase:z.enum(['waiting','searching','following']).optional(),searchStep:z.number().int().min(0).max(6).optional(),state:z.number().int().optional(),faces:z.array(z.object({x:z.number().finite(),y:z.number().finite(),width:z.number().int(),height:z.number().int(),score:z.number().int()}).strict()).max(100).optional()}).strict();
/** Authenticated push of the latest frame. A slow client never builds a frame queue. */
export function registerCameraRoutes(router:Router,service:RobotService){
  const streams=new Set<string>();
  const target=async(actor:Actor,id:string,type='camera.run')=>{
    if(service.session(actor.userId,actor.sessionId).version!==actor.version)throw new RobotError('SESSION_REVOKED','读取画面的登录会话已变化',401);
    const command=service.command(actor,id);
    if(command.type!==type||command.state!=='running'||Date.parse(command.expiresAt)<=Date.now())throw new RobotError('RESOURCE_BUSY','摄像头尚未运行或已经停止',409);
    const status=await service.authorize(actor,command.deviceSessionId,type);
    if(command.connectionEpoch!==status.robot.connectionEpoch||command.grantId!==status.grant.grantId||command.grantRevision!==status.grant.grantRevision)throw new RobotError('DEVICE_NOT_AUTHORIZED','摄像头连接或授权已变化',403);
    return command;
  };
  const meta=()=>({contractVersion:1,requestId:id('req'),serverTime:now(),eventCursor:null});
  const fail=(res:Response,error:unknown)=>{const value=error instanceof RobotError?error:error instanceof z.ZodError?new RobotError('VALIDATION_FAILED','摄像头请求格式不正确',422):new RobotError('CONNECTOR_UNAVAILABLE','无法读取摄像头，请检查应用与设备连接',503);res.status(value.status).json({ok:false,error:{code:value.code,message:value.message},meta:meta()});};
  const drain=(res:Response)=>new Promise<void>((resolve,reject)=>{const done=(error?:Error)=>{clearTimeout(timer);res.off('drain',ready);res.off('close',closed);error?reject(error):resolve();};const ready=()=>done(),closed=()=>done(new Error('摄像头窗口已关闭'));const timer=setTimeout(()=>done(new RobotError('RESOURCE_BUSY','画面接收超时，请检查连接并重新打开窗口',409)),2000);res.once('drain',ready);res.once('close',closed);});
  for(const path of ['camera','face-tracking']){const source={path,type:path==='camera'?'camera.run':'face_tracking.run',schema:path==='camera'?frameSchema:faceSchema};router.get(`/devices/${path}/:id/stream`,(req,res)=>{
    const actor=res.locals.actor as Actor,id=z.string().max(96).parse(req.params.id),key=`${actor.userId}:${actor.sessionId}:${id}`;
    let closed=false,claimed=false;res.on('close',()=>{closed=true;});
    void(async()=>{
      try{
        await target(actor,id,source.type);
        if(streams.has(key))throw new RobotError('RESOURCE_BUSY','这个摄像头窗口已在读取画面',409);
        if(closed)return;streams.add(key);claimed=true;
        res.set({'Content-Type':'text/event-stream','Cache-Control':'private, no-store','X-Accel-Buffering':'no'});res.flushHeaders();
        let sequence=-1,checked=0,lastFrameAt=Date.now();
        while(!closed){
          const command=service.command(actor,id);if(command.state!=='running')break;
          if(Date.now()-checked>1000){await target(actor,id,source.type);checked=Date.now();}
          const frame=source.schema.parse(await service.client.request(`/internal/${source.path}/${encodeURIComponent(id)}`));
          if(frame.commandId!==id)throw new RobotError('MEDIA_INVALID','摄像头画面与当前任务不匹配',409);
          if(frame.jpeg&&frame.sequence!==sequence){sequence=frame.sequence!;lastFrameAt=Date.now();if(!res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`))await drain(res);}
          else if(Date.now()-lastFrameAt>2000){if(!res.write('event: waiting\ndata: {}\n\n'))break;lastFrameAt=Date.now();}
          await new Promise<void>(resolve=>setTimeout(resolve,200));
        }
        if(!closed)res.write('event: ended\ndata: {}\n\n');
      }catch(error){if(!closed){if(res.headersSent)res.write(`event: error\ndata: ${JSON.stringify({code:error instanceof RobotError?error.code:'MEDIA_INVALID',message:error instanceof Error?error.message:'摄像头传输失败'})}\n\n`);else fail(res,error);}}
      finally{if(claimed)streams.delete(key);if(!res.writableEnded)res.end();}
    })();
  });}
  router.post('/devices/camera/:id/finish',(req,res)=>{
    void(async()=>{try{z.object({}).strict().parse(req.body);const actor=res.locals.actor as Actor,id=String(req.params.id),command=service.command(actor,id);if(command.type!=='camera.run')throw new RobotError('VALIDATION_FAILED','仅支持结束摄像头任务',422);if(['succeeded','cancelled'].includes(command.state)){res.json({ok:true,data:{commandId:id,finishing:true},meta:meta()});return;}await target(actor,id);const result=z.object({commandId:z.literal(id),finishing:z.literal(true)}).strict().parse(await service.client.request(`/internal/camera/${encodeURIComponent(id)}/finish`,{}));res.json({ok:true,data:result,meta:meta()});}catch(error){fail(res,error);}})();
  });
}

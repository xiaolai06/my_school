import { readFileSync } from 'node:fs';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { z } from '@orulink/shared';
import { RobotError } from '../../integrations/robot/RobotClient.js';
import { normalizeTtsWav } from '../../integrations/robot/audio.js';
import type { RobotService, Actor } from './service.js';
import type { MusicPlayArgs, MusicCatalogArgs } from '../assistant/music-tools.js';

export const musicCategories = [
  {id:'happy',label:'开心'}, {id:'relaxing',label:'放松'}, {id:'playful',label:'俏皮'},
  {id:'celebration',label:'庆祝'}, {id:'game',label:'游戏'},
] as const;
const category=z.enum(['happy','relaxing','playful','celebration','game']);
export const musicPlayInput=z.object({deviceSessionId:z.string().min(1).max(96),trackId:z.string().regex(/^[a-z0-9_-]+$/).max(96).optional(),category:category.optional(),kind:z.enum(['music','effect']).optional()}).strict();
const trackSchema=z.object({id:z.string().regex(/^[a-z0-9_-]+$/),title:z.string().min(1).max(100),
  kind:z.enum(['music','effect']),category,file:z.string().regex(/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.wav$/i),
  durationMs:z.number().positive().max(60000),sha256:z.string().regex(/^[a-f0-9]{64}$/),
  sourceUrl:z.string().url(),license:z.string().min(1),artist:z.string().min(1),originalTitle:z.string().min(1)}).strict();
export type MusicTrack=Omit<z.infer<typeof trackSchema>,'file'|'sha256'>;
type StoredTrack=z.infer<typeof trackSchema>;
const checksum=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const activeStates=new Set(['preparing','queued','playing','stopping']);
export type MusicState={id:string|null;state:'idle'|'preparing'|'queued'|'playing'|'completed'|'stopping'|'stopped'|'failed'|'unknown';track:MusicTrack|null;error:string|null;commandId:string|null;mode:'voice'|'standalone'|null;updatedAt:string;message:string};
export class MusicCatalog {
  readonly tracks:StoredTrack[];
  private bytes=new Map<string,Buffer>();
  constructor(root=resolve(dirname(fileURLToPath(import.meta.url)),'../../assets/robot-music')) {
    const catalog=z.object({version:z.literal(1),tracks:z.array(trackSchema).min(1).max(200)}).strict().parse(JSON.parse(readFileSync(resolve(root,'catalog.json'),'utf8')));
    this.tracks=catalog.tracks;
    for(const track of this.tracks){
      if(this.bytes.has(track.id))throw new Error('Duplicate music ID');
      const path=resolve(root,track.file),local=relative(root,path);
      if(local.startsWith('..')||isAbsolute(local))throw new Error('Music path outside catalog');
      const bytes=readFileSync(path);
      if(checksum(bytes)!==track.sha256)throw new Error('Music asset checksum mismatch: '+track.id);
      const normalized=normalizeTtsWav(bytes);
      if(Math.abs((normalized.length-44)/48-track.durationMs)>2)throw new Error('Music duration mismatch: '+track.id);
      this.bytes.set(track.id,normalized);
    }
  }
  public(track:StoredTrack):MusicTrack {const {file,sha256,...safe}=track;return safe;}
  list(args:MusicCatalogArgs={}) {return this.tracks.filter(t=>(!args.kind||t.kind===args.kind)&&(!args.category||t.category===args.category)&&(!args.q||[t.title,t.originalTitle].some(v=>v.toLowerCase().includes(args.q!.toLowerCase())))).map(t=>this.public(t));}
  audio(id:string){const bytes=this.bytes.get(id);if(!bytes)throw new RobotError('NOT_FOUND','曲库中没有这首音乐，请从当前曲库选择',404);return bytes;}
}
export interface MusicPlaybackControl {signal:AbortSignal;assertCurrent:()=>void;update:(state:MusicState['state'],commandId?:string)=>void}
interface Hooks {
  standalone:(actor:Actor,deviceId:string,track:MusicTrack,control:MusicPlaybackControl)=>Promise<void>;
  stopVoice:(actor:Actor)=>Promise<void>;
}
type Playback={actor:Actor;deviceId:string;view:MusicState;controller:AbortController;work?:Promise<void>;turnId?:string;consumed?:boolean};
/** One explicit playback request. No autonomous replay after failure or restart. */
export class RobotMusicService {
  private owners=new Map<string,Playback>();
  private bags=new Map<string,string[]>();
  private previous=new Map<string,string>();
  private replays=new Map<string,{digest:string;work:Promise<MusicState>}>();
  constructor(readonly robot:RobotService,readonly hooks:Hooks,readonly catalog=new MusicCatalog()){}
  state(actor:Actor):MusicState {
    this.robot.session(actor.userId,actor.sessionId);
    const playback=this.owners.get(actor.userId);
    if(playback?.view.state==='unknown'&&playback.view.mode==='standalone'&&playback.view.commandId){
      const command=this.robot.command(actor,playback.view.commandId);
      if(command.state==='succeeded'&&command.execution.state==='succeeded')this.update(playback,'completed');
      else if(command.state==='cancelled'&&command.execution.state==='cancelled')this.update(playback,'stopped');
      else if(['failed','expired'].includes(command.state)&&command.execution.state!=='unknown')this.update(playback,'failed',command.error?.message??'音乐没有完成播放');
    }
    return {...(playback?.view??{id:null,state:'idle',track:null,error:null,commandId:null,mode:null,updatedAt:new Date().toISOString(),message:'尚未播放音乐'})};
  }
  view(actor:Actor){return {tracks:this.catalog.list(),state:this.state(actor),categories:musicCategories,limits:{maxTrackSeconds:60,voiceInterrupt:false}};}
  private update(playback:Playback,state:MusicState['state'],error:string|null=null){
    if(this.owners.get(playback.actor.userId)!==playback)return;
    playback.view={...playback.view,state,error,updatedAt:new Date().toISOString(),message:({preparing:'正在准备音乐',queued:'已选好音乐，等待机器人开始播放',playing:'机器人正在播放',completed:'设备已确认播放完成',stopping:'正在停止并确认声音释放',stopped:'音乐已停止',failed:'音乐播放失败',unknown:'播放结果未确认，不会自动重播',idle:'尚未播放音乐'} as const)[state]};
  }
  private select(user:string,args:MusicPlayArgs){
    if(args.trackId){const track=this.catalog.tracks.find(t=>t.id===args.trackId);if(!track)throw new RobotError('NOT_FOUND','没有找到这首音乐，请选择曲库中的名称',404);return this.catalog.public(track);}
    // Unqualified song requests favor listenable music over sub-second jingles.
    let candidates=this.catalog.list({...args,kind:args.kind??'music'});
    if(args.kind!=='effect'&&candidates.some(t=>t.durationMs>=10000))candidates=candidates.filter(t=>t.durationMs>=10000);
    if(!candidates.length)throw new RobotError('NOT_FOUND','当前曲库没有这个分类的声音，请选择其他分类',404);
    const key=[user,args.category??'all',args.kind??'music',candidates.map(t=>t.id).join(',')].join(':');
    let bag=this.bags.get(key);
    if(!bag?.length){bag=candidates.map(t=>t.id);for(let i=bag.length-1;i>0;i--){const j=randomInt(i+1);[bag[i],bag[j]]=[bag[j]!,bag[i]!];}this.bags.set(key,bag);}
    const previous=this.previous.get(user);if(bag.length>1&&bag[bag.length-1]===previous)[bag[0],bag[bag.length-1]]=[bag[bag.length-1]!,bag[0]!];
    const id=bag.pop()!;return candidates.find(t=>t.id===id)!;
  }
  async play(actor:Actor,raw:unknown,turnId?:string){
    const input=musicPlayInput.parse(raw);
    let existing=this.owners.get(actor.userId);
    if(turnId&&existing?.turnId===turnId)return this.state(actor);
    if(!turnId&&existing&&activeStates.has(existing.view.state)){await this.stop(actor);existing=this.owners.get(actor.userId);}
    if(existing&&activeStates.has(existing.view.state))throw new RobotError('RESOURCE_BUSY','音乐仍在播放或停止中，请先停止，或使用“下一首”');
    if(existing?.view.state==='unknown')throw new RobotError('COMMAND_RESULT_UNKNOWN','上次播放结果尚未确认，请先在设备页面确认释放');
    if([...this.owners.values()].some(p=>p.actor.userId!==actor.userId&&(activeStates.has(p.view.state)||p.view.state==='unknown')))throw new RobotError('RESOURCE_BUSY','机器人正被另一位用户使用');
    await this.robot.authorize(actor,input.deviceSessionId,'audio.play');
    const track=this.select(actor.userId,input);
    // Reserve only after the awaited authorization; concurrent calls cannot both win.
    const live=this.owners.get(actor.userId);
    if(live!==existing||[...this.owners.values()].some(p=>activeStates.has(p.view.state)||p.view.state==='unknown'))throw new RobotError('RESOURCE_BUSY','另一次音乐请求已经开始或尚未确认释放');
    const playback:Playback={actor,deviceId:input.deviceSessionId,controller:new AbortController(),turnId,
      view:{id:randomUUID(),state:turnId?'queued':'preparing',track,error:null,commandId:null,mode:turnId?'voice':'standalone',updatedAt:new Date().toISOString(),message:`已选好《${track.title}》，准备在机器人上播放`}};
    this.owners.set(actor.userId,playback);this.previous.set(actor.userId,track.id);
    if(!turnId){
      const assertCurrent=()=>{playback.controller.signal.throwIfAborted();if(this.owners.get(actor.userId)!==playback||this.robot.session(actor.userId,actor.sessionId).version!==actor.version)throw new RobotError('SESSION_REVOKED','本次音乐播放资格已变化',401);};
      playback.work=Promise.resolve().then(()=>this.hooks.standalone(actor,input.deviceSessionId,track,{signal:playback.controller.signal,assertCurrent,update:(state,commandId)=>{if(commandId)playback.view.commandId=commandId;this.update(playback,state);}})).then(()=>this.update(playback,playback.controller.signal.aborted?'stopped':'completed')).catch(error=>{
        const unknown=error instanceof RobotError&&error.code==='COMMAND_RESULT_UNKNOWN';
        this.update(playback,unknown?'unknown':'failed',error instanceof Error?error.message.slice(0,300):'音乐播放失败');
      });
    }
    return this.state(actor);
  }
  takeVoice(actor:Actor,turnId:string){const playback=this.owners.get(actor.userId);if(playback?.turnId!==turnId||playback.consumed||playback.controller.signal.aborted)return null;playback.consumed=true;return {track:playback.view.track!,wav:this.catalog.audio(playback.view.track!.id)};}
  voiceProgress(actor:Actor,state:'playing'|'completed'|'stopped'|'failed'|'unknown',error?:string,turnId?:string){const p=this.owners.get(actor.userId);if(p?.view.mode==='voice'&&(!turnId||p.turnId===turnId)&&(activeStates.has(p.view.state)||p.view.state==='unknown'))this.update(p,state,error??null);}
  async stop(actor:Actor){
    this.robot.session(actor.userId,actor.sessionId);
    const playback=this.owners.get(actor.userId);if(!playback||!activeStates.has(playback.view.state))return this.state(actor);
    if(playback.actor.sessionId!==actor.sessionId)throw new RobotError('FORBIDDEN','请在开启本次播放的登录会话中停止音乐',403);
    this.update(playback,'stopping');playback.controller.abort();
    if(playback.view.mode==='voice'){
      if(playback.consumed){try{await this.hooks.stopVoice(actor);}catch(error){this.update(playback,'unknown',error instanceof Error?error.message:'音乐停止结果未确认');throw error;}}
      else this.update(playback,'stopped');
    }else await playback.work;
    return this.state(actor);
  }
  async next(actor:Actor,deviceId:string,turnId?:string){
    const previous=this.owners.get(actor.userId)?.view.track;
    if(turnId){return this.play(actor,{deviceSessionId:deviceId,category:previous?.category,kind:previous?.kind},turnId);}
    await this.stop(actor);return this.play(actor,{deviceSessionId:deviceId,category:previous?.category,kind:previous?.kind});
  }
  execute(actor:Actor,kind:'play'|'next'|'stop',raw:unknown,key:string){
    const replayKey=actor.userId+':'+actor.sessionId+':'+key,digest=checksum(Buffer.from(JSON.stringify([kind,raw]))),old=this.replays.get(replayKey);
    if(old){if(old.digest!==digest)throw new RobotError('IDEMPOTENCY_CONFLICT','同一音乐请求标识不能用于不同操作');return old.work;}
    if(this.replays.size>=512)this.replays.delete(this.replays.keys().next().value!);
    const work=Promise.resolve().then(()=>kind==='play'?this.play(actor,raw):kind==='stop'?(z.object({}).strict().parse(raw),this.stop(actor)):this.next(actor,z.object({deviceSessionId:z.string().min(1).max(96)}).strict().parse(raw).deviceSessionId));
    this.replays.set(replayKey,{digest,work});return work;
  }
  async shutdown(){await Promise.allSettled([...this.owners.values()].filter(p=>activeStates.has(p.view.state)).map(p=>this.stop(p.actor)));}
}

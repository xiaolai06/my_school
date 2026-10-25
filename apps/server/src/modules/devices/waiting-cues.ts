import { normalizeTtsWav } from '../../integrations/robot/audio.js';
import { logger } from '../../lib/logger.js';

export type WaitingPhase = 'transcribing'|'thinking'|'synthesizing';
// Everyday cues acknowledge the wait without naming tools, disclosing the
// user's task or promising a completion time. Only synthesizing may acknowledge
// a prepared textual answer; it never claims that audio has finished.
export const waitingPhrases:Record<WaitingPhase,readonly string[]>={
  transcribing:['嗯，我确认一下。','听到了，稍等。','好，等我一下。'],
  thinking:['让我想一想。','我帮你看看。','我整理一下思路。'],
  synthesizing:['答复整理好了，稍等。','我想好了，稍等片刻。','有结果了，等我一下。'],
};
const phases:WaitingPhase[]=['thinking','transcribing','synthesizing'];
const allPhrases=[...new Set(Array.from({length:3},(_,index)=>phases.map(phase=>waitingPhrases[phase][index]!)).flat())];
export const WAITING_CUE_MAX_BYTES=192_044; // 4s of normalized 24kHz mono PCM plus header.
export const WAITING_PHASE_DELAY_MS:Record<WaitingPhase,number>={transcribing:750,thinking:1500,synthesizing:2000};
type Storage={load:(key:string)=>{expires:number;clips:Record<string,string>}|undefined;save:(key:string,value:{expires:number;clips:Record<string,string>})=>void};
type Entry={
  expires:number;retryAt:number;clips:Map<string,Buffer>;unavailable:Set<string>;
  next:Record<WaitingPhase,number>;recent:string[];warming:AbortController|null;task?:Promise<void>;failure?:string;bundled?:boolean;
  phrases?:Record<WaitingPhase,readonly string[]>;
};
/** Only pre-render in idle time. Cache misses never delay real ASR or answers. */
export class WaitingCueCache {
  private entries=new Map<string,Entry>();
  constructor(private storage?:Storage){}
  private entry(key:string){
    let entry=this.entries.get(key);if(entry&&entry.expires>Date.now())return entry;
    entry?.warming?.abort();this.entries.delete(key);
    if(this.entries.size>=16){const oldest=this.entries.keys().next().value!;this.pause(oldest);this.entries.delete(oldest);}
    entry={expires:Number.MAX_SAFE_INTEGER,retryAt:0,clips:new Map(),unavailable:new Set(),next:{transcribing:0,thinking:0,synthesizing:0},recent:[],warming:null};
    try{
      const saved=this.storage?.load(key);
      if(saved&&saved.expires>Date.now()){
        entry.expires=saved.expires;
        for(const text of allPhrases){
          const encoded=saved.clips[text];if(!encoded||encoded.length>260_000)continue;
          try{const wav=normalizeTtsWav(Buffer.from(encoded,'base64'));if(wav.length<=WAITING_CUE_MAX_BYTES)entry.clips.set(text,wav);}catch{}
        }
      }
    }catch{logger.warn('voice.waiting_cache_read_failed');}
    this.entries.set(key,entry);return entry;
  }
  status(key:string){
    const entry=this.entry(key),readyClips=entry.clips.size;
    const state=readyClips?'ready':entry.warming?'preparing':entry.failure?'unavailable':'preparing';
    return {state,readyClips,message:readyClips?`${entry.bundled?'当前角色的本机提示语':'已保存的提示语'}可用，共 ${readyClips} 条；等待时直接播放，正式回答优先。`:entry.failure??'当前声音暂无本机提示语，正在空闲时生成并长期保存；你可以直接说话。'} as const;
  }
  get(key:string,phase:WaitingPhase,exclude:readonly string[]=[]){
    const entry=this.entry(key);
    const bank=(entry.phrases??waitingPhrases)[phase],ordered=bank.map((_,offset)=>bank[(entry.next[phase]+offset)%bank.length]!);
    const allowed=(text:string)=>entry.clips.has(text)&&!exclude.includes(text);
    // Never substitute another stage's line or synthesize during an active turn.
    const ready=ordered.filter(allowed);
    const text=ready.find(value=>!entry.recent.includes(value))??ready.find(value=>value!==entry.recent.at(-1))??ready[0];
    return text?{wav:entry.clips.get(text)!,text}:undefined;
  }
  used(key:string,phase:WaitingPhase,text:string){
    const entry=this.entries.get(key);if(!entry)return;
    const bank=(entry.phrases??waitingPhrases)[phase];
    const index=bank.indexOf(text);if(index>=0)entry.next[phase]=(index+1)%bank.length;
    entry.recent=[...entry.recent.filter(value=>value!==text),text].slice(-4);
  }
  pause(key:string){this.entries.get(key)?.warming?.abort();}
  pauseAll(){for(const entry of this.entries.values())entry.warming?.abort();}
  clips(key:string){return [...this.entry(key).clips].map(([text,wav])=>({text,wav}));}
  seed(key:string,clips:readonly {text:string;wav:Buffer;phase:WaitingPhase}[]){
    if(!clips.length)return;
    const entry=this.entry(key);if(entry.bundled)return;
    entry.warming?.abort();entry.clips.clear();entry.failure=undefined;entry.bundled=true;
    entry.phrases={transcribing:[],thinking:[],synthesizing:[]};
    for(const phase of phases)entry.phrases[phase]=[...new Set(clips.filter(clip=>clip.phase===phase).map(clip=>clip.text))];
    for(const clip of clips)entry.clips.set(clip.text,clip.wav);
  }
  prepare(key:string,synthesize:(text:string,signal:AbortSignal)=>Promise<Buffer>,idle:()=>boolean){
    for(const [old,entry] of this.entries)if(entry.expires<=Date.now()){entry.warming?.abort();this.entries.delete(old);}
    const entry=this.entry(key);
    if(entry.bundled||entry.warming||entry.clips.size+entry.unavailable.size===allPhrases.length||entry.retryAt>Date.now()||!idle())return;
    const current=entry,controller=new AbortController();current.warming=controller;
    let timedOut=false;
    current.task=(async()=>{
      try{
        // Interleave stages so each gets a ready cue before adding variants.
        // Limit each idle batch to three syntheses; foreground speech can abort it.
        let count=0;
        for(const text of allPhrases){
            if(!text||current.clips.has(text)||current.unavailable.has(text))continue;
            if(count>=3)break;if(!idle())controller.abort();controller.signal.throwIfAborted();count++;
            // A per-clip deadline replaces the old 6s budget for three clips.
            const timeout=setTimeout(()=>{timedOut=true;controller.abort();},12_000);
            let wav:Buffer;
            try{wav=normalizeTtsWav(await synthesize(text,controller.signal));}finally{clearTimeout(timeout);}
            controller.signal.throwIfAborted();
            // Slow voices can exceed the optional cue duration. Skip that phrase
            // without preventing shorter variants in the remaining catalog.
            if(wav.length>WAITING_CUE_MAX_BYTES)current.unavailable.add(text);
            else {
              current.clips.set(text,wav);current.failure=undefined;
              try{this.storage?.save(key,{expires:current.expires,clips:Object.fromEntries([...current.clips].map(([phrase,clip])=>[phrase,clip.toString('base64')]))});}catch{logger.warn('voice.waiting_cache_write_failed');}
              logger.info('voice.waiting_cache_ready',{readyClips:current.clips.size});
            }
        }
        if(!current.clips.size&&current.unavailable.size===allPhrases.length)current.failure='当前声音的提示短句超过时长限制；本轮保留表情和动作反馈。';
        current.retryAt=Date.now()+3000;
      }catch(error){
        current.retryAt=Date.now()+(controller.signal.aborted&&!timedOut?3000:30_000);
        if(timedOut||!controller.signal.aborted){current.failure=timedOut?'等待提示音准备超时，稍后在空闲时重试；当前以表情和动作回应。':'等待提示音准备失败，稍后在空闲时重试；请检查已配置的TTS服务。';logger.warn('voice.waiting_cache_prepare_failed',{exception:timedOut?'Timeout':error instanceof Error?error.name:'Unknown'});}
      }
      finally{if(current.warming===controller)current.warming=null;}
    })();
  }
  async close(){const pending=[...this.entries.values()];for(const entry of pending)entry.warming?.abort();this.entries.clear();await Promise.allSettled(pending.flatMap(entry=>entry.task?[entry.task]:[]));}
}

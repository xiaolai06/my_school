import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { normalizeTtsWav } from '../../integrations/robot/audio.js';
import { logger } from '../../lib/logger.js';
import { WAITING_PHASE_DELAY_MS, WAITING_CUE_MAX_BYTES, type WaitingPhase } from './waiting-cues.js';

type Clip = {text:string;wav:Buffer;phase:WaitingPhase};
type Bank = {clips:Clip[];signature:string};
let banks:Map<string,Bank>|undefined;

/** Project-owned clips stay on Windows; no gateway request or public audio URL. */
export function bundledWaitingResources(voiceId:string,speed:number):Bank|undefined {
  if(!banks){
    banks=new Map();
    try {
      const root=new URL('../../assets/waiting-voices-review/',import.meta.url);
      const catalog=JSON.parse(readFileSync(new URL('catalog.json',root),'utf8'));
      const phrases=JSON.parse(readFileSync(new URL('phrases.json',root),'utf8'));
      if(catalog.version!==1||catalog.edition!==2||catalog.status!=='active'||phrases.version!==2||phrases.status!=='active'||!Array.isArray(catalog.clips)||catalog.clips.length>2048)throw new Error('Invalid waiting catalog');
      for(const clip of catalog.clips){
        try {
          if(typeof clip.voiceId!=='string'||! /^[A-Za-z0-9_-]{1,80}$/.test(clip.voiceId)
            ||typeof clip.speed!=='number'||clip.speed<.9||clip.speed>1.3
            ||typeof clip.file!=='string'||! /^[A-Za-z0-9_-]+\/[0-9]+\/(transcribing|thinking|synthesizing)-[0-9]+\.wav$/.test(clip.file)
            ||!clip.file.startsWith(`${clip.voiceId}/${Math.round(clip.speed*100)}/`)
            ||!Object.hasOwn(WAITING_PHASE_DELAY_MS,clip.phase)
            ||!Object.hasOwn(phrases.roles,clip.voiceId)
            ||!phrases.roles[clip.voiceId]?.phrases?.[clip.phase]?.includes(clip.text)
            ||typeof clip.sha256!=='string'||! /^[a-f0-9]{64}$/.test(clip.sha256))throw new Error('Invalid waiting clip');
          const bytes=readFileSync(new URL(clip.file,root));
          if(bytes.length>WAITING_CUE_MAX_BYTES||createHash('sha256').update(bytes).digest('hex')!==clip.sha256)throw new Error('Invalid waiting audio');
          const wav=normalizeTtsWav(bytes);
          if(wav.length>WAITING_CUE_MAX_BYTES)throw new Error('Waiting audio too long');
          const key=`${clip.voiceId}:${clip.speed}`,bank=banks.get(key)??{clips:[],signature:''};
          if(!bank.clips.some(item=>item.text===clip.text&&item.phase===clip.phase))bank.clips.push({text:clip.text,wav,phase:clip.phase});
          banks.set(key,bank);
        }catch{logger.warn('voice.bundled_waiting_clip_invalid');}
      }
      for(const [key,bank] of banks){
        if(Object.keys(WAITING_PHASE_DELAY_MS).some(phase=>bank.clips.filter(clip=>clip.phase===phase).length!==3)){
          banks.delete(key);logger.warn('voice.bundled_waiting_bank_incomplete');continue;
        }
        const hash=createHash('sha256');for(const clip of bank.clips){hash.update(clip.phase);hash.update(clip.text);hash.update(clip.wav);}bank.signature=hash.digest('hex');
      }
      logger.info('voice.bundled_waiting_loaded',{banks:banks.size,clips:[...banks.values()].reduce((sum,bank)=>sum+bank.clips.length,0)});
    }catch{logger.warn('voice.bundled_waiting_unavailable');}
  }
  return banks.get(`${voiceId}:${speed}`);
}

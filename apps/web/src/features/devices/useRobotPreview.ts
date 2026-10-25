import {useEffect,useRef,useState} from 'react';
import {apiRequest,ApiRequestError} from '@/lib/http';

class PreviewError extends Error {constructor(message:string,readonly retryable:boolean){super(message);}}

/** One authenticated latest-frame stream; no token in URLs and no frame queue. */
export function useRobotPreview<T extends {jpeg?:string;observedAt?:string}>(path:string|null,onEnded:()=>void){
  const [frame,setFrame]=useState<T|null>(null),[stale,setStale]=useState(false),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  const ended=useRef(onEnded);ended.current=onEnded;
  useEffect(()=>{
    setFrame(null);setStale(false);setError('');if(!path)return;
    const controller=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined,last=Date.now();
    const timer=window.setInterval(()=>setStale(Date.now()-last>2000),500);
    void(async()=>{
      for(let attempt=0;attempt<4&&!controller.signal.aborted;attempt++){
        try{
          const response=await apiRequest<Response>(path,{stream:true,signal:controller.signal});reader=response.body?.getReader();if(!reader)throw new PreviewError('摄像头没有返回画面通道',true);
          const decoder=new TextDecoder();let pending='',graceful=false;
          while(!controller.signal.aborted){
            const value=await reader.read();if(value.done){controller.signal.throwIfAborted();if(!graceful)throw new PreviewError('画面传输中断',true);ended.current();return;}
            pending+=decoder.decode(value.value,{stream:true});if(pending.length>150000)throw new PreviewError('摄像头画面超过传输限制',false);
            let end:number;while((end=pending.indexOf('\n\n'))>=0){
              const block=pending.slice(0,end);pending=pending.slice(end+2);const event=block.match(/^event: (.+)$/m)?.[1],text=block.match(/^data: (.*)$/m)?.[1];if(!text)continue;const data=JSON.parse(text);
              controller.signal.throwIfAborted();
              if(event==='frame'){last=Date.now();setFrame(data);setStale(false);setError('');}
              if(event==='waiting')setStale(true);
              if(event==='ended')graceful=true;
              if(event==='error')throw new PreviewError(data.message??'画面传输失败',['CONNECTOR_UNAVAILABLE','RESOURCE_BUSY'].includes(data.code));
            }
          }
        }catch(cause){
          if(controller.signal.aborted)return;
          setFrame(null);setStale(true);
          const retryable=cause instanceof PreviewError?cause.retryable:cause instanceof ApiRequestError?cause.status===0||cause.status>=500:cause instanceof TypeError;
          const message=cause instanceof Error?cause.message:'画面传输中断';
          if(!retryable||attempt===3){setError(message);ended.current();return;}
          setError(`${message}，正在重新连接画面…`);
        }finally{await reader?.cancel().catch(()=>{});reader=undefined;}
        await new Promise<void>(resolve=>setTimeout(resolve,500*2**attempt));
      }
    })();
    return()=>{controller.abort();window.clearInterval(timer);void reader?.cancel().catch(()=>{});};
  },[path,revision]);
  return {frame,stale,error,reconnect:()=>setRevision(value=>value+1)};
}

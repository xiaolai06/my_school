import { ApiError } from '../../lib/http.js';

/** Keep provider-returned Chat reasoning only for the lifetime of one model run. */
export function reasoningReplay(){
 const byCall=new Map<string,string>();
 const remember=(ids:string[],text:string)=>{if(!text)return;if(text.length>512000)throw new ApiError('VALIDATION_FAILED',{message:'模型思考上下文过长，请降低思考程度或选择日常模型'});for(const id of ids){byCall.set(id,text);if(byCall.size>80)byCall.delete(byCall.keys().next().value!);}};
 return {
  restore(body:Record<string,any>){for(const message of body.messages??[]){if(message.role!=='assistant'||message.reasoning_content!==undefined)continue;const reasoning=(message.tool_calls??[]).map((call:{id:string})=>byCall.get(call.id)).find(Boolean);if(reasoning)message.reasoning_content=reasoning;}},
  async observe(response:Response):Promise<Response>{
   if(!response.ok)return response;
   if(!response.headers.get('content-type')?.includes('text/event-stream')){
    const json=await response.clone().json().catch(()=>null) as {choices?:{message?:{reasoning_content?:unknown;tool_calls?:{id:string}[]}}[]}|null;for(const choice of Array.isArray(json?.choices)?json.choices:[]){const message=choice.message;if(typeof message?.reasoning_content==='string')remember((message.tool_calls??[]).map((call:{id:string})=>call.id),message.reasoning_content);}return response;
   }
   if(!response.body)return response;
   const decoder=new TextDecoder();let buffer='',reasoning='';const calls=new Map<number,string>();
   const inspect=(block:string)=>{
    for(const line of block.split(/\r?\n/)){if(!line.startsWith('data:'))continue;const text=line.slice(5).trim();if(!text||text==='[DONE]')continue;let data;try{data=JSON.parse(text);}catch{continue;}
     const choice=data.choices?.find((item:{index:number})=>item.index===0),delta=choice?.delta;if(!delta)continue;
     if(typeof delta.reasoning_content==='string')reasoning+=delta.reasoning_content;
     if(reasoning.length>512000)throw new ApiError('VALIDATION_FAILED',{message:'模型思考上下文过长，请降低思考程度或选择日常模型'});
     for(const call of delta.tool_calls??[])if(typeof call.id==='string'){const previous=calls.get(call.index??0)??'';calls.set(call.index??0,call.id===previous?previous:call.id.startsWith(previous)?call.id:previous+call.id);}
     if(choice.finish_reason)remember([...calls.values()],reasoning);
    }
   };
   return new Response(response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(chunk,controller){buffer+=decoder.decode(chunk,{stream:true});let match;while((match=/\r?\n\r?\n/.exec(buffer))){inspect(buffer.slice(0,match.index));buffer=buffer.slice(match.index+match[0].length);}if(buffer.length>512000)throw new ApiError('VALIDATION_FAILED',{message:'模型返回的事件过长，请缩小问题范围'});controller.enqueue(chunk);},
    flush(){buffer+=decoder.decode();if(buffer)inspect(buffer);remember([...calls.values()],reasoning);}
   })),{status:response.status,statusText:response.statusText,headers:response.headers});
  }
 };
}

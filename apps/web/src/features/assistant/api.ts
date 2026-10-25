import { apiRequest } from '@/lib/http';
import type { AssistantSettings, AssistantProfile, AssistantModelCatalog, AssistantConnectionReport, AssistantConversation, AssistantConversationDetail, AssistantTurn, AssistantDraft, AssistantToolInfo, AssistantEvent, AssistantToolResult,AssistantPersonalRecord,PersonalRecordKind } from '@orulink/shared';
const prefix='/api/v1/assistant';
export const assistantApi={
 settings:(signal?:AbortSignal)=>apiRequest<AssistantSettings>(`${prefix}/settings`,{signal}),
 saveSettings:(body:unknown)=>apiRequest<AssistantSettings>(`${prefix}/settings`,{method:'PUT',body}),
 profiles:(signal?:AbortSignal)=>apiRequest<{items:AssistantProfile[]}>(`${prefix}/profiles`,{signal}),
 saveProfile:(id:string|null,body:unknown,signal?:AbortSignal)=>apiRequest<AssistantProfile>(`${prefix}/profiles${id?`/${id}`:''}`,{method:id?'PUT':'POST',body,signal}),
 duplicateProfile:(id:string,signal?:AbortSignal)=>apiRequest<AssistantProfile>(`${prefix}/profiles/${id}/duplicate`,{method:'POST',body:{},signal}),
 discoverModels:(body:unknown,signal?:AbortSignal)=>apiRequest<AssistantModelCatalog>(`${prefix}/models/discover`,{method:'POST',body,signal}),
 testConnection:(body:unknown,signal?:AbortSignal)=>apiRequest<AssistantConnectionReport>(`${prefix}/models/test`,{method:'POST',body,signal,timeoutMs:30000}),
 conversations:(signal?:AbortSignal)=>apiRequest<{items:AssistantConversation[]}>(`${prefix}/conversations`,{signal}),
 conversationRecords:(view:'active'|'archived'|'trash',signal?:AbortSignal)=>apiRequest<{items:AssistantConversation[]}>(`${prefix}/conversations?view=${view}`,{signal}),
 cleanupConversations:(action:'archive'|'trash',before:string)=>apiRequest<{changedIds:string[];changed:number;skipped:number}>(`${prefix}/conversations/cleanup`,{method:'POST',body:{action,before}}),
 trashConversation:(conversation:AssistantConversation)=>apiRequest<AssistantConversation>(`${prefix}/conversations/${conversation.id}`,{method:'DELETE',body:{expectedVersion:conversation.version}}),
 restoreConversation:(conversation:AssistantConversation)=>apiRequest<AssistantConversation>(`${prefix}/conversations/${conversation.id}/restore`,{method:'POST',body:{expectedVersion:conversation.version}}),
 unarchive:(conversation:AssistantConversation)=>apiRequest<AssistantConversation>(`${prefix}/conversations/${conversation.id}`,{method:'PATCH',body:{expectedVersion:conversation.version,archived:false}}),
 personalRecords:(kind:PersonalRecordKind,offset=0,signal?:AbortSignal)=>apiRequest<{items:AssistantPersonalRecord[];hasMore:boolean;nextOffset:number|null}>(`${prefix}/records?kind=${kind}&offset=${offset}`,{signal}),
 recordExecutions:(signal?:AbortSignal)=>apiRequest<{items:AssistantDraft[]}>(`${prefix}/records/executions`,{signal}),
 deleteRecord:(record:AssistantPersonalRecord,key:string)=>apiRequest<AssistantDraft>(`${prefix}/records/${record.kind}/${record.id}/delete`,{method:'POST',body:{expectedVersion:record.version},headers:{'Idempotency-Key':key}}),
 undoRecord:(draft:AssistantDraft)=>apiRequest<AssistantDraft>(`${prefix}/records/executions/${draft.id}/undo`,{method:'POST',body:{expectedVersion:draft.version}}),
 createConversation:(signal?:AbortSignal)=>apiRequest<AssistantConversation>(`${prefix}/conversations`,{method:'POST',body:{},signal}),
 detail:(id:string,signal?:AbortSignal)=>apiRequest<AssistantConversationDetail>(`${prefix}/conversations/${id}`,{signal}),
 archive:(conversation:AssistantConversation)=>apiRequest<AssistantConversation>(`${prefix}/conversations/${conversation.id}`,{method:'PATCH',body:{expectedVersion:conversation.version,archived:true}}),
 rename:(conversation:AssistantConversation,title:string)=>apiRequest<AssistantConversation>(`${prefix}/conversations/${conversation.id}`,{method:'PATCH',body:{expectedVersion:conversation.version,title}}),
 send:(id:string,text:string,key:string,profileId:string,signal?:AbortSignal,model?:string)=>apiRequest<AssistantTurn>(`${prefix}/conversations/${id}/messages`,{method:'POST',body:{text,profileId,routingMode:'auto',...(model?{model}:{})},headers:{'Idempotency-Key':key},signal}),
 cancel:(id:string)=>apiRequest<AssistantTurn>(`${prefix}/turns/${id}/cancel`,{method:'POST',body:{}}),
 tools:(profileId='default',signal?:AbortSignal)=>apiRequest<{items:AssistantToolInfo[]}>(`${prefix}/tools?profileId=${encodeURIComponent(profileId)}`,{signal}),
 confirm:(draft:AssistantDraft)=>apiRequest<AssistantDraft>(`/api/v1/action-confirmations/${draft.id}/confirm`,{method:'POST',body:{expectedVersion:draft.version,contentHash:draft.contentHash}}),
 reject:(draft:AssistantDraft)=>apiRequest<AssistantDraft>(`/api/v1/action-confirmations/${draft.id}/reject`,{method:'POST',body:{expectedVersion:draft.version,contentHash:draft.contentHash}}),
 undo:(draft:AssistantDraft)=>apiRequest<AssistantDraft>(`/api/v1/action-executions/${draft.id}/undo`,{method:'POST',body:{expectedVersion:draft.version}}),
 undoGroup:(conversationId:string,drafts:AssistantDraft[])=>apiRequest<{items:AssistantDraft[]}>('/api/v1/assistant/actions/undo-group',{method:'POST',body:{conversationId,executions:drafts.map(d=>({executionId:d.id,expectedVersion:d.version}))}}),
 batch:(conversationId:string,drafts:AssistantDraft[])=>apiRequest<AssistantToolResult>(`${prefix}/tools/actions.batch_draft/invoke`,{method:'POST',body:{conversationId,turnId:drafts[0]?.turnId??null,profileId:drafts[0]?.profileId??'default',arguments:{draftIds:drafts.map(d=>d.id)}}}),
 notices:(signal?:AbortSignal)=>apiRequest<{items:{id:string;title:string;triggerAt:string}[];schedules:{id:string;title:string;state:string;version:number;nextAt:string|null}[]}>(`${prefix}/notices`,{signal}),
 acknowledge:(id:string,signal?:AbortSignal)=>apiRequest(`${prefix}/notices/${id}/acknowledge`,{method:'POST',body:{},signal}),
 cancelSchedule:(id:string,expectedVersion:number,signal?:AbortSignal)=>apiRequest(`${prefix}/recurring-reminders/${id}`,{method:'DELETE',body:{expectedVersion},signal}),
 async events(id:string,after:number,signal:AbortSignal,onEvent:(value:AssistantEvent)=>void){
  const response=await apiRequest<Response>(`${prefix}/turns/${id}/events?after=${after}`,{stream:true,headers:{Accept:'text/event-stream'},signal});
  if(!response.body)throw new Error('事件连接不可用');const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
  try {
   for (;;) {
    const {done,value}=await reader.read();if(done)break;
    buffer+=decoder.decode(value,{stream:true});
    let boundary:RegExpExecArray|null;
    while ((boundary=/\r?\n\r?\n/.exec(buffer))) {
     const block=buffer.slice(0,boundary.index);buffer=buffer.slice(boundary.index+boundary[0].length);
     if(block.length>256000)throw new Error('事件内容超过读取上限');
     const data=block.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
     if(data){const event=JSON.parse(data) as AssistantEvent;if(!event||!Number.isSafeInteger(event.seq)||typeof event.type!=='string'||!event.data||typeof event.data!=='object')throw new Error('事件数据格式不正确');onEvent(event);}
    }
    if(buffer.length>256000)throw new Error('事件内容超过读取上限');
   }
  } finally {try{await reader.cancel();}catch{/* The connection may already be closed. */}reader.releaseLock();}
 },
};

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { AssistantConversation, AssistantConversationDetail, AssistantDraft, AssistantProfile, AssistantTurn } from '@orulink/shared';
import { assistantModelDirectory } from '@orulink/shared';
import { assistantApi } from './api';
import { notifyChanged } from './ui';
import { useDataRefresh } from '@/lib/useDataRefresh';

const messageOf=(cause:unknown)=>cause instanceof Error?cause.message:'操作未完成，请重试';
export function useAssistant(userId:string){
 const requestedConversation=new URLSearchParams(useLocation().search).get('conversation');
 const [profiles,setProfiles]=useState<AssistantProfile[]>([]),[profileId,setProfileId]=useState('default');
 const [modelId,setModelId]=useState('');
 const [conversations,setConversations]=useState<AssistantConversation[]>([]),[selected,setSelected]=useState<string|null>(null),[detail,setDetail]=useState<AssistantConversationDetail|null>(null);
 const [text,setText]=useState(''),[stream,setStream]=useState({turnId:'',text:''}),[connection,setConnection]=useState('');
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
 const selectedRef=useRef(selected),alive=useRef(true),revision=useRef(0),draftTexts=useRef(new Map<string,string>()),retry=useRef<{signature:string;key:string}|null>(null);
 const operationLock=useRef(false),lifetime=useRef(new AbortController()),listRevision=useRef(0),profileRevision=useRef(0);
 selectedRef.current=selected;
 useEffect(()=>{alive.current=true;lifetime.current=new AbortController();return()=>{alive.current=false;lifetime.current.abort();};},[]);
 const startOperation=()=>{if(operationLock.current||!alive.current)return false;operationLock.current=true;setBusy(true);setError('');return true;};
 const finishOperation=()=>{operationLock.current=false;if(alive.current)setBusy(false);};
 const refresh=useCallback(async()=>{const id=selectedRef.current,rev=++revision.current;if(!id)return;const value=await assistantApi.detail(id,lifetime.current.signal);if(alive.current&&selectedRef.current===id&&rev===revision.current){if(value.conversation.deletedAt||value.conversation.archived){selectedRef.current=null;setSelected(null);setDetail(null);return;}setDetail(value);return value;}},[]);
 const refreshLists=useCallback(async()=>{const rev=++listRevision.current,list=await assistantApi.conversations(lifetime.current.signal);if(alive.current&&rev===listRevision.current)setConversations(list.items);},[]);
 const refreshProfiles=useCallback(async()=>{const rev=++profileRevision.current,list=await assistantApi.profiles(lifetime.current.signal);if(alive.current&&rev===profileRevision.current){setProfiles(list.items);setProfileId(old=>list.items.some(p=>p.id===old)?old:list.items.find(p=>p.configured)?.id??'default');}},[]);
 useEffect(()=>{
  const c=new AbortController();void Promise.all([assistantApi.profiles(c.signal),assistantApi.conversations(c.signal)]).then(([p,list])=>{
   if(c.signal.aborted)return;setProfiles(p.items);setConversations(list.items);
   let remembered:string|null=null,rememberedProfile:string|null=null;try{remembered=localStorage.getItem(`orulink:assistant:${userId}:conversation`);rememberedProfile=localStorage.getItem(`orulink:assistant:${userId}:profile`);}catch{/* Preferences are optional. */}
   const requested=new URLSearchParams(window.location.search).get('conversation');
   setSelected(list.items.find(v=>v.id===requested)?.id??list.items.find(v=>v.id===remembered)?.id??list.items[0]?.id??null);setProfileId(p.items.find(v=>v.id===rememberedProfile)?.id??p.items.find(v=>v.configured)?.id??'default');
  }).catch(e=>{if(!c.signal.aborted)setError(messageOf(e));}).finally(()=>{if(!c.signal.aborted)setLoading(false);});return()=>c.abort();
 },[userId]);
 useEffect(()=>{if(loading||!profiles.some(p=>p.id===profileId))return;try{localStorage.setItem(`orulink:assistant:${userId}:profile`,profileId);}catch{/* Store the selected ID only; credentials remain on the server. */}},[userId,profileId,profiles,loading]);
 useEffect(()=>{
  setDetail(null);setStream({turnId:'',text:''});setConnection('');setError('');
  try{if(selected)localStorage.setItem(`orulink:assistant:${userId}:conversation`,selected);else localStorage.removeItem(`orulink:assistant:${userId}:conversation`);}catch{/* IDs only, no private messages or keys. */}
  if(!selected)return;const c=new AbortController(),rev=++revision.current;void assistantApi.detail(selected,c.signal).then(v=>{if(!c.signal.aborted&&rev===revision.current)setDetail(v);}).catch(e=>{if(!c.signal.aborted)setError(messageOf(e));});return()=>c.abort();
 },[selected,userId]);
 useDataRefresh(userId,()=>{if(!loading&&!operationLock.current)void Promise.all([refresh(),refreshLists(),refreshProfiles()]).catch(()=>{});});
 useEffect(()=>{
  if(loading||!requestedConversation||requestedConversation===selectedRef.current||!/^conversation_[A-Za-z0-9_-]+$/.test(requestedConversation))return;
  const c=new AbortController();void assistantApi.detail(requestedConversation,c.signal).then(value=>{if(c.signal.aborted)return;if(value.conversation.deletedAt||value.conversation.archived){setError('这段对话在归档或回收站中，请在记录管理中恢复后使用。');return;}setConversations(old=>old.some(v=>v.id===value.conversation.id)?old:[value.conversation,...old]);setSelected(value.conversation.id);}).catch(e=>{if(!c.signal.aborted)setError(messageOf(e));});return()=>c.abort();
 },[requestedConversation,loading,userId]);
 const profile=profiles.find(v=>v.id===profileId)??profiles[0];
 useEffect(()=>{if(!profile)return;let remembered='';try{remembered=localStorage.getItem(`orulink:assistant:${userId}:model:${profile.id}`)??'';}catch{}setModelId([profile.model,...(profile.modelIds??[])].includes(remembered)?remembered:profile.model);},[userId,profile?.id,profile?.version]);
 const modelOptions=useMemo(()=>assistantModelDirectory(profiles),[profiles]);
 const selectBoundModel=(value:string)=>{const entry=modelOptions.find(model=>model.value===value);if(!entry)return;setProfileId(entry.profileId);setModelId(entry.model);try{localStorage.setItem(`orulink:assistant:${userId}:model:${entry.profileId}`,entry.model);}catch{}};
 const active=detail?.turns.find(t=>t.state==='planning'||t.state==='queued');
 const awaiting=detail?.turns.find(t=>t.state==='awaiting_confirmation'&&detail.drafts.some(d=>d.turnId===t.id&&['pending','executing'].includes(d.state)));
 const activeId=active?.id;
 useEffect(()=>{
  if(!activeId){setConnection('');return;}const conversationId=selectedRef.current,c=new AbortController();let reconnects=0,after=0,buffer='',timer:ReturnType<typeof setTimeout>|undefined,frame:number|undefined,refreshTimer:ReturnType<typeof setTimeout>|undefined;
  const queueRefresh=()=>{if(refreshTimer)return;refreshTimer=setTimeout(()=>{refreshTimer=undefined;if(!c.signal.aborted)void refresh().catch(()=>{});},120);};
  setStream({turnId:activeId,text:''});setConnection('');
  const recover=()=>{if(c.signal.aborted||selectedRef.current!==conversationId)return;setConnection('连接中断，正在恢复…');timer=setTimeout(()=>void observe(),Math.min(8000,1000*2**Math.min(reconnects++,3)));};
  const observe=async()=>{
   try{await assistantApi.events(activeId,after,c.signal,event=>{
    if(c.signal.aborted||selectedRef.current!==conversationId||event.seq<=after)return;after=event.seq;reconnects=0;
    if(event.type==='message.delta'){buffer+=String(event.data.text??'');if(frame===undefined)frame=requestAnimationFrame(()=>{frame=undefined;if(!c.signal.aborted)setStream({turnId:activeId,text:buffer});});}
    if(['tool.started','tool.completed','draft.ready','action.committed','action.undone','turn.routed','work.updated'].includes(event.type))queueRefresh();
    if(event.type==='turn.failed')setError(String(event.data.message??'助手运行未完成'));
    if(event.type==='action.committed'||event.type==='action.undone')notifyChanged(userId);
   });}
   catch{/* Both a network error and an early clean EOF require checking persisted state. */}
   if(c.signal.aborted||selectedRef.current!==conversationId)return;
   try{
    const latest=await refresh(),turn=latest?.turns.find(t=>t.id===activeId);
    if(c.signal.aborted||selectedRef.current!==conversationId)return;
    if(!turn||turn.state==='queued'||turn.state==='planning')recover();
    else{setConnection('');void refreshLists().catch(()=>{});}
   }catch{recover();}
  };void observe();return()=>{c.abort();if(timer)clearTimeout(timer);if(refreshTimer)clearTimeout(refreshTimer);if(frame!==undefined)cancelAnimationFrame(frame);};
 },[activeId,refresh,refreshLists,userId]);
 useEffect(()=>{const dates=detail?.drafts.filter(d=>d.state==='pending').map(d=>Date.parse(d.expiresAt))??[];if(!dates.length)return;const t=setTimeout(()=>void refresh().catch(()=>{}),Math.max(100,Math.min(...dates)-Date.now()+100));return()=>clearTimeout(t);},[detail?.drafts,refresh]);
 const selectConversation=(id:string|null)=>{draftTexts.current.set(selectedRef.current??'new',text);setText(draftTexts.current.get(id??'new')??'');selectedRef.current=id;setSelected(id);};
 const create=async()=>{if(!startOperation())return;try{const conv=await assistantApi.createConversation(lifetime.current.signal);if(alive.current){setConversations(v=>[conv,...v]);selectConversation(conv.id);}}catch(e){if(alive.current)setError(messageOf(e));}finally{finishOperation();}};
 const send=async()=>{
  if(!text.trim()||loading||operationLock.current||active||!profile?.configured)return;
  if(!startOperation())return;const currentText=text.trim(),signature=JSON.stringify({conversationId:selectedRef.current,text:currentText,profileId,model:modelId||profile.model,routingMode:'auto'});
  const request=retry.current?.signature===signature?retry.current:{signature,key:`msg:${crypto.randomUUID()}`};retry.current=request;
  try{let id=selectedRef.current;if(!id){const conv=await assistantApi.createConversation(lifetime.current.signal);if(!alive.current)return;id=conv.id;selectedRef.current=id;setSelected(id);setConversations(old=>[conv,...old]);retry.current={...request,signature:JSON.stringify({conversationId:id,text:currentText,profileId,model:modelId||profile.model,routingMode:'auto'})};}
   const value=await assistantApi.send(id,currentText,request.key,profileId,lifetime.current.signal,modelId||profile.model);if(!alive.current)return;
   setText('');draftTexts.current.delete(id);retry.current=null;setStream({turnId:value.id,text:''});await refresh();void refreshLists().catch(()=>{});
  }catch(e){if(alive.current)setError(messageOf(e));}finally{finishOperation();}
 };
 const mutate=async(action:()=>Promise<unknown>)=>{if(!startOperation())return;try{await action();if(alive.current){await refresh();await refreshLists();}}catch(e){if(alive.current){setError(messageOf(e));void refresh().catch(()=>{});}}finally{finishOperation();}};
 const operate=(draft:AssistantDraft,action:'confirm'|'reject'|'undo')=>mutate(async()=>{const value=await assistantApi[action](draft);if(value.state==='succeeded'||value.state==='undone')notifyChanged(userId);});
 const undoGroup=(drafts:AssistantDraft[])=>selectedRef.current?mutate(async()=>{await assistantApi.undoGroup(selectedRef.current!,drafts);notifyChanged(userId);}):Promise.resolve();
 const stop=()=>{const t=active??awaiting;if(t)return mutate(()=>assistantApi.cancel(t.id));return Promise.resolve();};
 const archive=(conv:AssistantConversation)=>mutate(async()=>{await assistantApi.archive(conv);if(alive.current&&selectedRef.current===conv.id)selectConversation(null);});
 const rename=(conv:AssistantConversation,title:string)=>mutate(()=>assistantApi.rename(conv,title));
 const conversationChanged=(value:AssistantConversation)=>{if(alive.current){if(value.deletedAt&&selectedRef.current===value.id)selectConversation(null);void refreshLists().catch(e=>setError(messageOf(e)));}};
 const historyChanged=(ids:string[])=>{if(alive.current){if(selectedRef.current&&ids.includes(selectedRef.current))selectConversation(null);void refreshLists().catch(e=>setError(messageOf(e)));}};
 const batch=(drafts:AssistantDraft[])=>selectedRef.current?mutate(()=>assistantApi.batch(selectedRef.current!,drafts)):Promise.resolve();
 const saved=(value:AssistantProfile)=>{profileRevision.current++;setProfiles(old=>old.some(v=>v.id===value.id)?old.map(v=>v.id===value.id?value:v):[...old,value]);setProfileId(value.id);setModelId(value.model);try{localStorage.setItem(`orulink:assistant:${userId}:model:${value.id}`,value.model);}catch{}setError('');void refresh().catch(()=>{});};
 const retryTurn=(turn:AssistantTurn)=>{const message=detail?.messages.find(m=>m.turnId===turn.id&&m.role==='user');if(message){setText(message.text);const id=turn.profileId??'default',target=profiles.find(p=>p.id===id);setProfileId(id);if(turn.model&&target&&[target.model,...(target.modelIds??[])].includes(turn.model)){setModelId(turn.model);try{localStorage.setItem(`orulink:assistant:${userId}:model:${id}`,turn.model);}catch{}}}};
 return {profiles,profile,profileId,setProfileId,modelId,modelOptions,selectBoundModel,refreshProfiles,conversations,selected,selectConversation,detail,text,setText,stream,connection,error,setError,busy,loading,active,awaiting,create,send,operate,undoGroup,stop,archive,rename,conversationChanged,historyChanged,batch,saved,retryTurn};
}

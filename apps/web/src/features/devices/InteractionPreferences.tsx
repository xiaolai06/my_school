import {useEffect,useRef,useState} from 'react';
import type {AssistantProfile} from '@orulink/shared';
import {assistantApi} from '@/features/assistant/api';
import styles from './RobotVoice.module.css';
import {readInteractionPreference,writeInteractionPreference,type InteractionPreference} from './interactionPreference';

export function InteractionPreferences({profileId,disabled}:{profileId:string;disabled:boolean}) {
  const [profile,setProfile]=useState<AssistantProfile|null>(null);
  const [preference,setPreference]=useState<InteractionPreference>({alias:'',replyLength:'natural'});
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const life=useRef(new AbortController()),lock=useRef(false);
  useEffect(()=>{const controller=new AbortController();life.current=controller;setProfile(null);setError('');setNotice('');setBusy(false);lock.current=false;
    assistantApi.profiles(controller.signal).then(({items})=>{controller.signal.throwIfAborted();const found=items.find(v=>v.id===profileId);if(!found)throw new Error('当前助手配置尚未建立，请先在 AI 助手中保存配置。');setProfile(found);setPreference(readInteractionPreference(found.instructions));}).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'偏好读取失败');});
    return()=>controller.abort();
  },[profileId]);
  const save=async()=>{if(!profile||disabled||lock.current)return;const controller=life.current;lock.current=true;setBusy(true);setError('');setNotice('');
    try {const {id,version,hasApiKey,configured,...fields}=profile;void hasApiKey;void configured;
      const next=await assistantApi.saveProfile(id,{...fields,expectedVersion:version,instructions:writeInteractionPreference(profile.instructions,preference)},controller.signal);
      controller.signal.throwIfAborted();setProfile(next);setNotice('偏好已保存，下一轮对话生效。');
    }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'保存失败，请重新读取配置后重试。');}
    finally{if(life.current===controller){lock.current=false;setBusy(false);}}
  };
  const reload=async()=>{if(disabled||lock.current)return;const controller=life.current;lock.current=true;setBusy(true);setError('');
    try{const {items}=await assistantApi.profiles(controller.signal);controller.signal.throwIfAborted();const found=items.find(v=>v.id===profileId);if(!found)throw new Error('当前助手配置不可用，请在 AI 助手中检查。');setProfile(found);setNotice('已读取最新配置并保留输入，可再次保存。');}
    catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'读取未完成，请检查连接。');}
    finally{if(life.current===controller){lock.current=false;setBusy(false);}}
  };
  return <section className={styles.modeNote} aria-label="互动偏好"><strong>互动偏好</strong><p>当前助手：{profile?.name??'正在读取'}。称呼与回答长度会用于网页和机器人对话。</p><div className={styles.fields}><label className={styles.field}>希望怎么称呼你<input maxLength={32} value={preference.alias} disabled={disabled||busy||!profile} onChange={e=>{setNotice('');setPreference(v=>({...v,alias:e.target.value}));}} placeholder="留空：自然称呼，不反复询问"/></label><label className={styles.field}>回答长度<select value={preference.replyLength} disabled={disabled||busy||!profile} onChange={e=>{setNotice('');setPreference(v=>({...v,replyLength:e.target.value as InteractionPreference['replyLength']}));}}><option value="brief">简短直接</option><option value="natural">根据问题自然回答</option><option value="detailed">详细说明</option></select></label></div><small>回答语速、等待提示和表情变化在下方设置；偏好不会自动开启麦克风。</small><p><button type="button" disabled={disabled||busy||!profile} onClick={()=>void save()}>{busy?'正在处理…':'保存称呼与回答偏好'}</button> <button type="button" disabled={disabled||busy} onClick={()=>void reload()}>重新读取配置</button></p>{notice?<p role="status">{notice}</p>:null}{error?<p className={styles.error} role="alert">{error}</p>:null}</section>;
}

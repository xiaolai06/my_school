import { useEffect, useRef, useState } from 'react';
import { ASSISTANT_COMMANDS, ASSISTANT_COMMAND_GROUPS } from '@orulink/shared';
import { IconClose } from '@/components/Icons';
import { lockBodyScroll } from '@/lib/scrollLock';
import styles from './AssistantShortcuts.module.css';

export function AssistantShortcuts({onClose,onChoose}:{onClose:()=>void;onChoose:(text:string)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null),[query,setQuery]=useState('');
  useEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    dialog.current?.showModal();const unlock=lockBodyScroll();
    return()=>{dialog.current?.close();unlock();if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  const commands=ASSISTANT_COMMANDS.filter(command=>`${command.title} ${command.description} ${command.id} ${command.aliases.join(' ')}`.toLowerCase().includes(query.trim().toLowerCase().replace(/^\//,'')));
  return <dialog ref={dialog} data-module-dialog className={styles.dialog} aria-labelledby="assistant-shortcuts-title" onCancel={onClose} onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    <header className={styles.header}><div><h2 id="assistant-shortcuts-title">常用指令</h2><p>选一项填入输入框，补充要求后发送。</p></div><button type="button" onClick={onClose} aria-label="关闭常用指令"><IconClose size={20}/></button></header>
    <div className={styles.search}><label htmlFor="assistant-shortcut-search" className="sr-only">搜索常用指令</label><input id="assistant-shortcut-search" autoFocus value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索消息、安排、记账、写作…"/><p>也可以直接输入 <code>/brief</code> 或 <code>/日程 明晚八点散步半小时</code></p></div>
    <div className={styles.body}>{ASSISTANT_COMMAND_GROUPS.map(group=>{const items=commands.filter(command=>command.group===group);return items.length?<section key={group} aria-label={group}><h3>{group}</h3><div className={styles.grid}>{items.map(command=><button type="button" key={command.id} onClick={()=>onChoose(command.prompt)}><div><strong>{command.title}</strong><code>/{command.id}</code></div><span>{command.description}</span></button>)}</div></section>:null;})}{!commands.length?<p role="status">没有匹配的指令，可以换个关键词，或直接向助手说明需求。</p>:null}</div>
    <footer className={styles.footer}>个人记录保存后可修改、撤销；组织、共享和发布操作仍需核对确认。消息来源以已接入的模块为准。</footer>
  </dialog>;
}

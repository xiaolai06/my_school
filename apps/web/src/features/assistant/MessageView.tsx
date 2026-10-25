import { useState } from 'react';
import { Link } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AssistantDraft, AssistantMessage, AssistantTurn } from '@orulink/shared';
import { IconCheck, IconChevronDown } from '@/components/Icons';
import { Glyph,MODULE_LABELS,formatDate } from './ui';
import styles from './AssistantPage.module.css';

export function Markdown({text}:{text:string}){return <div className={styles.markdown}><ReactMarkdown remarkPlugins={[remarkGfm]} components={{table:({children})=><div className={styles.tableScroll}><table>{children}</table></div>,a:({href,children})=>href?.startsWith('/app')?<Link to={href}>{children}</Link>:<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>}}>{text}</ReactMarkdown></div>;}
export function ToolActivity({turn,live=false}:{turn:AssistantTurn;live?:boolean}){
 const activity=turn.toolActivity??[];
 return <details className={styles.toolActivity}><summary><span className={live?styles.runningDot:styles.completeDot}/><span>{live?(activity.at(-1)?.status==='running'?'正在处理你的请求':'正在理解与整理'):activity.length?'查看处理过程':'回答已完成'}</span>{turn.activeModules?.filter(v=>v!=='summary').map(v=><small key={v}>{MODULE_LABELS[v]}</small>)}<IconChevronDown size={14}/></summary><div className={styles.activityBody}>{activity.length?activity.map((t,i)=><div key={i}><span>{t.status==='running'?'◌':t.status==='failed'?'!':'✓'}</span><strong>{t.name.startsWith('tools.')?'加载相关能力':`${MODULE_LABELS[t.name.split('.')[0] as keyof typeof MODULE_LABELS]??'协调'} · ${t.name.includes('draft')?'生成操作草稿':/\.(create|update|start|complete|cancel|restore|change|undo|undo_group)$/.test(t.name)?'保存或调整记录':'读取信息'}`}</strong>{t.durationMs!==undefined?<small>{t.durationMs} ms</small>:null}</div>):<p>正在根据问题选择相关模块。</p>}<p>{turn.profileName??'默认模型'} · {turn.model??'自定义模型'}{turn.durationMs!==undefined?` · ${(turn.durationMs/1000).toFixed(1)} 秒`:''}{turn.firstTokenMs!=null?` · 首段 ${(turn.firstTokenMs/1000).toFixed(1)} 秒`:''}</p><p>{turn.loadedToolCount!==undefined?`初始 ${turn.loadedToolCount} 个工具`:''}{turn.historyCharacters!==undefined?` · 历史与问题 ${turn.historyCharacters} 字符`:''}{turn.usage?` · ${turn.usage.totalTokens.toLocaleString()} tokens（服务返回）`:''}</p></div></details>;
}
export function WorkPlan({turn}:{turn?:AssistantTurn}){
 if(!turn?.plan?.length)return null;
 const states={pending:'待处理',running:'处理中',complete:'已完成',awaiting_confirmation:'待确认保存',failed:'需要处理',cancelled:'已停止'};
 return <section className={styles.workPlan} aria-label="本轮事项执行计划"><strong>这次为你处理的事项</strong><ol>{turn.plan.map((step,index)=><li key={step.id} data-state={step.state}><span>{step.state==='complete'?'✓':index+1}</span><div>{step.title}{step.error?<small>{step.error}</small>:null}</div><em>{states[step.state]}</em></li>)}</ol></section>;
}
export function MessageView({message,turn,drafts,busy,onAction,onBatch,onUndoGroup,onRetry,onFollowUp}:{message:AssistantMessage;turn?:AssistantTurn;drafts:AssistantDraft[];busy:boolean;onAction:(d:AssistantDraft,a:'confirm'|'reject'|'undo')=>void;onBatch:(d:AssistantDraft[])=>void;onUndoGroup?:(d:AssistantDraft[])=>void;onRetry:(t:AssistantTurn)=>void;onFollowUp?:(text:string)=>void}){
 const [copied,setCopied]=useState(false),[copyError,setCopyError]=useState(false);
 const copy=async()=>{try{await navigator.clipboard.writeText(message.text);setCopied(true);setCopyError(false);}catch{setCopyError(true);}};
 if(message.role==='system')return <div className={styles.systemReceipt}><IconCheck size={15}/>{message.text}</div>;
 const reversible=drafts.filter(d=>d.state==='succeeded'&&d.undo?.available),unique=new Set(reversible.map(d=>(d.result as {id?:string})?.id));
 const user=message.role==='user',pending=drafts.filter(d=>d.state==='pending'&&d.effects==='database'&&d.toolName!=='actions.batch_draft');
 return <article className={`${styles.message} ${user?styles.userMessage:''}`}>
 {!user?<div className={styles.messageIdentity}><Glyph kind="spark" size={22}/><strong>{turn?.agentName??'拾光助手'}</strong><small>{turn?.profileName??''}</small></div>:null}
 {user?<div className={styles.userBubble}>{message.text}</div>:<div className={styles.assistantBody}>{turn?<ToolActivity turn={turn}/>:null}<WorkPlan turn={turn}/>{turn?.toolActivity?.filter(v=>v.feedback).map((v,i)=><section key={i} className={styles.draftCard} aria-label="设备操作反馈"><strong>{v.feedback!.label}</strong><p>{v.feedback!.detail}</p><small>操作当时的状态 · {formatDate(v.feedback!.observedAt)}</small><p><Link to={v.feedback!.url}>查看最新播放状态 →</Link></p></section>)}<Markdown text={message.text}/>{message.sourceRefs.length?<div className={styles.sources}><span>来自</span>{message.sourceRefs.map((ref,i)=><Link key={`${ref.resourceId}:${i}`} to={ref.url}>{ref.title||'查看记录'} ↗</Link>)}</div>:null}
 {drafts.map(d=><DraftCard key={d.id} draft={d} busy={busy} onAction={a=>onAction(d,a)} onFollowUp={onFollowUp}/>)}{onUndoGroup&&reversible.length>1&&reversible.length<=10&&unique.size===reversible.length?<button className={styles.batchButton} disabled={busy} onClick={()=>onUndoGroup(reversible)}>撤销这 {reversible.length} 项保存</button>:null}{pending.length>1&&!drafts.some(d=>d.toolName==='actions.batch_draft'&&d.state==='pending')?<button className={styles.batchButton} disabled={busy} onClick={()=>onBatch(pending)}>合并核对这 {pending.length} 项操作</button>:null}</div>}
 <footer className={styles.messageFooter}><time dateTime={message.createdAt}>{formatDate(message.createdAt)}</time><button className={styles.iconButton} onClick={()=>void copy()} aria-label={copied?'已复制回答':`复制${user?'消息':'回答'}`} title={copied?'已复制':'复制'}>{copied?<IconCheck size={14}/>:<Glyph kind="copy" size={14}/>}</button>{copyError?<small role="status">无法复制，请选择文本</small>:null}{user&&turn?.state==='failed'?<button onClick={()=>onRetry(turn)}>重新编辑</button>:null}</footer>
 </article>;
}
const stateLabels:Record<AssistantDraft['state'],string>={undone:'已撤销',pending:'等待核对',executing:'正在提交',succeeded:'已保存',failed:'未提交',rejected:'已放弃',expired:'已过期',unknown:'结果待核对'};
export function DraftCard({draft,busy,onAction,onFollowUp}:{draft:AssistantDraft;busy:boolean;onAction:(a:'confirm'|'reject'|'undo')=>void;onFollowUp?:(text:string)=>void}){
 const pending=draft.state==='pending',isDelete=/delete|leave|transfer/.test(draft.toolName);
 const value=draft.state==='undone'?draft.undo?.result:draft.state==='succeeded'?draft.result:draft.proposed;
 const saved=draft.state==='succeeded',device=draft.effects==='device',deleted=draft.receipt?.status==='deleted'||saved&&/\.delete_/.test(draft.toolName);
 const label=draft.state==='undone'?'已撤销':saved&&device?'已提交':saved&&deleted?'已删除':stateLabels[draft.state];
 const record=draft.result as Record<string,unknown>|null;
 const title=String(record?.title??record?.name??draft.target?.title??'记录');
 const recordId=typeof record?.id==='string'?record.id:draft.target?.resourceId;
 const recordHint=`${title}${recordId?`（ID：${recordId}）`:''}`;
 const module=draft.toolName.split('.')[0] as keyof typeof MODULE_LABELS;
 const help=draft.receipt?.message??(device?'提交后请核对设备的实际执行回执。':saved?'业务服务已返回保存回执。':pending?'核对后才会写入正式记录。':draft.state==='unknown'?'结果需要核对，系统不会自动重复执行。':draft.state==='expired'?'请重新查询并生成草稿。':'这张草稿已结束。');
 return <section className={`${styles.draftCard} ${saved?styles.savedDraft:''}`} data-assistant-draft-id={draft.id} aria-label="操作结果与回执">
  <header><span className={styles.draftIcon}>{saved?<IconCheck size={18}/>:<Glyph kind="chat" size={18}/>}</span><strong>{draft.toolName==='actions.batch_draft'?'一组关联操作':draft.title.replace(/的操作草稿.*/,'')}</strong><span className={styles.draftState}>{label}</span></header>
  <p className={styles.help}>{help}</p>
  {draft.target?<div className={styles.draftTarget}><span>操作对象</span><Link to={draft.target.url}>{draft.target.title} ↗</Link></div>:null}
  {saved&&draft.receipt?.sourceRefs.length?<div className={styles.sources}><span>保存后的记录</span>{draft.receipt.sourceRefs.map(ref=><Link key={`${ref.module}:${ref.resourceId}`} to={ref.url}>{ref.title||'查看记录'} ↗</Link>)}</div>:null}
  {saved&&draft.toolName.startsWith('focus.')&&record?<div className={styles.recordActions}><strong>{record.state==='paused'?'计时已暂停':record.state==='running'?'计时进行中':record.state==='finished'?'这轮计时已结束':'专注设置已更新'}</strong>{typeof record.durationMinutes==='number'&&typeof record.elapsedSeconds==='number'?<p>{record.state==='finished'?`本轮累计 ${Math.floor(record.elapsedSeconds/60)} 分钟`:`操作当时剩余 ${Math.ceil(Math.max(0,record.durationMinutes*60-record.elapsedSeconds)/60)} 分钟`}</p>:null}<Link to="/app/campus?tab=study">查看当前计时与监听</Link>{record.state==='paused'&&onFollowUp?<button type="button" disabled={busy} onClick={()=>onFollowUp(`请查询当前专注，如果仍是刚才暂停的这一轮${recordId?'（ID：'+recordId+'）':''}，帮我继续计时。`)}>继续这轮专注</button>:null}</div>:null}
  <ValueList value={compactPreview(value,draft.before!==null)}/>
  <details><summary>查看完整{saved||draft.state==='undone'?'操作回执':'待确认内容'}</summary><ValueList value={value}/>{saved&&draft.receipt?<p className={styles.help}>{draft.receipt.verification==='read_back'?'已核对保存后的最新版本':'由业务服务返回执行结果'} · {formatDate(draft.receipt.observedAt)}</p>:null}</details>
  {draft.before&&pending?<details><summary>查看修改前的记录</summary><ValueList value={draft.before}/></details>:null}
  {saved&&onFollowUp?<div className={styles.recordActions}>
   {device?<button type="button" disabled={busy} onClick={()=>onFollowUp(`查询刚才提交的设备命令${recordId?`（ID：${recordId}）`:''}的实际执行状态和回执。`)}>查看命令执行状态</button>:deleted?<button type="button" disabled={busy} onClick={()=>onFollowUp(`查询${MODULE_LABELS[module]??'相关模块'}的当前列表，确认刚才删除${recordHint}后的内容。`)}>查看当前列表</button>:<>
    <button type="button" disabled={busy} onClick={()=>onFollowUp(draft.toolName==='actions.batch_draft'?'查询刚才这组操作保存后的全部记录，逐项核对最新内容。':`查询刚才保存的${recordHint}的最新内容。`)}>查询最新记录</button>
    <button type="button" disabled={busy} onClick={()=>onFollowUp(draft.toolName==='actions.batch_draft'?'帮我继续修改刚才这组记录中的一项，':`帮我修改刚才保存的${recordHint}，`)}>继续修改</button>{draft.toolName.startsWith('reminders.')?<button type="button" disabled={busy} onClick={()=>onFollowUp(`把刚才保存的提醒${recordHint}改到`)}>修改提醒时间</button>:null}
   </>}
  </div>:pending&&onFollowUp?<div className={styles.recordActions}><button type="button" disabled={busy} onClick={()=>onFollowUp('请修改刚才尚未确认的草稿，')}>补充或修改草稿</button></div>:null}
  {draft.error?<p className={styles.error}>{draft.error}</p>:null}
  {saved&&draft.undo?.available?<footer><small>后续修改或播报中可能阻止撤销，已播放声音保留历史。</small><button type="button" disabled={busy} onClick={()=>onAction('undo')}>撤销这次操作</button></footer>:null}
  {pending||draft.state==='expired'?<footer><small>{pending?`有效至 ${formatDate(draft.expiresAt)}`:'草稿已过期'}</small><div><button disabled={busy} onClick={()=>onAction('reject')}>放弃</button>{pending?<button className={isDelete?styles.danger:styles.primary} disabled={busy||(draft.dependencies.length>0&&draft.toolName!=='actions.batch_draft')} onClick={()=>onAction('confirm')}>{isDelete?'确认删除':draft.toolName==='actions.batch_draft'?'确认整组':device?'确认提交':'确认保存'}</button>:null}</div></footer>:null}
 </section>;
}
function compactPreview(value:unknown,includeClears:boolean):unknown {
 if(Array.isArray(value))return value.map(v=>compactPreview(v,includeClears));if(!value||typeof value!=='object')return value;
 const record=value as Record<string,unknown>,keys=['title','name','description','content','body','plannedDate','dueAt','startsAt','endsAt','date','journalDate','location','amountMinor','currency','exchangeRate','category','tags','priority','triggerAt','repeat','robotSpeech','robotState','robotMessage','recurrence','durationMinutes','weekdays','time','untilDate','scope','timing','action','delete','restore','type','status','steps'];
 const result=Object.fromEntries(Object.entries(record).filter(([k,v])=>keys.includes(k)&&(includeClears||!(v==null||v===''||Array.isArray(v)&&!v.length))).map(([k,v])=>[k,k==='scope'&&v&&typeof v==='object'&&(v as {kind?:string}).kind==='personal'?'个人':v]));
 return Object.keys(result).length?result:record.content??record.data??record;
}
const fieldLabels:Record<string,string>={state:'执行状态',elapsedSeconds:'已累计秒数',resumedAt:'继续时间',finishedAt:'结束时间',remainingSeconds:'剩余秒数',triggerAt:'提醒时间',repeat:'重复方式',robotSpeech:'机器人播报',robotState:'播报状态',robotMessage:'播报说明',recurrence:'重复规则',title:'名称',name:'名称',description:'说明',content:'正文',body:'正文',plannedDate:'计划日期',dueAt:'截止时间',startsAt:'开始时间',endsAt:'结束时间',date:'日期',journalDate:'记录日期',category:'分类',tags:'标签',location:'地点',amountMinor:'金额（最小货币单位）',currency:'币种',exchangeRate:'折算汇率',note:'备注',status:'状态',timing:'日程时间',time:'时间',type:'类型',kind:'类型',priority:'优先级',delete:'删除记录',restore:'恢复记录',durationMinutes:'分钟',weekdays:'提醒周几',untilDate:'截止日期',id:'记录 ID',version:'版本',fields:'修改字段',channel:'提醒方式',data:'内容',steps:'操作步骤',draftId:'草稿',tool:'操作',dueDate:'截止日期',scope:'范围'};
function ValueList({value,depth=0}:{value:unknown;depth?:number}){
 if(value==null)return <span className={styles.help}>清空 / 未设置</span>;if(typeof value!=='object'){const enums:Record<string,string>={paused:'已暂停',running:'进行中',finished:'已结束',stopped:'已停止',queued:'待执行',completed:'已完成',once:'仅一次',daily:'每天',weekdays:'工作日',weekly:'每周',monthly:'每月',custom:'自定义',disabled:'未启用',delivered:'播放完成',preparing:'准备播报',playing:'正在播报',skipped:'不再播报',pending:'待执行',unknown:'待核对',normal:'普通',low:'低',high:'高',task:'待办',personal:'个人',open:'未开始',done:'已完成',in_progress:'进行中',cancelled:'已取消',manual:'手动',auto:'自动',database:'业务记录'};return <span>{typeof value==='boolean'?(value?'是':'否'):enums[String(value)]??String(value)}</span>;}
 if(depth>5)return <span>请查看完整业务记录</span>;
 if(Array.isArray(value))return <div>{value.map((v,i)=><div className={styles.valueItem} key={i}><ValueList value={v} depth={depth+1}/></div>)}</div>;
 const fields=Object.entries(value).filter(([k,v])=>!['ownerUserId','createdAt','updatedAt','contentHash','expectedVersion','references','toolName'].includes(k)&&v!==undefined);
 return <dl className={styles.values}>{fields.map(([k,v])=><div key={k}><dt>{fieldLabels[k]??k}</dt><dd>{typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(v)?formatDate(v):<ValueList value={v} depth={depth+1}/>}</dd></div>)}</dl>;
}

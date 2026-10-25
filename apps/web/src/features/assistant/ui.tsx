import type { CSSProperties } from 'react';
import type { AssistantModule } from '@orulink/shared';
import { announceBusinessChange } from '@/lib/businessSync';
export const MODULE_LABELS:Record<AssistantModule,string>={summary:'综合协调',courses:'课程',projects:'项目',tasks:'任务',calendar:'日历',organizations:'组织',resources:'资料',journal:'日记',ledger:'账本',devices:'设备',campus:'校园信息',focus:'专注',reminders:'提醒'};
export function Glyph({kind,size=18,style}:{kind:'chat'|'panel'|'copy'|'send'|'stop'|'spark';size?:number;style?:CSSProperties}) {
 const paths={chat:<><path d="M5 4h14v11H9l-4 4z"/></>,panel:<><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></>,copy:<><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></>,send:<><path d="M12 20V4m-6 6 6-6 6 6"/></>,stop:<rect x="6" y="6" width="12" height="12" rx="2"/>,spark:<path d="M12 2c1 6 4 9 10 10-6 1-9 4-10 10C11 16 8 13 2 12c6-1 9-4 10-10z"/>};
 return <svg width={size} height={size} style={style} viewBox="0 0 24 24" aria-hidden="true" fill={kind==='spark'?'currentColor':'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">{paths[kind]}</svg>;
}
export const formatDate=(value:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
export function notifyChanged(userId:string){window.dispatchEvent(new Event('focus'));announceBusinessChange(userId);}

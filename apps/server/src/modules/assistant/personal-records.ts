import * as s from '@orulink/shared';
import type { BusinessToolRegistry,ToolContext } from './tools.js';

export const personalRecordTools:Record<s.PersonalRecordKind,string>={task:'tasks.delete',project:'projects.delete',calendar:'calendar.cancel',journal:'journal.delete',transaction:'ledger.transactions.delete',budget:'ledger.budgets.delete',shop:'ledger.shops.delete'};
const queries:Record<s.PersonalRecordKind,string>={
  task:"SELECT id FROM academic_records WHERE owner_user_id=? AND kind='task' AND deleted_at IS NULL AND json_extract(dto,'$.scope.kind')='personal' ORDER BY created_at DESC,id DESC",
  project:"SELECT id FROM academic_records WHERE owner_user_id=? AND kind='project' AND deleted_at IS NULL AND json_extract(dto,'$.scope.kind')='personal' ORDER BY created_at DESC,id DESC",
  calendar:"SELECT id FROM calendar_events WHERE owner_user_id=? AND json_extract(dto,'$.status')='active' ORDER BY created_at DESC,id DESC",
  journal:'SELECT id FROM journal_entries WHERE owner_id=? AND deleted_at IS NULL ORDER BY updated_at DESC,id DESC',
  transaction:'SELECT id FROM ledger_transactions WHERE owner_id=? ORDER BY occurred_at DESC,id DESC',
  budget:'SELECT id FROM ledger_budgets WHERE owner_id=? ORDER BY created_at DESC,id DESC',
  shop:'SELECT id FROM ledger_shops WHERE owner_id=? ORDER BY created_at DESC,id DESC',
};
const urls:Record<s.PersonalRecordKind,string>={task:'/tasks',project:'/courses?view=projects',calendar:'/calendar',journal:'/journal',transaction:'/ledger?tab=transactions',budget:'/ledger?tab=budgets',shop:'/ledger?tab=shops'};
const localTime=(value:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));
export function personalRecordPage(registry:BusinessToolRegistry,ctx:ToolContext,raw:unknown){
  const {kind,offset,limit}=s.z.object({kind:s.z.enum(s.PERSONAL_RECORD_KINDS).default('task'),offset:s.z.coerce.number().int().min(0).max(100000).default(0),limit:s.z.coerce.number().int().min(1).max(50).default(20)}).strict().parse(raw);
  const rows=registry.db.getDb().prepare(`${queries[kind]} LIMIT ? OFFSET ?`).all(ctx.actor.userId,limit+1,offset) as {id:string}[];
  const tool=registry.get(personalRecordTools[kind]);
  const items:s.AssistantPersonalRecord[]=rows.slice(0,limit).flatMap(row=>{
    const value=kind==='task'||kind==='project'?registry.academic.get<any>(kind,row.id,ctx.actor.userId):kind==='calendar'?registry.calendar.get(row.id,ctx.actor.userId):kind==='journal'?registry.journal.get(ctx.actor.userId,row.id):kind==='transaction'?registry.ledger.getEntry(ctx.actor.userId,row.id):kind==='budget'?registry.ledger.budgets(ctx.actor.userId).find(v=>v.id===row.id)!:registry.ledger.shops(ctx.actor.userId,'2000-01-01','2100-12-31').find(v=>v.id===row.id)!;
    // Shared projects and their child tasks belong in the normal collaboration pages.
    if(tool.directAllowed&&!tool.directAllowed(ctx,{body:{},target:row.id,parent:'',before:value,proposed:{}}))return [];
    const record=value as Record<string,any>;
    const summary=kind==='transaction'?`${record.type==='income'?'收入':'支出'} ${(record.amountMinor/100).toFixed(2)} ${record.currency} · ${record.category} · ${s.ledgerDay(record.occurredAt)}`:kind==='budget'?`预算 ${(record.amountMinor/100).toFixed(2)} CNY · ${record.startDate} 至 ${record.endDate}`:record.dueAt?`截止 ${localTime(record.dueAt)}`:record.journalDate??(record.startsAt?localTime(record.startsAt):record.startDate)??record.description??({open:'待办',in_progress:'进行中',active:'进行中',done:'已完成',cancelled:'已取消',archived:'已归档'} as Record<string,string>)[record.status]??'';
    const parameter={task:'task',project:'project',calendar:'date',journal:'entry',transaction:'entry',budget:'budget',shop:'shop'}[kind];
    const target=kind==='calendar'?(record.startsAt?s.academicLocalParts(record.startsAt,'Asia/Shanghai').date:record.startDate??''):record.id;
    return [{kind,id:record.id,version:record.version,title:record.title??record.name??record.note??'收支记录',summary,url:`${urls[kind]}${urls[kind].includes('?')?'&':'?'}${parameter}=${encodeURIComponent(target)}`}];
  });
  return {items,hasMore:rows.length>limit,nextOffset:rows.length>limit?offset+limit:null};
}

import type { AssistantModule, AssistantPlanStep, AssistantSourceRef } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';
import type { BusinessToolRegistry, ToolContext } from './tools.js';

const getters:Record<string,string>={terms:'terms.get',courses:'courses.get',projects:'projects.get',tasks:'tasks.get',calendar:'calendar.event.get',organizations:'organizations.get',activities:'activities.get',announcements:'announcements.get',resources:'resources.get',achievements:'achievements.get',journal:'journal.get','ledger.transactions':'ledger.transactions.get','ledger.budgets':'ledger.budgets.get',devices:'devices.command.get',campus:'campus.information.get',reminders:'reminders.get'};
const moduleGetter:Partial<Record<AssistantModule,string>>={courses:'courses.get',projects:'projects.get',tasks:'tasks.get',calendar:'calendar.event.get',organizations:'organizations.get',resources:'resources.get',journal:'journal.get',ledger:'ledger.transactions.get',devices:'devices.command.get',campus:'campus.information.get'};
export function readToolFor(name:string):string|undefined{const prefix=Object.keys(getters).sort((a,b)=>b.length-a.length).find(prefix=>name===prefix||name.startsWith(prefix+'.'));return prefix?getters[prefix]:undefined;}
/** Hints are refreshed through the same authorized service as ordinary tool reads. */
export async function refreshRecord(registry:BusinessToolRegistry,ctx:ToolContext,ref:AssistantSourceRef){
 const name=ref.readTool??moduleGetter[ref.module as AssistantModule];
 if(!name||!ctx.enabledModules.has(ref.module as AssistantModule))return null;
 try{const tool=registry.get(name);registry.authorize(ctx,tool);const record=await tool.read!(ctx,registry.parse(tool,{id:ref.resourceId,...(ref.parentId?{organizationId:ref.parentId}: {})})) as Record<string,unknown>;
  if(record?.id!==ref.resourceId)return null;
  return {ref:{...ref,readTool:name,title:String(record.title??record.name??ref.title),version:typeof record.version==='number'?record.version:null},record};
 }catch{return null;}
}
export function validatePlan(steps:Pick<AssistantPlanStep,'id'|'title'|'module'|'action'|'dependsOn'>[],allowed:Set<AssistantModule>){
 const ids=new Set(steps.map(s=>s.id));if(ids.size!==steps.length)throw new ApiError('VALIDATION_FAILED',{message:'计划步骤编号不能重复'});
 const visited=new Set<string>(),active=new Set<string>();
 const visit=(id:string)=>{if(active.has(id))throw new ApiError('VALIDATION_FAILED',{message:'计划步骤依赖不能成环'});if(visited.has(id))return;const step=steps.find(s=>s.id===id);if(!step)throw new ApiError('VALIDATION_FAILED',{message:'计划引用了不存在的步骤'});if(!allowed.has(step.module))throw new ApiError('FORBIDDEN',{message:'计划包含尚未授权的模块'});active.add(id);step.dependsOn.forEach(visit);active.delete(id);visited.add(id);};
 steps.forEach(s=>visit(s.id));return steps.map(s=>({...s,state:'pending' as const}));
}
export function matchesQuery(record:Record<string,unknown>,query:string){
 const normalize=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/高数/g,'高等数学').replace(/\s+/g,' ').trim();
 const haystack=normalize(['title','name','description','content','body','summary','note','category','teacherNote','location','tags'].map(key=>Array.isArray(record[key])?(record[key] as unknown[]).join(' '):String(record[key]??'')).join(' '));
 const needle=normalize(query);return haystack.includes(needle)||needle.split(/[\s，、,]+/).filter(Boolean).every(word=>haystack.includes(word));
}

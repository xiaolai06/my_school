import type { DatabaseAccess } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';

interface LinkedRow {table:'task_reminders'|'campus_records';id:string;version:number;dto:string;due_anchor?:string|null;}
const tables=['task_reminders','campus_records'] as const;
export function taskReminderSnapshot(db:DatabaseAccess,user:string,taskId:string):LinkedRow[]{
  const result:LinkedRow[]=[];
  for(const table of tables){
    if(!db.queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name=?",table))continue;
    const rows=table==='task_reminders'?db.getDb().prepare('SELECT id,version,dto,due_anchor FROM task_reminders WHERE owner_user_id=? AND task_id=?').all(user,taskId):db.getDb().prepare("SELECT id,version,dto FROM campus_records WHERE owner_id=? AND kind='reminder' AND json_extract(dto,'$.taskId')=?").all(user,taskId);
    result.push(...rows.map(r=>({table,id:String(r.id),version:Number(r.version),dto:String(r.dto),...(table==='task_reminders'?{due_anchor:r.due_anchor as string|null}:{})})));
  }
  return result.sort((a,b)=>`${a.table}:${a.id}`.localeCompare(`${b.table}:${b.id}`));
}
export function restoreTaskReminders(db:DatabaseAccess,user:string,taskId:string,before:LinkedRow[],after:LinkedRow[]){
  if(JSON.stringify(taskReminderSnapshot(db,user,taskId))!==JSON.stringify(after))throw new ApiError('VERSION_CONFLICT',{message:'关联提醒已送达或被修改，不能直接撤销，请查看当前提醒'});
  for(const row of before){
    const previous=JSON.parse(row.dto),saved=after.find(v=>v.table===row.table&&v.id===row.id);
    if(!saved)throw new ApiError('VERSION_CONFLICT',{message:'关联提醒已改变'});
    if(row.dto===saved.dto)continue;
    if(previous.state==='active'&&previous.triggerAt&&Date.parse(previous.triggerAt)<=Date.now())throw new ApiError('VERSION_CONFLICT',{message:'原提醒时间已经过去，请重新设置提醒时间'});
    const value={...previous,version:saved.version+1,...(Object.hasOwn(previous,'updatedAt')?{updatedAt:new Date().toISOString()}:{})};
    if(row.table==='task_reminders')db.execute('UPDATE task_reminders SET version=?,dto=?,due_anchor=? WHERE id=? AND owner_user_id=? AND version=?',value.version,JSON.stringify(value),row.due_anchor??null,row.id,user,saved.version);
    else db.execute('UPDATE campus_records SET version=?,dto=? WHERE id=? AND owner_id=? AND version=?',value.version,JSON.stringify(value),row.id,user,saved.version);
  }
}

import { academicDate, academicLocalParts, academicUtc, academicWeekday, addAcademicDays } from '@orulink/shared';
import { ApiError } from '../../lib/http.js';

const invalid=(message:string):never=>{throw new ApiError('VALIDATION_FAILED',{message});};
function number(text:string):number {
  if(/^\d+$/.test(text))return Number(text);
  const digits:Record<string,number>={'零':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
  if(text==='半')return .5;
  if(text.includes('十')){const [a,b]=text.split('十');return (a?digits[a]??NaN:1)*10+(b?digits[b]??NaN:0);}
  return digits[text]??NaN;
}

/** Local dates use Shanghai time; uncertain phrases fail instead of inventing a time. */
export function reminderTime(input:{triggerAt?:string;when?:string},now=Date.now()):{triggerAt:string;repeat?:'daily'|'weekly'|'monthly'} {
  if(input.triggerAt&&input.when)invalid('提醒时间只填写 triggerAt 或 when 中的一项');
  if(input.triggerAt){const time=Date.parse(input.triggerAt);if(!Number.isFinite(time)||time<=now)invalid('提醒时间必须是有效的未来时间');return {triggerAt:new Date(time).toISOString()};}
  const text=(input.when??'').replace(/\s/g,'').replace(/分钟以后/g,'分钟后').replace(/小时以后/g,'小时后').replace(/^明晚/,'明天晚上').replace(/^明早/,'明天早上').replace(/^今晚/,'今天晚上').replace(/^今早/,'今天早上');
  const relative=text.match(/^([\d零一二两三四五六七八九十半]+)(分钟|小时|天)后$/);
  if(relative){const count=number(relative[1]!),ms=count*({分钟:60000,小时:3600000,天:86400000}[relative[2]!]??0);if(!Number.isFinite(ms)||ms<=0||ms>365*86400000)invalid('相对提醒时间须在一年以内');return {triggerAt:new Date(now+ms).toISOString()};}
  const clock=text.match(/(凌晨|早上|上午|中午|下午|晚上|晚)?([\d零一二两三四五六七八九十]+)(?:点|:|：)(半|[\d零一二两三四五六七八九十]+(?:分)?)?$/)??invalid('请说明提醒的具体时间，例如“明天晚上八点”或“十分钟后”');
  let hour=number(clock[2]!),minute=clock[3]==='半'?30:clock[3]?number(clock[3].replace(/分$/,'')):0;
  if(['下午','晚上','晚'].includes(clock[1]??'')&&hour<12)hour+=12;
  if(clock[1]==='中午'&&hour<11)hour+=12;
  if(clock[1]==='凌晨'&&hour===12)hour=0;
  if(!Number.isInteger(hour)||hour>23||!Number.isInteger(minute)||minute>59)invalid('提醒的小时或分钟不正确');
  const local=academicLocalParts(new Date(now).toISOString(),'Asia/Shanghai');let date=local.date,repeat:'daily'|'weekly'|'monthly'|undefined;
  const prefix=text.slice(0,clock.index);
  const weekday=text.match(/^(每周|本周|这周|下周|周|星期)([一二三四五六日天])/);
  const explicit=text.match(/^(\d{4}-\d{2}-\d{2})/);
  const monthly=text.match(/^每(?:个)?月([\d一二两三四五六七八九十]+)(?:日|号)/);
  if(explicit){if(prefix!==explicit[1])invalid('日期和时间之间包含无法理解的内容');date=academicDate.parse(explicit[1]);}
  else if(monthly){if(prefix!==monthly[0])invalid('每月日期和时间之间包含无法理解的内容');const day=number(monthly[1]!);if(day<1||day>28)invalid('每月提醒请先使用 1–28 日，避免月份没有该日期');const base=new Date(date+'T00:00:00Z');base.setUTCDate(day);date=base.toISOString().slice(0,10);repeat='monthly';}
  else if(weekday){if(prefix!==weekday[0])invalid('星期和时间之间包含无法理解的内容');const target='一二三四五六日'.indexOf(weekday[2]==='天'?'日':weekday[2]!)+1;let offset=target-academicWeekday(date);if(weekday[1]==='下周')offset+=7;else if(weekday[1]==='每周'||weekday[1]==='周'||weekday[1]==='星期'){if(offset<0)offset+=7;}date=addAcademicDays(date,offset);if(weekday[1]==='每周')repeat='weekly';}
  else if(prefix==='每天')repeat='daily';
  else if(prefix==='后天')date=addAcademicDays(date,2);
  else if(prefix==='明天')date=addAcademicDays(date,1);
  else if(prefix&&prefix!=='今天')invalid('无法确定提醒日期，请使用明确日期、今天、明天、每周或相对时间');
  const time=`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;let triggerAt=academicUtc(date,time,'Asia/Shanghai');
  if(Date.parse(triggerAt)<=now){if(repeat==='daily')triggerAt=academicUtc(addAcademicDays(date,1),time,'Asia/Shanghai');else if(repeat==='weekly')triggerAt=academicUtc(addAcademicDays(date,7),time,'Asia/Shanghai');else if(repeat==='monthly'){const base=new Date(date+'T00:00:00Z');base.setUTCMonth(base.getUTCMonth()+1);triggerAt=academicUtc(base.toISOString().slice(0,10),time,'Asia/Shanghai');}else invalid('这个时间已经过去，请明确下一次提醒的日期');}
  return {triggerAt,...(repeat?{repeat}:{})};
}

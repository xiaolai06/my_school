import type { KeyboardEvent } from 'react';
import { academicLocalParts, academicWeekday, addAcademicDays } from '@orulink/shared';
import { Choice } from '@/components/Choice';
import { IconArrowLeft, IconArrowRight, IconCalendar } from '@/components/Icons';
import { AcademicDate } from '@/features/academics/controls';
import { moveTaskDate, taskMonthDates, taskPeriods, taskPeriodLabel, taskWeekDates, type TaskDateBasis, type TaskDateWindow, type TaskPeriod } from './dates';
import styles from './TasksPage.module.css';

export function TaskPeriodFilter({period,basis,onPeriod,onBasis}: {period:TaskPeriod;basis:TaskDateBasis;onPeriod:(period:TaskPeriod)=>void;onBasis:(basis:TaskDateBasis)=>void}) {
  return <div className={styles.rangeCluster} data-task-date-filters>
    <div className={styles.dateBasis}><Choice label="待办日期依据" value={basis} options={[{value:'due',label:'截止日期'},{value:'start',label:'开始日期'},{value:'planned',label:'计划日期'}]} onChange={value=>onBasis(value as TaskDateBasis)}/></div>
    <div className={styles.periodChoice}><Choice label="待办日期范围" value={period} options={taskPeriods.map(option=>({value:option.id,label:option.label}))} onChange={value=>onPeriod(value as TaskPeriod)}/></div>
  </div>;
}
export function TaskRangeInputs({from,to,onFrom,onTo}: {from:string;to:string;onFrom:(date:string)=>void;onTo:(date:string)=>void}) {
  return <div className={styles.rangeInputs} data-task-range-inputs role="group" aria-label="待办时间段起止日期"><div><span className="sr-only">开始日期</span><AcademicDate label="待办范围开始" value={from} onChange={onFrom}/></div><span className={styles.rangeSeparator} aria-hidden="true">—</span><div><span className="sr-only">结束日期</span><AcademicDate label="待办范围结束" value={to} onChange={onTo}/></div></div>;
}
export function TaskDateNavigator({period,date,window,onDate}: {period:TaskPeriod;date:string;window:TaskDateWindow;onDate:(date:string)=>void}) {
  if (period==='all'||period==='range') return null;
  const today=academicLocalParts(new Date()).date;
  const previous=moveTaskDate(date,period,-1),next=moveTaskDate(date,period,1);
  return <div className={styles.dateNavigation} data-task-date-navigation>
    <div className={styles.periodNavigation}><button type="button" className={styles.navButton} aria-label="待办上一时段" disabled={previous<'2000-01-01'} onClick={()=>onDate(previous)}><IconArrowLeft size={17}/></button><strong>{taskPeriodLabel(period,date,window)}</strong><button type="button" className={styles.navButton} aria-label="待办下一时段" disabled={next>'2100-12-31'} onClick={()=>onDate(next)}><IconArrowRight size={17}/></button></div>
    <div className={styles.dateJump}><button type="button" className={styles.dateReset} onClick={()=>onDate(today)}>回到本{period==='day'?'日':period==='week'?'周':'月'}</button><div className={styles.jumpPicker}><AcademicDate label="待办定位日期" value={date} onChange={value=>{if(value)onDate(value);}}/></div></div>
  </div>;
}
function dateKey(event:KeyboardEvent<HTMLButtonElement>,date:string,onDate:(date:string)=>void,prefix:string) {
  const weekday=academicWeekday(date)-1;
  const delta=event.key==='Home'?-weekday:event.key==='End'?6-weekday:({ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7} as Record<string,number>)[event.key];
  if(delta===undefined)return;event.preventDefault();const next=addAcademicDays(date,delta);if(next<'2000-01-01'||next>'2100-12-31')return;
  onDate(next);requestAnimationFrame(()=>document.getElementById(`${prefix}-${next}`)?.focus());
}
export function WeekSelector({date,counts,onDate}: {date:string;counts:Map<string,number>;onDate:(date:string)=>void}) {
  const today=academicLocalParts(new Date()).date;
  return <div className={styles.weekSelector} data-week-plan role="group" aria-label="待办周计划">{taskWeekDates(date).map((day,index)=><button type="button" key={day} id={`task-week-${day}`} data-week-date={day} disabled={day<'2000-01-01'||day>'2100-12-31'} aria-label={`${day} ${['周一','周二','周三','周四','周五','周六','周日'][index]} ${counts.get(day)??0}项待办`} aria-pressed={day===date} aria-current={day===today?'date':undefined} tabIndex={day===date?0:-1} onClick={()=>onDate(day)} onKeyDown={event=>dateKey(event,day,onDate,'task-week')}><span>{['周一','周二','周三','周四','周五','周六','周日'][index]}</span><strong>{Number(day.slice(5,7))}/{Number(day.slice(8))}</strong><small>{counts.get(day)??0} 项</small></button>)}</div>;
}
export function MonthSelector({date,counts,onDate}: {date:string;counts:Map<string,number>;onDate:(date:string)=>void}) {
  const today=academicLocalParts(new Date()).date;
  return <div className={styles.monthSelector} data-month-plan role="group" aria-label="待办月计划"><div className={styles.monthWeekdays}>{['一','二','三','四','五','六','日'].map(day=><span key={day}>{day}</span>)}</div><div className={styles.monthDates}>{taskMonthDates(date).map(day=><button type="button" key={day} id={`task-month-${day}`} data-month-date={day} disabled={day<'2000-01-01'||day>'2100-12-31'} data-outside={day.slice(0,7)!==date.slice(0,7)} aria-label={`${day} ${counts.get(day)??0}项待办`} aria-pressed={day===date} aria-current={day===today?'date':undefined} tabIndex={day===date?0:-1} onClick={()=>onDate(day)} onKeyDown={event=>dateKey(event,day,onDate,'task-month')}><strong>{Number(day.slice(8))}</strong>{(counts.get(day)??0)>0&&<span>{counts.get(day)} 项</span>}{day===date&&<IconCalendar size={13}/>}</button>)}</div></div>;
}

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { academicLocalParts, addAcademicDays } from '@orulink/shared';
import { Choice, type ChoiceOption } from '@/components/Choice';
import { IconArrowLeft, IconArrowRight, IconCalendar } from '@/components/Icons';
import styles from './CampusPage.module.css';

const hours = Array.from({length:24},(_,i)=>({value:String(i).padStart(2,'0'),label:String(i).padStart(2,'0')+' 时'}));
const minutes = Array.from({length:60},(_,i)=>({value:String(i).padStart(2,'0'),label:String(i).padStart(2,'0')+' 分'}));
const years = Array.from({length:101},(_,i)=>({value:String(2000+i),label:String(2000+i)+' 年'}));
const months = Array.from({length:12},(_,i)=>({value:String(i+1).padStart(2,'0'),label:String(i+1)+' 月'}));
const today = () => academicLocalParts(new Date().toISOString(),'Asia/Shanghai').date;

export function CampusSelect({label,value,options,onChange,disabled=false,searchable=false,id}:{label:string;value:string;options:ChoiceOption[];onChange:(value:string)=>void;disabled?:boolean;searchable?:boolean;id?:string}) {
  return <Choice appearance="robot" id={id} label={label} value={value} options={options} onChange={onChange} disabled={disabled} searchable={searchable}/>;
}

export function CampusTime({label,value,onChange,disabled=false}:{label:string;value:string;onChange:(value:string)=>void;disabled?:boolean}) {
  const [hour='00',minute='00']=value.split(':');
  return <div className={styles.timePicker} role="group" aria-label={label}>
    <CampusSelect label={label+'小时'} value={hour} options={hours} onChange={v=>onChange(v+':'+minute)} disabled={disabled}/>
    <span aria-hidden="true">:</span>
    <CampusSelect label={label+'分钟'} value={minute} options={minutes} onChange={v=>onChange(hour+':'+v)} disabled={disabled}/>
  </div>;
}

export function CampusDate({label,value,onChange,disabled=false,optional=false}:{label:string;value:string;onChange:(value:string)=>void;disabled?:boolean;optional?:boolean}) {
  const [open,setOpen]=useState(false),[month,setMonth]=useState(value.slice(0,7)||today().slice(0,7));
  const [position,setPosition]=useState<CSSProperties>({visibility:'hidden'});
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null),id=useId();
  const close=()=>{setOpen(false);trigger.current?.focus({preventScroll:true});};
  const focusDate=(date:string)=>{const node=panel.current?.querySelector<HTMLButtonElement>('[data-date="'+date+'"]');node?.focus({preventScroll:true});if(node&&panel.current){const item=node.getBoundingClientRect(),bounds=panel.current.getBoundingClientRect();if(item.top<bounds.top+8)panel.current.scrollTop-=bounds.top+8-item.top;else if(item.bottom>bounds.bottom-8)panel.current.scrollTop+=item.bottom-bounds.bottom+8;}};
  useLayoutEffect(()=>{
    if(!open)return;
    const place=()=>{const r=trigger.current?.getBoundingClientRect();if(!r)return;const width=Math.min(350,innerWidth-32),below=innerHeight-r.bottom-22,above=r.top-22,up=below<390&&above>below,height=Math.min(390,Math.max(120,up?above:below));const top=up?Math.max(16,r.top-height-6):r.bottom+6;setPosition({position:'fixed',width,left:Math.max(16,Math.min(r.left,innerWidth-width-16)),top,maxHeight:innerHeight-top-16});};
    place();window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
    return()=>{window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const pointer=(e:PointerEvent)=>{const target=e.target;if(target instanceof Element&&!trigger.current?.contains(target)&&!panel.current?.contains(target)&&!target.closest('[data-choice-popup]'))setOpen(false);};
    const frame=requestAnimationFrame(()=>focusDate(value||today()));
    document.addEventListener('pointerdown',pointer);
    return()=>{cancelAnimationFrame(frame);document.removeEventListener('pointerdown',pointer);};
  },[open]);
  useEffect(()=>{if(disabled)setOpen(false);},[disabled]);
  const [year,number]=month.split('-').map(Number),days=new Date(Date.UTC(year!,number!,0)).getUTCDate(),offset=(new Date(month+'-01T00:00:00Z').getUTCDay()+6)%7;
  const move=(delta:number)=>setMonth(new Date(Date.UTC(year!,number!-1+delta,1)).toISOString().slice(0,7));
  const choose=(date:string)=>{onChange(date);close();};
  return <div className={styles.datePicker}>
    <button type="button" className={styles.dateTrigger} ref={trigger} disabled={disabled} aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open?id:undefined} onClick={()=>{if(!open)setMonth(value.slice(0,7)||today().slice(0,7));setOpen(v=>!v);}}><IconCalendar size={18}/><span>{value?value.replaceAll('-',' / '):'不设置结束日期'}</span></button>
    {open?createPortal(<div id={id} ref={panel} className={styles.datePanel} data-campus-popup style={position} role="dialog" aria-label={'选择'+label} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return;}
      if(e.key==='Tab'&&(e.target as HTMLElement).dataset.date){setOpen(false);trigger.current?.focus({preventScroll:true});return;}
      const active=(e.target as HTMLElement).dataset.date;
      const step=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7} as Record<string,number>)[e.key];
      if(active&&step){e.preventDefault();const next=addAcademicDays(active,step);if(next<'2000-01-01'||next>'2100-12-31')return;setMonth(next.slice(0,7));requestAnimationFrame(()=>focusDate(next));}
    }}>
      <div className={styles.monthControls}><button type="button" aria-label="上个月" disabled={month<='2000-01'} onClick={()=>move(-1)}><IconArrowLeft size={16}/></button><CampusSelect label="选择年份" value={String(year)} options={years} searchable onChange={v=>setMonth(v+'-'+String(number).padStart(2,'0'))}/><CampusSelect label="选择月份" value={String(number).padStart(2,'0')} options={months} onChange={v=>setMonth(String(year)+'-'+v)}/><button type="button" aria-label="下个月" disabled={month>='2100-12'} onClick={()=>move(1)}><IconArrowRight size={16}/></button></div>
      <div className={styles.dateGrid} role="group" aria-label={year+'年'+number+'月'}>{['一','二','三','四','五','六','日'].map(day=><span key={day} className={styles.weekday}>{day}</span>)}{Array.from({length:offset},(_,i)=><span key={'blank'+i}/>)}{Array.from({length:days},(_,i)=>{const date=month+'-'+String(i+1).padStart(2,'0');return <button key={date} type="button" data-date={date} data-today={date===today()} aria-label={date} aria-pressed={date===value} onClick={()=>choose(date)}>{i+1}</button>;})}</div>
      <div className={styles.dateFoot}><button type="button" onClick={()=>choose(today())}>今天</button>{optional?<button type="button" onClick={()=>choose('')}>不设置结束日期</button>:null}<button type="button" onClick={close}>收起</button></div>
    </div>,trigger.current?.closest('dialog')??document.body):null}
  </div>;
}

export function CampusDateTime({label,value,onChange,disabled=false}:{label:string;value:string;onChange:(value:string)=>void;disabled?:boolean}) {
  const [date='',time='09:00']=value.split('T');
  return <div className={styles.dateTimePicker}><CampusDate label={label+'日期'} value={date} disabled={disabled} onChange={v=>onChange(v+'T'+time)}/><CampusTime label={label} value={time} disabled={disabled} onChange={v=>onChange(date+'T'+v)}/></div>;
}

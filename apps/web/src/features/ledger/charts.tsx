import { useEffect, useRef, useState } from 'react';
import type { LedgerBudget, LedgerSummary } from '@orulink/shared';
import { useLedgerClient, useLedgerDisplay } from './context';
import { dateLabel } from './model';
import styles from './LedgerPage.module.css';

function useChartWidth(active=true) {
  const ref=useRef<HTMLDivElement>(null); const [width,setWidth]=useState(480);
  useEffect(()=>{const element=ref.current;if(!element)return;const observer=new ResizeObserver(()=>setWidth(Math.max(230,Math.round(element.clientWidth))));observer.observe(element);setWidth(Math.max(230,element.clientWidth));return()=>observer.disconnect();},[active]);
  return {ref,width};
}
const ceiling=(value:number)=>{const maximum=Math.max(100,value);const step=10**Math.floor(Math.log10(maximum));return Math.ceil(maximum/step)*step;};
const Grid=({width,max,axis}:{width:number;max:number;axis:(minor:number)=>string})=><>{[0,1,2,3,4].map(i=><g key={i}><line x1="66" x2={width-12} y1={18+i*31} y2={18+i*31} stroke="#e6eef5" strokeDasharray="4 4"/><text x="57" y={23+i*31} textAnchor="end">{axis(Math.round(max*(1-i/4)))}</text></g>)}</>;

export function TrendChart({summary,onRange}:{summary:LedgerSummary;onRange?:(start:string,end:string)=>void}) {
  const {format:money,axis,unit}=useLedgerDisplay();const {ref,width}=useChartWidth(Boolean(summary.count));const [grouping,setGrouping]=useState<'auto'|'day'|'week'>('auto');const [hover,setHover]=useState<number|null>(null);
  const weekly=grouping==='week'||grouping==='auto'&&(summary.daily.length>35||width<420&&summary.daily.length>10);
  const monthly=grouping==='auto'&&summary.daily.length>90;
  const groupSize=weekly?7:1;
  const groups:Array<{date:string;end:string;incomeMinor:number;expenseMinor:number}>=[];
  if(monthly){for(const day of summary.daily){const previous=groups.at(-1);if(previous?.date.slice(0,7)===day.date.slice(0,7)){previous.end=day.date;previous.incomeMinor+=day.incomeMinor;previous.expenseMinor+=day.expenseMinor;}else groups.push({date:day.date,end:day.date,incomeMinor:day.incomeMinor,expenseMinor:day.expenseMinor});}}
  else for(let i=0;i<summary.daily.length;i+=groupSize){const days=summary.daily.slice(i,i+groupSize);const first=days[0];const last=days.at(-1);if(first&&last)groups.push({date:first.date,end:last.date,incomeMinor:days.reduce((sum,d)=>sum+d.incomeMinor,0),expenseMinor:days.reduce((sum,d)=>sum+d.expenseMinor,0)});}
  const max=ceiling(Math.max(0,...groups.flatMap(g=>[g.incomeMinor,g.expenseMinor])));const plot=width-80;const slot=plot/Math.max(1,groups.length);const barWidth=Math.min(22,Math.max(2,slot*.32));
  const selected=hover===null?null:groups[hover];
  return <section className={`${styles.panel} ${styles.chartPanel}`} data-ledger-chart="cashflow"><div className={styles.panelHeader}><h3>收支趋势</h3><div className={styles.smallSegment} role="group" aria-label="趋势粒度">{([['auto','自动'],['day','按日'],['week','按周']] as const).map(([value,label])=><button key={value} type="button" aria-pressed={grouping===value} onClick={()=>{setGrouping(value);setHover(null);}}>{label}</button>)}</div></div>
    <div className={styles.chartLegend}><span><i className={styles.incomeDot}/>收入</span><span><i className={styles.expenseDot}/>支出</span><span className={styles.chartUnit}>单位 {unit}{monthly?' · 按月汇总':weekly?' · 每7天汇总':''}</span></div>
    {summary.count?<div ref={ref} className={styles.chartWrap}><svg className={styles.chartSvg} viewBox={`0 0 ${width} 184`} role="img" aria-label={`收入${money(summary.incomeMinor)}，支出${money(summary.expenseMinor)}的${monthly?'月':weekly?'周':'日'}对比柱图`}><Grid width={width} max={max} axis={axis}/>
      {groups.map((g,i)=>{const x=66+slot*(i+.5);const income=124*g.incomeMinor/max;const expense=124*g.expenseMinor/max;return <g key={g.date}>
        <rect x={x-barWidth-1} y={142-income} width={barWidth} height={income} rx="2" fill="#3f987c"/><rect x={x+1} y={142-expense} width={barWidth} height={expense} rx="3" fill="#477fb7"/>
        {(i%Math.max(1,Math.ceil(groups.length/(width<350?3:6)))===0||i===groups.length-1)&&<text x={x} y="170" textAnchor="middle">{monthly?`${Number(g.date.slice(5,7))}月`:g.date.slice(5).replace('-','/')}</text>}
        <rect x={x-slot/2+1} y="16" width={Math.max(1,slot-2)} height="132" fill="transparent" role="button" tabIndex={0} aria-label={`${g.date}${weekly||monthly?`至${g.end}`:''}，收入${money(g.incomeMinor)}，支出${money(g.expenseMinor)}，点击查看明细`} onMouseEnter={()=>setHover(i)} onMouseLeave={()=>setHover(null)} onFocus={()=>setHover(i)} onBlur={()=>setHover(null)} onClick={()=>onRange?.(g.date,g.end)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onRange?.(g.date,g.end);}}}/>
      </g>;})}
    </svg>{selected&&<div className={styles.chartTooltip} style={{left:`${Math.min(60,Math.max(2,(hover??0)/Math.max(1,groups.length)*100))}%`}}><strong>{selected.date}{weekly||monthly?` — ${selected.end}`:''}</strong><span>收入 {money(selected.incomeMinor)}</span><span>支出 {money(selected.expenseMinor)}</span></div>}</div>:<div className={styles.chartEmpty}><h4>收支趋势在这里生长</h4><p>所选期间暂无已记录收支。</p></div>}
    <p className={styles.chartCaption}>从零基线比较收支；点击日期可定位明细。</p>
  </section>;
}

export function CategoryChart({summary,onCategory,type='expense'}:{summary:LedgerSummary;onCategory:(category:string)=>void;type?:'expense'|'income'}) {
  const {format:money}=useLedgerDisplay();const [expanded,setExpanded]=useState(false);const groups=summary.categories.filter(g=>g.type===type);const rows=expanded?groups:groups.slice(0,4);const total=type==='expense'?summary.expenseMinor:summary.incomeMinor;const maximum=Math.max(1,...groups.map(g=>g.amountMinor));
  return <section className={`${styles.panel} ${styles.chartPanel}`} data-ledger-chart="categories"><div className={styles.panelHeader}><h3>{type==='expense'?'支出':'收入'}类别排行</h3><span className={styles.metaText}>{groups.length} 个类别</span></div>
    {total?<div className={styles.rankingChart}>{rows.map((row,index)=><button type="button" key={row.category} onClick={()=>onCategory(row.category)} aria-label={`${row.category}，${money(row.amountMinor)}，占比${(row.amountMinor/total*100).toFixed(1)}%，查看明细`}><span className={styles.rankingName}><i>{index+1}</i>{row.category}</span><strong>{money(row.amountMinor)}</strong><div className={styles.rankingTrack}><i style={{width:`${row.amountMinor/maximum*100}%`}}/></div><small>{(row.amountMinor/total*100).toFixed(1)}%</small></button>)}</div>:<div className={styles.chartEmpty}><h4>暂无{type==='expense'?'支出':'收入'}数据</h4><p>切换期间或筛选条件后再看看。</p></div>}
    <div className={styles.chartFooter}><span>按金额排序，点击类别查看对应收支。</span>{groups.length>4&&<button type="button" className={styles.textButton} onClick={()=>setExpanded(value=>!value)}>{expanded?'收起':'查看全部'}</button>}</div>
  </section>;
}

export function BudgetPaceChart({summary,budget}:{summary:LedgerSummary;budget?:LedgerBudget}) {
  const {format:money,axis,unit}=useLedgerDisplay();const client=useLedgerClient();const {ref,width}=useChartWidth();
  let total=0;const data=summary.daily.map(d=>{total+=d.expenseMinor;return {...d,total};});const observed=data.filter(d=>d.date<=client.asOf);const latest=observed.at(-1);
  const max=ceiling(Math.max(0,budget?.amountMinor??0,...observed.map(d=>d.total)));const x=(i:number)=>66+i/Math.max(1,data.length-1)*(width-80);const y=(value:number)=>142-value/max*124;
  const points=observed.map((d,i)=>`${x(i)},${y(d.total)}`).join(' ');
  return <section className={`${styles.panel} ${styles.chartPanel}`} data-ledger-chart="budget-pace"><div className={styles.panelHeader}><h3>累计支出与预算节奏</h3><span className={styles.metaText}>{budget?.name??'当前无匹配总预算'}</span></div><div className={styles.chartLegend}><span><i className={styles.expenseDot}/>累计已记支出</span>{budget&&<span><i className={styles.planDot}/>均匀额度参考</span>}<span className={styles.chartUnit}>单位 {unit}</span></div>
    <div ref={ref} className={styles.chartWrap}><svg className={styles.chartSvg} viewBox={`0 0 ${width} 184`} role="img" aria-label={`截至${client.asOf}累计已记录支出${money(latest?.total??0)}${budget?`，预算${money(budget.amountMinor)}`:'，未设置匹配总预算'}`}><Grid width={width} max={max} axis={axis}/>
      {budget&&<line x1={66} y1={y(budget.amountMinor/Math.max(1,data.length))} x2={width-14} y2={y(budget.amountMinor)} stroke="#b99253" strokeWidth="2" strokeDasharray="6 5"/>}
      {!!observed.length&&<><polygon points={`66,142 ${points} ${x(observed.length-1)},142`} fill="#edf4fc"/><polyline points={points} fill="none" stroke="#3977b7" strokeWidth="3"/><circle cx={x(observed.length-1)} cy={y(latest?.total??0)} r="4" fill="#3977b7"/></>}
      {data.filter((_,i)=>i===0||i===data.length-1||i===Math.floor(data.length/2)).map(d=><text key={d.date} x={x(data.findIndex(v=>v.date===d.date))} y="170" textAnchor="middle">{d.date.slice(5).replace('-','/')}</text>)}
    </svg></div>
    <div className={styles.chartFooter}><span>已记支出 <strong>{money(latest?.total??0)}</strong></span><span>{budget?'预算':'期间日均'} <strong>{money(budget?.amountMinor??Math.round(summary.expenseMinor/Math.max(1,data.length)))}</strong></span></div>
    <p className={styles.chartCaption}>均匀额度线仅供参考，不是预测；未来不补实际累计值。</p>
  </section>;
}

export function SpendingCalendar({summary,onDate}:{summary:LedgerSummary;onDate:(date:string)=>void}) {
  const {format:money}=useLedgerDisplay();const {asOf}=useLedgerClient();const [hover,setHover]=useState<string|null>(null);
  const [month,setMonth]=useState(summary.startDate.slice(0,7));useEffect(()=>setMonth(summary.startDate.slice(0,7)),[summary.startDate,summary.endDate]);
  const months=[...new Set(summary.daily.map(d=>d.date.slice(0,7)))];const [year=0,number=0]=month.split('-').map(Number);const offset=(new Date(`${month}-01T00:00:00Z`).getUTCDay()+6)%7;const days=new Date(Date.UTC(year,number,0)).getUTCDate();
  const maximum=Math.max(0,...summary.daily.map(d=>d.expenseMinor));const selected=summary.daily.find(d=>d.date===hover);const shades=['#f2f6fb','#dceafa','#b2d0ec','#78a9d7','#3977b7'];
  return <section className={`${styles.panel} ${styles.chartPanel}`} data-ledger-chart="daily-spending"><div className={styles.panelHeader}><h3>每日支出日历</h3><div className={styles.monthSwitcher}><button type="button" aria-label="支出日历上月" disabled={months.indexOf(month)<=0} onClick={()=>setMonth(months[months.indexOf(month)-1]??month)}>‹</button><span>{Number(month.slice(5))} 月</span><button type="button" aria-label="支出日历下月" disabled={months.indexOf(month)>=months.length-1} onClick={()=>setMonth(months[months.indexOf(month)+1]??month)}>›</button></div></div>
    <div className={styles.spendingCalendar}><div className={styles.spendingWeek}>{['一','二','三','四','五','六','日'].map(d=><span key={d}>{d}</span>)}</div><div className={styles.spendingDays}>
      {Array.from({length:offset},(_,i)=><span key={`blank${i}`}/>)}{Array.from({length:days},(_,i)=>{const date=`${month}-${String(i+1).padStart(2,'0')}`;const data=summary.daily.find(d=>d.date===date);const value=data?.expenseMinor??0;const future=date>asOf&&!value;const level=value?Math.min(4,Math.ceil(value/Math.max(1,maximum)*4)):0;return <button type="button" key={date} disabled={!data||future} style={{background:shades[level],color:level>=3?'white':'#3c5b79'}} aria-label={`${date} ${future?'未来日期':`已记录支出 ${money(value)}`}，查看明细`} onMouseEnter={()=>setHover(date)} onMouseLeave={()=>setHover(null)} onFocus={()=>setHover(date)} onBlur={()=>setHover(null)} onClick={()=>onDate(date)}><span>{i+1}</span><i>{future?'—':value?'●':''}</i></button>;})}
    </div></div>
    <div className={styles.heatLegend}><span>{money(0)}</span>{shades.map(color=><i key={color} style={{background:color}}/>)}<span>{money(maximum)}</span></div>
    <div className={styles.calendarInsight}>{selected?<><strong>{dateLabel(selected.date)}</strong><span>已记录支出 {money(selected.expenseMinor)}</span></>:<span>颜色越深，已记录支出越高；点击日期定位明细。</span>}</div>
    <p className={styles.chartCaption}>色阶按当前筛选范围。仅用于找消费节奏，不代表未记录的实际消费。</p>
  </section>;
}

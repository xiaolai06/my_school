import type { LedgerBudget, LedgerEntry, LedgerPage, LedgerShop, LedgerSummary } from '@orulink/shared';
import { IconArrowRight, IconCheck, IconPlus, IconWallet } from '@/components/Icons';
import { dateLabel, kindLabel, plainTag, ruleLabel, statusLabel } from './model';
import { useLedgerDisplay } from './context';
import styles from './LedgerPage.module.css';
export { TrendChart, CategoryChart, BudgetPaceChart, SpendingCalendar } from './charts';

export function LedgerGlyph({kind,size=20}:{kind:'shop'|'trend'|'budget'|'income'|'expense'|'net'|'list'|'edit'|'delete';size?:number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind==='shop'?<><path d="M3 10h18l-2-6H5Zm2 0v10h14V10M9 20v-6h6v6"/><path d="M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/></>:kind==='trend'?<><path d="M4 4v16h16M7 14l4-4 4 2 5-7"/><path d="M16 5h4v4"/></>:kind==='budget'?<><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="m12 12 8-8M16 4h4v4"/></>:kind==='income'?<><path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4"/></>:kind==='expense'?<><path d="M12 16V3m-5 5 5-5 5 5M4 17v4h16v-4"/></>:kind==='net'?<><circle cx="12" cy="12" r="9"/><path d="M12 3v9h9"/></>:kind==='edit'?<><path d="m14 5 3-3 5 5-3 3-5-5Zm0 0L4 15l-1 6 6-1L19 10M14 5l5 5"/></>:kind==='delete'?<><path d="M3 6h18M9 3h6M5 6l1 15h12l1-15M10 10v7m4-7v7"/></>:<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>}
  </svg>;
}
export function LedgerEmpty({title='还没有记录',copy='从第一笔开始，把生活慢慢记清楚。',action,label='记一笔'}:{title?:string;copy?:string;action?:()=>void;label?:string}) {
  return <div className={styles.empty}><span className={styles.emptyIcon}><IconWallet size={30}/></span><h3>{title}</h3><p>{copy}</p>{action&&<button type="button" className={styles.secondaryButton} data-module-button="secondary" onClick={action}><IconPlus size={17}/>{label}</button>}</div>;
}
export function LedgerStats({summary,shop=false}:{summary:LedgerSummary;shop?:boolean}) {
  const {format:money}=useLedgerDisplay();
  return <div className={styles.stats}>{([['expense',shop?'经营支出':'期间支出',summary.expenseMinor,'expenses'],['income',shop?'经营收入':'期间收入',summary.incomeMinor,'incomes'],['net',shop?'经营净收益':'期间净结余',summary.netMinor,'net'],['list','收支笔数',summary.count,'count']] as const).map(([kind,label,value,tone])=><article className={styles.stat} key={label}><div className={styles.statHeading}><span>{label}</span><span className={styles.statIcon} data-tone={tone}><LedgerGlyph kind={kind}/></span></div><strong className={tone==='expenses'?styles.expense:tone==='incomes'?styles.income:''}>{tone==='count'?<>{value}<small> 笔</small></>:money(value)}</strong></article>)}</div>;
}
export function EntryTable({page,budgets,shops,edit,remove,onPage,compact=false}:{page:LedgerPage<LedgerEntry>;budgets:LedgerBudget[];shops:LedgerShop[];edit:(entry:LedgerEntry)=>void;remove:(entry:LedgerEntry)=>void;onPage?:(page:number)=>void;compact?:boolean}) {
  const display=useLedgerDisplay();
  if(!page.items.length)return <LedgerEmpty title="这个范围还没有收支" copy="试试调整日期或筛选条件，也可以开始记下一笔。"/>;
  return <><div className={styles.tableScroll} tabIndex={0} aria-label="收支明细，可横向滚动"><table className={styles.entryTable}><thead><tr><th>发生日期</th><th>类别</th><th>备注与标签</th>{!compact&&<th>归属 / 预算</th>}<th className={styles.amountColumn}>{display.currency==='original'?'原币金额':`金额 · ${display.unit}`}</th><th className={styles.operations}>操作</th></tr></thead><tbody>{page.items.map(entry=><tr key={entry.id}>
    <td><span className={styles.tableDate}>{dateLabel(entry.occurredOn)}</span><small className={styles.tableTime}>{new Date(Date.parse(entry.occurredAt)+8*3_600_000).toISOString().slice(11,16)}</small></td>
    <td><span className={styles.categoryPill} data-type={entry.type}>{entry.category}</span></td><td><span className={styles.noteText}>{entry.note||'—'}</span><div className={styles.rowTags}>{entry.tags.map(tag=><span key={tag}>{plainTag(tag)}</span>)}</div></td>
    {!compact&&<td><span className={styles.scopeText}>{entry.shopId?shops.find(s=>s.id===entry.shopId)?.name??'店铺':'个人生活'}</span><div className={styles.rowBudgets}>{entry.budgetIds.map(id=><span key={id}>{budgets.find(b=>b.id===id)?.name??'预算'}</span>)}</div></td>}
    <td className={`${styles.amountColumn} ${entry.type==='income'?styles.income:styles.expense}`}><strong>{entry.type==='income'?'+':'−'}{display.entry(entry)}</strong>{display.entryHint(entry)&&<small className={styles.originalCurrency}>{display.entryHint(entry)}</small>}</td>
    <td><div className={styles.rowActions}><button type="button" className={styles.iconButton} aria-label={`编辑${entry.note||entry.category}`} onClick={()=>edit(entry)}><LedgerGlyph kind="edit" size={18}/></button><button type="button" className={styles.iconButton} aria-label={`删除${entry.note||entry.category}`} onClick={()=>remove(entry)}><LedgerGlyph kind="delete" size={18}/></button></div></td>
  </tr>)}</tbody></table></div>{onPage&&<div className={styles.pagination}><span>共 {page.total} 笔 · 第 {page.page} / {Math.max(1,Math.ceil(page.total/page.limit))} 页</span><div><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={page.page<=1} onClick={()=>onPage(page.page-1)}>上一页</button><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={!page.hasMore} onClick={()=>onPage(page.page+1)}>下一页</button></div></div>}</>;
}
export function BudgetCard({budget,parent,open,edit,addChild,remove,compact=false}:{budget:LedgerBudget;parent?:LedgerBudget;open:()=>void;edit?:()=>void;addChild?:()=>void;remove?:()=>void;compact?:boolean}) {
  const {format:money}=useLedgerDisplay();
  return <article className={`${styles.budgetCard} ${compact?styles.budgetCompact:''}`} data-status={budget.status}><div className={styles.budgetCardHeader}><span className={styles.budgetIcon}><LedgerGlyph kind="budget" size={22}/></span><div><button type="button" className={styles.cardName} onClick={open}>{budget.name}<IconArrowRight size={16}/></button><small>{ruleLabel(budget)}</small></div><span className={styles.statusBadge} data-status={budget.status}>{statusLabel[budget.status]}</span></div>
    <p className={styles.parentLabel}>{parent?`上级 · ${parent.name}`:'独立预算'}</p><div className={styles.budgetAmount}><strong>{money(budget.spentMinor)}</strong><span>/ {money(budget.amountMinor)}</span><b>{budget.usedPercent}%</b></div>
    <div className={styles.progressTrack} role="progressbar" aria-label={`${budget.name}使用率`} aria-valuenow={Math.min(100,budget.usedPercent)} aria-valuemin={0} aria-valuemax={100}><i style={{width:`${Math.min(100,budget.usedPercent)}%`}}/></div><div className={styles.budgetFoot}><span>{budget.remainingMinor<0?`超出 ${money(-budget.remainingMinor)}`:`剩余 ${money(budget.remainingMinor)}`}</span><span>{budget.entryCount} 笔支出</span></div>
    {!compact&&<><p className={styles.periodText}>{dateLabel(budget.startDate)} — {dateLabel(budget.endDate)}</p><div className={styles.cardActions}><button type="button" onClick={open}>查看支出</button>{addChild&&<button type="button" onClick={addChild}>+ 预算项目</button>}{edit&&<button type="button" onClick={edit}>编辑</button>}{remove&&<button type="button" className={styles.dangerText} onClick={remove}>删除</button>}</div></>}
  </article>;
}
export function ShopCard({shop,open,edit,record}:{shop:LedgerShop;open:()=>void;edit:()=>void;record:()=>void}) {
  const {format:money}=useLedgerDisplay();
  return <article className={styles.shopCard} data-color={shop.color}><div className={styles.shopCardHeader}><span className={styles.shopIcon}><LedgerGlyph kind="shop" size={25}/></span><div><button type="button" className={styles.cardName} onClick={open}>{shop.name}<IconArrowRight size={16}/></button><small>{kindLabel[shop.kind]} · {shop.entryCount} 笔流水</small></div>{shop.archived&&<span className={styles.statusBadge}>已归档</span>}</div><p className={styles.shopDescription}>{shop.description||'营业收入与经营成本，单独记清楚。'}</p>
    <div className={styles.shopNumbers}><div><span>经营收入</span><strong className={styles.income}>{money(shop.incomeMinor)}</strong></div><div><span>经营支出</span><strong className={styles.expense}>{money(shop.expenseMinor)}</strong></div></div><div className={styles.shopProfit}><span>期间净收益</span><strong>{money(shop.profitMinor)}</strong></div><div className={styles.cardActions}><button type="button" onClick={open}>经营流水</button><button type="button" onClick={edit}>编辑店铺</button><button type="button" disabled={shop.archived} onClick={record}><IconPlus size={15}/>记一笔</button></div>
  </article>;
}
export function BudgetRuleNote(){return <div className={styles.budgetRuleNote}><IconCheck size={19}/><p>同一笔支出在每份预算内只计一次；相关预算的已用金额不要相加。支出合计始终按人民币计算。</p></div>;}

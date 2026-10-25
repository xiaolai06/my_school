import {
  LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, SHOP_EXPENSE_CATEGORIES, SHOP_INCOME_CATEGORIES,
  ledgerBudgetInputSchema, ledgerBudgetUpdateSchema, ledgerEntryInputSchema, ledgerEntryUpdateSchema,
  ledgerShopInputSchema, ledgerShopUpdateSchema, ledgerFilterSchema, ledgerBudgetConstraint, ledgerBudgetMatches, ledgerConvertToCny,
  ledgerDay, summarizeLedgerEntries, type LedgerBudget, type LedgerEntry, type LedgerFilter, type LedgerShop,
  type LedgerWorkspace, type LedgerCurrency, type LedgerBudgetInput,
} from '@orulink/shared';

export const DEMO_FX_RATES: Record<LedgerCurrency, string> = { CNY:'1', USD:'7.20', EUR:'8.80', GBP:'10.00', JPY:'0.05', HKD:'0.90', TWD:'0.22', SGD:'5.40', AUD:'4.80' };
export interface LedgerRequestOptions { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; headers?: Record<string,string>; signal?: AbortSignal }
const owner = 'demo_ledger_owner';
type Template = [number, 'income'|'expense', LedgerEntry['category'], number, string, string[], string?, LedgerCurrency?, string?];

/** 明确的虚构预览：不连接 HTTP，不读取/写入任何业务库，不替代真实空/错态。 */
export class LedgerDemoStore {
  private entries: LedgerEntry[] = [];
  private budgetDefinitions: LedgerBudget[] = [];
  private shopDefinitions: LedgerShop[] = [];
  private sequence = 0;
  private replays = new Map<string,{ signature:string; result:object }>();
  readonly asOf: string;
  readonly month: string;
  constructor(anchor = ledgerDay(new Date().toISOString())) {
    this.month = anchor.slice(0,7); this.asOf = `${this.month}-28`;
    const [year=0, month=0] = this.month.split('-').map(Number);
    const previous = new Date(Date.UTC(year,month-2,1)).toISOString().slice(0,7);
    const end = new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
    this.shopDefinitions = [
      this.shop('demo_shop_a','校园手作摊','手作书签与小饰品的经营示例','goods','green'),
      this.shop('demo_shop_b','校园摄影接单','摄影服务与交付成本的经营示例','service','purple'),
    ];
    const budget = (id:string,name:string,amountMinor:number,rule:LedgerBudget['rule'],parentId:string|null,categories:LedgerBudget['categories']=[],tags:string[]=[]) => {
      const input=ledgerBudgetInputSchema.parse({name,amountMinor,rule,parentId,categories,tags,startDate:`${this.month}-01`,endDate:end});
      this.budgetDefinitions.push({...this.entity(id),...input,currency:'CNY',spentMinor:0,remainingMinor:amountMinor,usedPercent:0,entryCount:0,status:'healthy'});
    };
    budget('demo_budget_all','本月生活预算',100000,'all',null);
    budget('demo_budget_food','餐饮小目标',15000,'category','demo_budget_all',['餐饮']);
    budget('demo_budget_tag','饮食标签预算',10000,'tag','demo_budget_food',[],['饮食']);
    budget('demo_budget_books','教材专项',15000,'manual','demo_budget_all');
    const current:Template[]=[
      [1,'income','生活费',150000,'本月生活费',['生活费']], [15,'income','工资兼职',48000,'图书馆整理兼职',['兼职']], [20,'income','红包',6600,'生日红包',['生日']],
      [1,'expense','餐饮',800,'食堂早餐',['饮食','日常']], [2,'expense','餐饮',1600,'食堂午餐',['饮食','日常']], [3,'expense','餐饮',1200,'晚课后简餐',['饮食','日常']],
      [5,'expense','餐饮',2400,'周末小面馆',['饮食']], [8,'expense','餐饮',1500,'食堂套餐',['饮食','日常']], [12,'expense','餐饮',1800,'复习日晚餐',['饮食','日常']],
      [18,'expense','餐饮',2000,'同学聚餐个人份额',['聚餐']], [22,'expense','餐饮',500,'日本小食体验',['外币'],undefined,'JPY','0.05'],
      [2,'expense','交通',600,'公交往返',['通勤']], [16,'expense','交通',1200,'地铁往返',['通勤']],
      [4,'expense','学习',6800,'二手课程参考书',['学习']], [10,'expense','学习',3600,'课程讲义与打印',['学习']], [24,'expense','学习',1000,'数字教材订阅',['学习','外币'],undefined,'USD','7.20'],
      [6,'expense','购物',3500,'宿舍收纳用品',['宿舍']], [19,'expense','购物',500,'小文具',['外币'],undefined,'EUR','8.80'],
      [9,'expense','娱乐',3000,'校园电影活动',['放松']], [23,'expense','娱乐',400,'独立游戏',['放松','外币'],undefined,'GBP','10.00'],
      [7,'expense','住房',12000,'宿舍水电个人分摊',['宿舍']], [13,'expense','医疗',2200,'常备医用品',['健康']], [20,'expense','人情',5000,'朋友生日小礼物',['生日']],
      [26,'expense','其他支出',2000,'展览资料',['外币'],undefined,'HKD','0.90'],
      [17,'income','商品销售',24000,'手作小摊售卖',['手作'],'demo_shop_a'], [11,'expense','材料包装',9000,'绳线与包装材料',['手作'],'demo_shop_a'],
      [25,'income','服务收入',18000,'校园人像拍摄',['摄影'],'demo_shop_b'], [21,'expense','材料包装',4500,'照片打印与交付',['摄影'],'demo_shop_b'],
    ];
    const prior:Template[]=[
      [1,'income','生活费',150000,'上月生活费',['生活费']], [18,'income','工资兼职',36000,'活动协助兼职',['兼职']],
      [4,'expense','餐饮',10000,'食堂餐券一次购买',['饮食']], [16,'expense','餐饮',8000,'聚餐个人份额',['聚餐']], [6,'expense','交通',2400,'交通卡充值',['通勤']],
      [9,'expense','学习',9000,'课程教材',['学习']], [21,'expense','购物',6000,'换季日用品',['宿舍']], [7,'expense','住房',12000,'宿舍水电分摊',['宿舍']],
      [12,'income','商品销售',16000,'书签小批次售卖',['手作'],'demo_shop_a'], [10,'expense','材料包装',6500,'纸材与包装采购',['手作'],'demo_shop_a'],
      [24,'income','服务收入',12000,'校园人像小单',['摄影'],'demo_shop_b'], [23,'expense','材料包装',3000,'样片与交付包装',['摄影'],'demo_shop_b'],
    ];
    for(const [month,templates] of [[this.month,current],[previous,prior]] as const) for(const [day,type,category,amountMinor,note,tags,shopId,currency='CNY',exchangeRate] of templates) {
      const manualBudgetIds = month===this.month && category==='学习' ? ['demo_budget_books'] : [];
      this.createEntry({type,category,amountMinor,note:`示例 · ${note}`,tags,currency,exchangeRate:exchangeRate??null,shopId:shopId??null,manualBudgetIds,occurredAt:`${month}-${String(day).padStart(2,'0')}T04:00:00Z`});
    }
  }
  private entity(id:string) { const stamp=`${this.asOf}T12:00:00.000Z`; return {id,ownerUserId:owner,version:1,createdAt:stamp,updatedAt:stamp}; }
  private shop(id:string,name:string,description:string,kind:LedgerShop['kind'],color:LedgerShop['color']):LedgerShop { return {...this.entity(id),name,description,kind,color,archived:false,incomeMinor:0,expenseMinor:0,profitMinor:0,entryCount:0}; }
  private budgetMap() { return new Map(this.budgetDefinitions.map(b=>[b.id,b])); }
  private decorate(entry:LedgerEntry):LedgerEntry { const map=this.budgetMap(); return {...entry,budgetIds:this.budgetDefinitions.filter(b=>ledgerBudgetMatches(entry,b,map)).map(b=>b.id)}; }
  private selected(filter:LedgerFilter) {
    const map=this.budgetMap(); const budget=filter.budgetId?map.get(filter.budgetId):undefined;
    if(filter.budgetId&&!budget)throw new Error('示例预算已不存在，请刷新');
    return this.entries.filter(e=>e.occurredOn>=filter.startDate&&e.occurredOn<=filter.endDate && (filter.type==='all'||e.type===filter.type) && (!filter.currency||e.currency===filter.currency) && (filter.scope==='all'||filter.scope==='personal'&&!e.shopId||filter.scope==='shop'&&e.shopId===filter.shopId) && (!filter.category||e.category===filter.category) && (!filter.tag||e.tags.includes(filter.tag)) && (!filter.search||`${e.note} ${e.category} ${e.tags.join(' ')}`.includes(filter.search)) && (!budget||ledgerBudgetMatches(e,budget,map)))
      .sort((a,b)=>b.occurredAt.localeCompare(a.occurredAt)||b.id.localeCompare(a.id)).map(e=>this.decorate(e));
  }
  workspace(filter:LedgerFilter):LedgerWorkspace {
    const map=this.budgetMap();
    const budgets=this.budgetDefinitions.map(b=>{
      const entries=this.entries.filter(e=>ledgerBudgetMatches(e,b,map)); const spentMinor=entries.reduce((sum,e)=>sum+e.baseAmountMinor,0); const usedPercent=Math.round(spentMinor/b.amountMinor*1000)/10;
      const status:LedgerBudget['status']=spentMinor>b.amountMinor?'exceeded':this.asOf<b.startDate?'not_started':this.asOf>b.endDate?'ended':usedPercent>=80?'warning':'healthy';
      return {...b,spentMinor,remainingMinor:b.amountMinor-spentMinor,usedPercent,entryCount:entries.length,status};
    });
    const shops=this.shopDefinitions.map(s=>{const rows=this.entries.filter(e=>e.shopId===s.id&&e.occurredOn>=filter.startDate&&e.occurredOn<=filter.endDate);const incomeMinor=rows.filter(e=>e.type==='income').reduce((sum,e)=>sum+e.baseAmountMinor,0);const expenseMinor=rows.filter(e=>e.type==='expense').reduce((sum,e)=>sum+e.baseAmountMinor,0);return {...s,incomeMinor,expenseMinor,profitMinor:incomeMinor-expenseMinor,entryCount:rows.length};});
    return {accounts:[{...this.entity('demo_account'),name:'示例日常账户',currency:'CNY',openingBalanceMinor:0,balanceMinor:this.entries.reduce((sum,e)=>sum+(e.type==='income'?1:-1)*e.baseAmountMinor,0),archived:false}],budgets,shops,tags:[...new Set([...this.entries.flatMap(e=>e.tags),...budgets.flatMap(b=>b.tags)])].sort((a,b)=>a.localeCompare(b,'zh-CN'))};
  }
  private createEntry(raw:unknown):LedgerEntry {
    const input=ledgerEntryInputSchema.parse(raw); const valid:readonly string[]=input.shopId?(input.type==='income'?SHOP_INCOME_CATEGORIES:SHOP_EXPENSE_CATEGORIES):(input.type==='income'?LEDGER_INCOME_CATEGORIES:LEDGER_EXPENSE_CATEGORIES);
    if(!valid.includes(input.category))throw new Error('示例类别与账目方向/归属不一致');
    if(input.accountId&&input.accountId!=='demo_account')throw new Error('示例账户不存在');
    const baseAmountMinor=ledgerConvertToCny(input.amountMinor,input.currency,input.exchangeRate); if(baseAmountMinor===null)throw new Error('请核对原币与汇率');
    const entry:LedgerEntry={...this.entity(`demo_transaction_${String(++this.sequence).padStart(4,'0')}`),...input,accountId:input.accountId??'demo_account',occurredAt:new Date(input.occurredAt).toISOString(),baseAmountMinor,occurredOn:ledgerDay(input.occurredAt),budgetIds:[],state:'active',refundOfId:null,transferId:null};
    const map=this.budgetMap();
    for(const id of input.manualBudgetIds){const b=map.get(id);if(!b||b.rule!=='manual'||!ledgerBudgetMatches(entry,b,map))throw new Error('专项绑定不符合预算条件');}
    if(input.type==='income'&&input.manualBudgetIds.length)throw new Error('收入不占用支出预算');
    if(input.shopId){const shop=this.shopDefinitions.find(s=>s.id===input.shopId);if(!shop||shop.archived)throw new Error('店铺已归档或不存在');}
    this.entries.push(entry);return this.decorate(entry);
  }
  private checkBudget(input:LedgerBudgetInput,id?:string) {
    if(input.shopId&&!this.shopDefinitions.some(s=>s.id===input.shopId))throw new Error('示例店铺不存在');
    const problem=ledgerBudgetConstraint(input,this.budgetDefinitions,id);if(problem)throw new Error(problem);
  }
  async request<T>(path:string, options:LedgerRequestOptions={}):Promise<T> {
    options.signal?.throwIfAborted();
    let url:URL;try{url=new URL(path,'https://demo.invalid');}catch{throw new Error('示例请求无效');}
    const [kind,id]=url.pathname.replace('/api/v1/ledger/','').split('/'); const method=options.method??'GET';
    const filter=ledgerFilterSchema.parse({startDate:`${this.month}-01`,endDate:this.asOf,...Object.fromEntries(url.searchParams)});
    if(method==='GET'){
      if(kind!=='workspace'&&kind!=='summary'&&kind!=='transactions')throw new Error('不支持的示例读取操作');
      const selected=this.selected(filter);const offset=(filter.page-1)*filter.limit;
      const result=kind==='workspace'?this.workspace(filter):kind==='summary'?summarizeLedgerEntries(selected,filter.startDate,filter.endDate):{items:selected.slice(offset,offset+filter.limit),total:selected.length,page:filter.page,limit:filter.limit,hasMore:offset+filter.limit<selected.length};
      return structuredClone(result) as T;
    }
    const signature=JSON.stringify([path,method,options.body]);const key=options.headers?.['Idempotency-Key'];if(!key)throw new Error('示例操作缺少请求标识');
    const old=this.replays.get(key);if(old){if(old.signature!==signature)throw new Error('相同标识不能用于不同示例内容');return structuredClone(old.result) as T;}
    let result:object;
    if(kind==='transactions'){
      if(method==='POST')result=this.createEntry(options.body);
      else {const index=this.entries.findIndex(e=>e.id===id);const entry=this.entries[index];if(!entry)throw new Error('示例记录不存在');const raw=options.body as {expectedVersion?:number};if(raw.expectedVersion!==entry.version)throw new Error('示例记录已更新，请重新打开');
        if(method==='DELETE'){this.entries.splice(index,1);result={id,deleted:true,version:entry.version+1};}
        else {if(entry.currency!=='CNY'&&(!options.body||typeof options.body!=='object'||!Object.hasOwn(options.body,'currency')))throw new Error('修改外币记录必须明确币种及汇率');const {expectedVersion:_version,...input}=ledgerEntryUpdateSchema.parse(options.body);const archived=this.shopDefinitions.find(s=>s.id===entry.shopId);const savedArchived=archived?.archived;if(archived&&input.shopId===entry.shopId)archived.archived=false;
          let created:LedgerEntry;try{created=this.createEntry(input);}finally{if(archived&&savedArchived)archived.archived=true;}
          this.entries.pop();this.entries[index]={...created,id:entry.id,createdAt:entry.createdAt,version:entry.version+1};result=this.decorate(this.entries[index]!);}
      }
    }else if(kind==='budgets'){
      const existing=this.budgetDefinitions.find(b=>b.id===id);
      if(method==='DELETE'){if(!existing||(options.body as {expectedVersion?:number}).expectedVersion!==existing.version)throw new Error('预算已更新，请重新打开');if(this.budgetDefinitions.some(b=>b.parentId===id))throw new Error('先移出或删除子预算');this.budgetDefinitions=this.budgetDefinitions.filter(b=>b.id!==id);this.entries=this.entries.map(e=>e.manualBudgetIds.includes(id??'')?{...e,manualBudgetIds:e.manualBudgetIds.filter(b=>b!==id),version:e.version+1}:e);result={id,deleted:true};}
      else {const parsed=method==='POST'?ledgerBudgetInputSchema.parse(options.body):ledgerBudgetUpdateSchema.parse(options.body);if(method==='PATCH'&&(!existing||!('expectedVersion'in parsed)||parsed.expectedVersion!==existing.version))throw new Error('预算已更新，请重新打开');const {expectedVersion:_ignored,...input}=parsed as LedgerBudgetInput&{expectedVersion?:number};this.checkBudget(input,id);const value:LedgerBudget={...(existing??this.entity(`demo_budget_${++this.sequence}`)),...input,currency:'CNY',version:existing?existing.version+1:1,spentMinor:0,remainingMinor:input.amountMinor,usedPercent:0,entryCount:0,status:'healthy'};this.budgetDefinitions=this.budgetDefinitions.filter(b=>b.id!==value.id).concat(value);result=value;}
    }else if(kind==='shops'){
      const existing=this.shopDefinitions.find(s=>s.id===id);
      if(method==='DELETE'){if(!existing||(options.body as {expectedVersion?:number}).expectedVersion!==existing.version)throw new Error('店铺已更新，请重新打开');if(this.entries.some(e=>e.shopId===id)||this.budgetDefinitions.some(b=>b.shopId===id))throw new Error('有历史的店铺请归档');this.shopDefinitions=this.shopDefinitions.filter(s=>s.id!==id);result={id,deleted:true};}
      else {const parsed=method==='POST'?ledgerShopInputSchema.parse(options.body):ledgerShopUpdateSchema.parse(options.body);if(method==='PATCH'&&(!existing||!('expectedVersion'in parsed)||parsed.expectedVersion!==existing.version))throw new Error('店铺已更新，请重新打开');const {expectedVersion:_ignored,...input}=parsed as typeof parsed&{expectedVersion?:number};const value:LedgerShop={...(existing??this.entity(`demo_shop_${++this.sequence}`)),...input,version:existing?existing.version+1:1,incomeMinor:0,expenseMinor:0,profitMinor:0,entryCount:0};this.shopDefinitions=this.shopDefinitions.filter(s=>s.id!==value.id).concat(value);result=value;}
    }else throw new Error('不支持的示例操作');
    this.replays.set(key,{signature,result});return structuredClone(result) as T;
  }
}

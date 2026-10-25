/** Reproducible ledger-only amendment of the unified v1 contract. Unrelated modules stay untouched. */
import { readFileSync, writeFileSync } from 'node:fs';
import { LEDGER_CURRENCY_CODES, LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, SHOP_EXPENSE_CATEGORIES, SHOP_INCOME_CATEGORIES } from '@orulink/shared';
function readJson(path) { try { return JSON.parse(readFileSync(path,'utf8')); } catch(error) { throw new Error(`Invalid contract ${path}`,{cause:error}); } }
const apiPath='contracts/api/v1/openapi.json', catalogPath='contracts/api/v1/operation-catalog.json';
const api=readJson(apiPath), catalog=readJson(catalogPath), schemas=api.components.schemas;
const ref=name=>({$ref:`#/components/schemas/${name}`});
const text=(maxLength,minLength=0)=>({type:'string',minLength,maxLength});
const enumeration=values=>({type:'string',enum:values});
const nullable=value=>({anyOf:[value,{type:'null'}]});
const array=(items,maxItems)=>({type:'array',items,...(maxItems!==undefined?{maxItems}:{})});
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const count={type:'integer',minimum:0}, minor={type:'integer',minimum:1,maximum:100000000};
const identity={id:ref('Id'),version:ref('Version'),createdAt:ref('UtcTime'),updatedAt:ref('UtcTime'),ownerUserId:ref('Id')};
const categories=[...LEDGER_EXPENSE_CATEGORIES,...LEDGER_INCOME_CATEGORIES,...SHOP_EXPENSE_CATEGORIES,...SHOP_INCOME_CATEGORIES];
const tags={...array(text(20,1),10),default:[]}, ids={...array(ref('Id'),20),default:[]};
const rateString={type:'string',minLength:1,maxLength:12,pattern:'^[0-9]{1,5}(\\.[0-9]{1,6})?$',not:{pattern:'^0+(\\.0+)?$'}};
const transactionProperties={type:enumeration(['income','expense']),amountMinor:{...minor,description:'Positive integer in original-currency minor units. JPY has 0 fraction digits; other supported currencies have 2.'},currency:{...enumeration(LEDGER_CURRENCY_CODES),default:'CNY'},exchangeRate:{...nullable(rateString),default:null,description:'Manually supplied CNY yuan per original major currency unit, up to 6 decimals; not a live quote.'},accountId:ref('Id'),occurredAt:{type:'string',format:'date-time',description:'Offset accepted, normalized to UTC; local occurrence date must be in 2000–2100. Asia/Shanghai grouping.'},category:enumeration(categories),note:{...text(300),default:''},tags,shopId:{...nullable(ref('Id')),default:null},manualBudgetIds:ids};
const transactionRequired=['type','amountMinor','occurredAt','category'];
function currencyRules(schema) {
  schema.allOf=[{if:{properties:{currency:{enum:LEDGER_CURRENCY_CODES.filter(code=>code!=='CNY')}},required:['currency']},then:{properties:{exchangeRate:rateString},required:['exchangeRate']},else:{properties:{exchangeRate:{anyOf:[{type:'null'},{type:'string',maxLength:12,pattern:'^0*1(\\.0{1,6})?$'}]}}}}];
  return schema;
}
schemas.TransactionCreate=currencyRules(object(transactionProperties,transactionRequired));
schemas.TransactionCreate.description='Ordinary income/expense only. Missing accountId creates/reuses the owner daily account atomically. Tags and budget ids are deduplicated. Shop categories must match direction/context. No refunds or transfers in this implementation.';
schemas.TransactionPatch=currencyRules(object({...transactionProperties,expectedVersion:ref('Version')},[...transactionRequired,'expectedVersion']));
schemas.TransactionPatch.description='CAS replacement of editable fields. Foreign-currency records must explicitly retain/correct currency and exchangeRate; omitted currency cannot silently convert such a record to CNY. Other omitted optional fields take defaults.';
schemas.Transaction=currencyRules(object({...identity,...transactionProperties,baseAmountMinor:{...minor,description:'Server-calculated CNY fen using stored original amount and exchangeRate; round half up with exact integer arithmetic.'},accountId:ref('Id'),occurredAt:ref('UtcTime'),occurredOn:ref('DateOnly'),budgetIds:array(ref('Id'),200),state:{const:'active'},refundOfId:{type:'null'},transferId:{type:'null'}}));
schemas.TransactionPage=object({items:array(ref('Transaction'),100),total:count,page:{type:'integer',minimum:1},limit:{type:'integer',minimum:1,maximum:100},hasMore:{type:'boolean'}});
const budgetProperties={name:text(40,1),amountMinor:minor,startDate:ref('DateOnly'),endDate:ref('DateOnly'),rule:enumeration(['all','category','tag','manual']),categories:{...array(enumeration(categories),20),default:[]},tags,scope:{...enumeration(['personal','all','shop']),default:'personal'},shopId:{...nullable(ref('Id')),default:null},parentId:{...nullable(ref('Id')),default:null},note:{...text(300),default:''}};
const budgetRequired=['name','amountMinor','startDate','endDate','rule'];
function budgetRules(schema) {
  schema.allOf=[
    {if:{properties:{rule:{const:'category'}},required:['rule']},then:{properties:{categories:{minItems:1}},required:['categories']},else:{properties:{categories:{maxItems:0}}}},
    {if:{properties:{rule:{const:'tag'}},required:['rule']},then:{properties:{tags:{minItems:1}},required:['tags']},else:{properties:{tags:{maxItems:0}}}},
    {if:{properties:{scope:{const:'shop'}},required:['scope']},then:{properties:{shopId:ref('Id')},required:['shopId']},else:{properties:{shopId:{type:'null'}}}},
  ];
  schema.description='Inclusive date-only period <=366 days (2000–2100); expense budgets only. Category/tag OR within selector, AND with all ancestor rules. Child period/scope must be contained by parent, no cycles, max 8 levels. Historical entries are re-evaluated; each entry counted once per budget. Manual child binding counts into manual ancestors. No payments initiated.';
  return schema;
}
schemas.BudgetCreate=budgetRules(object(budgetProperties,budgetRequired));
schemas.BudgetPatch=budgetRules(object({...budgetProperties,expectedVersion:ref('Version')},[...budgetRequired,'expectedVersion']));
schemas.Budget=budgetRules(object({...identity,...budgetProperties,currency:{const:'CNY'},spentMinor:count,remainingMinor:{type:'integer'},usedPercent:{type:'number',minimum:0},entryCount:count,status:enumeration(['not_started','healthy','warning','exceeded','ended'])}));
schemas.BudgetPage.properties.items.maxItems=200;
schemas.LedgerSummary=object({startDate:ref('DateOnly'),endDate:ref('DateOnly'),timezone:{const:'Asia/Shanghai'},currency:{const:'CNY'},refundMinor:{const:0},incomeMinor:count,expenseMinor:count,netMinor:{type:'integer'},count,daily:array(object({date:ref('DateOnly'),incomeMinor:count,expenseMinor:count}),366),categories:array(object({category:enumeration(categories),type:enumeration(['income','expense']),amountMinor:count,count}),100),tags:array(object({tag:text(20,1),expenseMinor:count,count}))});
schemas.LedgerSummary.description='All amounts are normalized CNY fen using each entry stored rate, never a naive sum of mixed original currencies. Same filters as the entry list; zero-filled daily series. Tag groups may overlap and must not be summed. Ordinary income/expense only; refundMinor is 0 while refund routes remain planned. Net flow is not account balance, inventory value or accrual profit.';
const shopProperties={name:text(40,1),description:{...text(300),default:''},kind:{...enumeration(['goods','service','mixed']),default:'goods'},color:{...enumeration(['blue','green','orange','purple']),default:'blue'},archived:{type:'boolean',default:false}};
schemas.LedgerShopCreate=object(shopProperties,['name']);
schemas.LedgerShopPatch=object({...shopProperties,expectedVersion:ref('Version')},['name','expectedVersion']);
schemas.LedgerShop=object({...identity,...shopProperties,incomeMinor:count,expenseMinor:count,profitMinor:{type:'integer'},entryCount:count});
schemas.LedgerShopPage=object({items:array(ref('LedgerShop'),100),nextCursor:{type:'null'},hasMore:{const:false}});
schemas.LedgerWorkspace=object({accounts:array(ref('LedgerAccount'),100),budgets:array(ref('Budget'),200),shops:array(ref('LedgerShop'),100),tags:array(text(20,1))});
const query=(name,schema)=>({name,in:'query',required:false,schema});
const dateQueries=[query('month',{type:'string',pattern:'^[0-9]{4}-(0[1-9]|1[0-2])$'}),query('timezone',{const:'Asia/Shanghai'}),query('startDate',ref('DateOnly')),query('endDate',ref('DateOnly'))];
const filters=[...dateQueries,query('type',{...enumeration(['all','income','expense']),default:'all'}),query('scope',{...enumeration(['all','personal','shop']),default:'all'}),query('shopId',ref('Id')),query('category',enumeration(categories)),query('tag',text(20,1)),query('search',text(100)),query('budgetId',ref('Id')),query('currency',enumeration(LEDGER_CURRENCY_CODES))];
for(const [path,parameters] of [['/api/v1/ledger/transactions',[...filters,query('page',{type:'integer',minimum:1,maximum:100000,default:1}),query('limit',{type:'integer',minimum:1,maximum:100,default:25})]],['/api/v1/ledger/summary',filters]]) {
  const op=api.paths[path].get; op.parameters=parameters;op.description='Defaults to current Shanghai month. Explicit startDate/endDate override month bounds; inclusive range <=366 days. Unknown filters rejected; shop scope requires owned shopId. budgetId lists expense entries in the complete rule intersection. Page-based deterministic occurredAt/id descending list; no cursor in this revision.';
}
const implemented=['ledgerAccountsList','transactionsList','transactionsCreate','transactionsGet','transactionsUpdate','transactionsDelete','ledgerSummaryGet','budgetsList','budgetsCreate','budgetsGet','budgetsUpdate','budgetsDelete'];
for(const row of catalog.filter(row=>implemented.includes(row.operationId))) {
  const op=api.paths[row.path][row.method.toLowerCase()]; op['x-implementation']=row.implementation='implemented'; op['x-implementation-evidence']='apps/server/src/modules/ledger/service.test.ts'; op['x-authorization']='owner only, active revocable user session';
  if(row.operationId==='budgetsList')op.parameters=[];
}
const templateGet=structuredClone(api.paths['/api/v1/ledger/transactions'].get),templateWrite=structuredClone(api.paths['/api/v1/ledger/transactions/{id}'].patch);
function operation(path,method,operationId,dataSchema,requestSchema=null,status=200,parameters=[]) {
  const base=structuredClone(method==='get'?templateGet:templateWrite);base.operationId=operationId;base.summary=operationId;base.description='Private owner ledger data; uses the same ledger service and SQLite database.';
  base.parameters=[...base.parameters.filter(p=>p.in==='header'),...parameters];
  base.responses[status]={description:'Typed success',content:{'application/json':{schema:ref(`${operationId}Response`)}}};if(status!==200)delete base.responses['200'];
  if(requestSchema)base.requestBody={required:true,content:{'application/json':{schema:ref(requestSchema)}}};else delete base.requestBody;
  schemas[`${operationId}Response`]=object({ok:{const:true},data:ref(dataSchema),meta:ref('ResponseMeta')});api.paths[path]??={};api.paths[path][method]=base;
  const row={operationId,method:method.toUpperCase(),path,module:'ledger',requestSchema,dataSchema,status,stage:'P2',exposure:'public',implementation:'implemented',idempotency:method==='get'?'not_required':'required',authorization:'owner only, active revocable user session'};
  const index=catalog.findIndex(r=>r.operationId===operationId);if(index<0)catalog.push(row);else catalog[index]=row;
}
const idParam={name:'id',in:'path',required:true,schema:ref('Id')};
operation('/api/v1/ledger/workspace','get','ledgerWorkspaceGet','LedgerWorkspace',null,200,dateQueries);
api.paths['/api/v1/ledger/workspace'].get.description='All owned budget rules with full-period spending, all shops with selected-period metrics, owner tags and all-time account balances. No writes or demo seeding on GET.';
operation('/api/v1/ledger/shops','get','ledgerShopsList','LedgerShopPage',null,200,dateQueries);
operation('/api/v1/ledger/shops','post','ledgerShopsCreate','LedgerShop','LedgerShopCreate',201);
operation('/api/v1/ledger/shops/{id}','patch','ledgerShopsUpdate','LedgerShop','LedgerShopPatch',200,[idParam]);
operation('/api/v1/ledger/shops/{id}','delete','ledgerShopsDelete','Deleted','VersionInput',200,[idParam]);
api.paths['/api/v1/ledger/shops/{id}'].delete.description='Only empty shops can be deleted. Shops with transactions or budgets must be archived. Archiving preserves data but prevents new shop entries.';
api.info['x-ledger-revision']='2026-10-03: journal-aligned ledger UI, isolated synthetic preview, nine original currencies with stored manual rates and exact CNY normalization; ordinary entries, hierarchical budgets, shop ledgers and range analytics implemented; live exchange quotes/refunds/transfers/AI queries remain planned';
writeFileSync(apiPath,JSON.stringify(api,null,2)+'\n');writeFileSync(catalogPath,JSON.stringify(catalog,null,2)+'\n');
const casesPath='contracts/examples/cases.json', cases=readJson(casesPath);
const exampleBudget={name:'本月饮食',amountMinor:50000,startDate:'2026-10-01',endDate:'2026-10-31',rule:'tag',tags:['饮食'],scope:'personal',shopId:null,parentId:null,categories:[]};
const examples=[
  {id:'ledger-tag-hierarchy-budget',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/BudgetCreate',expectedValid:true,value:exampleBudget,operationId:'budgetsCreate'},
  {id:'ledger-tag-budget-needs-selector',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/BudgetCreate',expectedValid:false,value:{...exampleBudget,tags:[]}},
  {id:'ledger-shop-budget-needs-owned-id',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/BudgetCreate',expectedValid:false,value:{...exampleBudget,scope:'shop'}},
  {id:'ledger-fx-entry',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/TransactionCreate',expectedValid:true,value:{type:'expense',amountMinor:1999,currency:'USD',exchangeRate:'7.20',occurredAt:'2026-10-02T04:00:00Z',category:'学习'},operationId:'transactionsCreate'},
  {id:'ledger-fx-missing-rate',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/TransactionCreate',expectedValid:false,value:{type:'expense',amountMinor:1000,currency:'USD',occurredAt:'2026-10-02T04:00:00Z',category:'学习'}},
  {id:'ledger-fx-zero-rate',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/TransactionCreate',expectedValid:false,value:{type:'expense',amountMinor:1000,currency:'USD',exchangeRate:'0.000000',occurredAt:'2026-10-02T04:00:00Z',category:'学习'}},
  {id:'ledger-cny-invalid-rate',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/TransactionCreate',expectedValid:false,value:{type:'expense',amountMinor:1000,currency:'CNY',exchangeRate:'7.20',occurredAt:'2026-10-02T04:00:00Z',category:'学习'}},
  {id:'ledger-shop-entry-tagged',schemaRef:'https://orulink.local/contracts/api/v1/openapi.json#/components/schemas/TransactionCreate',expectedValid:true,value:{type:'expense',amountMinor:1850,occurredAt:'2026-10-02T04:00:00Z',category:'材料包装',shopId:'shop_example',tags:['手作'],manualBudgetIds:[]},operationId:'transactionsCreate'},
];
for(const example of examples){const index=cases.cases.findIndex(c=>c.id===example.id);if(index<0)cases.cases.push(example);else cases.cases[index]=example;}
writeFileSync(casesPath,JSON.stringify(cases,null,2)+'\n');console.log('Ledger-only contract revision applied; unrelated operations preserved.');

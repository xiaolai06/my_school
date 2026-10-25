import assert from 'node:assert/strict';
import { describe,it } from 'node:test';
import { LedgerDemoStore } from './fixtures/ledger-preview.ts';
const query='startDate=2026-10-01&endDate=2026-10-31&scope=personal';
const read=(store,resource,extra='')=>store.request(`/api/v1/ledger/${resource}?${query}${extra}`);
const write=(store,resource,body,key,method='POST')=>store.request(`/api/v1/ledger/${resource}`,{method,body,headers:{'Idempotency-Key':key}});
const input={type:'expense',amountMinor:1000,currency:'USD',exchangeRate:'7.2',category:'餐饮',occurredAt:'2026-10-03T04:00:00Z'};
describe('Ledger synthetic preview (no HTTP, database or real user)',()=>{
  it('40 reusable examples have exact current/previous-month and mixed-currency totals',async()=>{
    const store=new LedgerDemoStore('2026-10-03');const summary=await read(store,'summary');assert.equal(summary.incomeMinor,204600);assert.equal(summary.expenseMinor,69100);assert.equal(summary.count,24);
    const all=await store.request('/api/v1/ledger/transactions?startDate=2026-09-01&endDate=2026-10-31&scope=all&limit=100');assert.equal(all.total,40);assert.ok(all.items.every(e=>e.ownerUserId==='demo_ledger_owner'));
    const usd=await read(store,'transactions','&currency=USD');assert.equal(usd.total,1);assert.equal(usd.items[0].amountMinor,1000);assert.equal(usd.items[0].baseAmountMinor,7200);
  });
  it('preview budgets share automatic/ancestor rules and do not add overlapping totals',async()=>{
    const workspace=await read(new LedgerDemoStore('2026-10-03'),'workspace');const byName=name=>workspace.budgets.find(b=>b.name===name);
    assert.equal(byName('本月生活预算').spentMinor,69100);assert.equal(byName('餐饮小目标').spentMinor,13800);assert.equal(byName('饮食标签预算').spentMinor,9300);assert.equal(byName('教材专项').spentMinor,17600);assert.equal(byName('教材专项').status,'exceeded');
  });
  it('create, stable replay, edit and delete all update only in-memory normalized amounts',async()=>{
    const store=new LedgerDemoStore('2026-10-03');const first=await write(store,'transactions',input,'demo_create_key');const replay=await write(store,'transactions',input,'demo_create_key');assert.equal(first.id,replay.id);assert.equal((await read(store,'summary')).expenseMinor,76300);
    const edited=await write(store,`transactions/${first.id}`,{...input,exchangeRate:'7.3',expectedVersion:1},'demo_edit_key','PATCH');assert.equal(edited.version,2);assert.equal((await read(store,'summary')).expenseMinor,76400);
    await write(store,`transactions/${first.id}`,{expectedVersion:2},'demo_delete_key','DELETE');assert.equal((await read(store,'summary')).expenseMinor,69100);
  });
  it('stale version and changed same-key input cannot corrupt the preview',async()=>{
    const store=new LedgerDemoStore('2026-10-03');const row=await write(store,'transactions',input,'demo_stale_create');await assert.rejects(write(store,`transactions/${row.id}`,{expectedVersion:4},'demo_stale_delete','DELETE'));
    await assert.rejects(write(store,'transactions',{...input,amountMinor:2000},'demo_stale_create'));assert.equal((await read(store,'summary')).expenseMinor,76300);
  });
  it('invalid category and child scope/period are refused by shared budget constraints',async()=>{
    const store=new LedgerDemoStore('2026-10-03');const budget={name:'测试目标',amountMinor:10000,rule:'category',categories:['生活费'],startDate:'2026-10-01',endDate:'2026-10-31'};
    await assert.rejects(write(store,'budgets',budget,'demo_bad_category'));
    await assert.rejects(write(store,'budgets',{...budget,rule:'all',categories:[],parentId:'demo_budget_all',endDate:'2026-11-01'},'demo_bad_period'));
    assert.equal((await read(store,'workspace')).budgets.length,4);
  });
  it('aborted operations and missing foreign-currency rates never fabricate saved data',async()=>{
    const store=new LedgerDemoStore('2026-10-03');const controller=new AbortController();controller.abort();await assert.rejects(store.request('/api/v1/ledger/workspace',{signal:controller.signal}));
    await assert.rejects(write(store,'transactions',{...input,exchangeRate:null},'demo_missing_rate'));assert.equal((await read(store,'summary')).expenseMinor,69100);
  });
});

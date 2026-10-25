// Browser connector is unavailable; bounded local preview with isolated records and no model calls.
import {chromium} from 'file:///C:/Users/win11/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import {assistantFixture} from './fixtures/assistant-runtime.mjs';
import {ledgerFilterSchema,journalFilterSchema} from '@orulink/shared';
const base=process.env.UI_BASE??'http://127.0.0.1:5181',f=await assistantFixture();
const owner=f.actors[0].userId,l=f.service.registry.ledger,j=f.service.registry.journal,day=new Date().toISOString().slice(0,10),month=day.slice(0,7),end=new Date(Date.UTC(Number(day.slice(0,4)),Number(day.slice(5,7)),0)).toISOString().slice(0,10);
const shop=l.createShop(owner,{name:'自助店铺',description:'自己的本地账本',kind:'goods',color:'green'}),budget=l.createBudget(owner,{name:'自助预算',amountMinor:80000,startDate:month+'-01',endDate:end,rule:'all'}),entry=l.createEntry(owner,{type:'expense',amountMinor:2500,category:'餐饮',note:'从管理页打开的午饭',occurredAt:new Date().toISOString()}),note=j.create(owner,{kind:'note',journalDate:day,title:'从管理页打开的随手记',content:'自己的记录正文',format:'markdown'});
const main=await(await fetch(base+'/src/main.tsx')).text(),reactUrl=main.match(/from "([^"]+\/react\.js[^"]*)"/)[1],rootUrl=main.match(/from "([^"]+\/react-dom_client\.js[^"]*)"/)[1],routerUrl=(await(await fetch(base+'/src/app/TopBar.tsx')).text()).match(/from "([^"]+react-router-dom[^"]*)"/)[1];
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true}),context=await browser.newContext({viewport:{width:1375,height:1000}}),page=await context.newPage(),errors=[];
await context.grantPermissions(['local-network-access'],{origin:base});page.on('pageerror',e=>errors.push(e.message));
await page.route('**/src/features/auth/auth-context.tsx*',r=>r.fulfill({contentType:'text/javascript',body:`export const useAuth=()=>({user:{id:${JSON.stringify(owner)},name:'隔离测试',studentNo:'qa',email:'qa@example.test'}});`}));
await page.route('**/__record_link_qa*',r=>{const initial=new URL(r.request().url()).searchParams.get('target'),component=initial.startsWith('/app/journal')?'JournalPage':'LedgerPage',file=component==='JournalPage'?'journal':'ledger';return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script type="module">import R from '/@react-refresh';R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>t=>t;window.__vite_plugin_react_preamble_installed__=true;</script><body><div id="root" style="container-type:inline-size"></div><script type="module">import React from '${reactUrl}';import ReactDOM from '${rootUrl}';import{MemoryRouter}from'${routerUrl}';import{${component}}from'/src/features/${file}/${component}.tsx';import'/src/styles/global.css';ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(MemoryRouter,{initialEntries:[${JSON.stringify(initial)}]},React.createElement(${component})));</script></body></html>`});});
await page.route('**/api/**',async r=>{const url=new URL(r.request().url()),p=url.pathname,q=Object.fromEntries(url.searchParams),filter=ledgerFilterSchema.parse({startDate:month+'-01',endDate:end,...(p.startsWith('/api/v1/ledger')?q:{})});let data;
 if(p==='/api/v1/ledger/workspace')data=l.workspace(owner,filter);
 else if(p==='/api/v1/ledger/summary')data=l.summary(owner,filter);
 else if(p==='/api/v1/ledger/transactions')data=l.list(owner,filter);
 else if(p===`/api/v1/ledger/transactions/${entry.id}`)data=l.getEntry(owner,entry.id);
 else if(p===`/api/v1/ledger/budgets/${budget.id}`)data=l.budgets(owner).find(value=>value.id===budget.id);
 else if(p==='/api/v1/journal-overview')data=j.overview(owner,q.month);
 else if(p==='/api/v1/journal-entries')data=j.list(owner,journalFilterSchema.parse(q));
 else if(p===`/api/v1/journal-entries/${note.id}`)data=j.get(owner,note.id);
 else throw new Error(`Unexpected read ${p}`);
 await r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
});
try{
 for(const [target,field,value] of [[`/app/ledger?tab=transactions&entry=${entry.id}`,'备注',entry.note],[`/app/ledger?tab=budgets&budget=${budget.id}`,'预算名称',budget.name],[`/app/ledger?tab=shops&shop=${shop.id}`,'店铺名称',shop.name]]){
  await page.goto(base+'/__record_link_qa?target='+encodeURIComponent(target));const dialog=page.getByRole('dialog');await dialog.waitFor();await dialog.getByLabel(field,{exact:true}).waitFor();assert.equal(await dialog.getByLabel(field,{exact:true}).inputValue(),value);
 }
 await page.goto(base+'/__record_link_qa?target='+encodeURIComponent(`/app/journal?entry=${note.id}`));const reader=page.getByRole('dialog');await reader.waitFor();await reader.getByText(note.title,{exact:true}).waitFor();await reader.getByText(note.content,{exact:true}).waitFor();assert.deepEqual(errors,[]);console.log('Owned entry, budget, shop edit links and journal reader links passed.');
}catch(error){console.error(errors);throw error;}finally{await browser.close();await f.close();}

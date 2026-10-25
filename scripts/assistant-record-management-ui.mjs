// Browser plugin is unavailable. Bundled Playwright tests real UI with synthetic APIs only.
import {chromium} from 'file:///C:/Users/win11/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
const base=process.env.UI_BASE??'http://127.0.0.1:5181';
const output='C:/Users/win11/.codex/visualizations/2026/10/14/01a13938-9005-78e1-bbc7-30d95ba3321f';
const main=await(await fetch(base+'/src/main.tsx')).text();
const reactUrl=main.match(/from "([^"]+\/react\.js[^"]*)"/)[1],rootUrl=main.match(/from "([^"]+\/react-dom_client\.js[^"]*)"/)[1],routerUrl=(await(await fetch(base+'/src/app/TopBar.tsx')).text()).match(/from "([^"]+react-router-dom[^"]*)"/)[1];
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><body><div id="root" style="container-type:inline-size"></div><script type="module">import React from '${reactUrl}';const{useState}=React;import ReactDOM from'${rootUrl}';const{createRoot}=ReactDOM;import{MemoryRouter}from'${routerUrl}';import{RecordManagement}from'/src/features/assistant/RecordManagement.tsx';import'/src/styles/global.css';function QA(){const[open,setOpen]=useState(false);return React.createElement('main',{style:{padding:20}},React.createElement('button',{onClick:()=>setOpen(true)},'记录管理'),open?React.createElement(RecordManagement,{userId:'qa',onClose:()=>setOpen(false),onConversationChanged:value=>{window.qaChanges.push(value)}}):null)}window.qaChanges=[];createRoot(document.getElementById('root')).render(React.createElement(MemoryRouter,null,React.createElement(QA)));</script></body></html>`;
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const context=await browser.newContext({viewport:{width:1375,height:1000}}),page=await context.newPage(),errors=[],writes=[];
await context.grantPermissions(['local-network-access'],{origin:base});
page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('409 (Conflict)'))errors.push(m.text());});
await page.route('**/__records_qa',r=>r.fulfill({contentType:'text/html',body:html}));
let deleted=false,trashed=false,recovered=false,failDelete=false,history=[];
const record={id:'task_qa',kind:'task',version:1,title:'明晚复习数学',summary:'截止 2026-10-18 20:00',url:'/tasks'};
const conversation={id:'conversation_qa',title:'语音 · 10/15 20:00 · 安排与收支',version:1,source:'robot_voice',archived:false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
const receipt={id:'draft_qa',version:1,title:'删除明晚复习数学',state:'succeeded',executionMode:'automatic',createdAt:new Date().toISOString(),committedAt:new Date().toISOString(),undo:{available:true}};
await page.route('**/api/**',async r=>{const request=r.request(),url=new URL(request.url()),path=url.pathname,method=request.method();let data;
 if(method!=='GET')writes.push({path,method,body:request.postDataJSON(),key:request.headers()['idempotency-key']});
 if(path==='/api/v1/assistant/records'){const kind=url.searchParams.get('kind');data={items:deleted?[]:[kind==='task'?record:{...record,kind,id:'transaction_qa',title:'午餐',summary:'支出 25.00 CNY · 餐饮 · 2026-10-15',url:'/ledger?tab=transactions'}],hasMore:false,nextOffset:null};}
 else if(path==='/api/v1/assistant/records/executions')data={items:history};
 else if(path.endsWith('/task/task_qa/delete')){if(failDelete){failDelete=false;await r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'VERSION_CONFLICT',message:'记录已被修改，请重新读取最新版本'}})});return;}deleted=true;history=[receipt];data=receipt;}
 else if(path.endsWith('/executions/draft_qa/undo')){deleted=false;history=[];data={...receipt,state:'undone',version:2};}
 else if(path==='/api/v1/assistant/conversations')data={items:url.searchParams.get('view')==='trash'?(trashed?[{...conversation,deletedAt:new Date().toISOString(),version:2}]:[]):trashed?[]:[{...conversation,version:recovered?3:1}]};
 else if(path.endsWith('/conversations/conversation_qa')&&method==='DELETE'){trashed=true;data={...conversation,deletedAt:new Date().toISOString(),version:2};}
 else if(path.endsWith('/conversations/conversation_qa/restore')){trashed=false;recovered=true;data={...conversation,deletedAt:null,version:3};}
 else throw new Error(`Unexpected fixture request ${method} ${path}`);
 await r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
});
try{
 await page.goto(base+'/__records_qa');await page.getByRole('button',{name:'记录管理',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByText(record.title,{exact:true}).waitFor();
 await page.screenshot({path:output+'/crud-records-desktop.png',fullPage:true});
 await dialog.getByRole('button',{name:'删除',exact:true}).click();await dialog.getByText('暂无可回退的删除记录。').waitFor({state:'hidden'});await dialog.getByRole('button',{name:'撤销删除 / 取消'}).waitFor();assert.equal(writes.filter(v=>v.path.endsWith('/delete')).length,1);assert.match(writes[0].key,/^records:/);
 await dialog.getByRole('button',{name:'撤销删除 / 取消'}).click();await dialog.getByText(record.title,{exact:true}).waitFor();assert.equal(deleted,false);
 await dialog.getByRole('button',{name:'关闭记录管理'}).click();await page.getByRole('button',{name:'记录管理',exact:true}).click();await dialog.getByText(record.title,{exact:true}).waitFor();
 failDelete=true;await dialog.getByRole('button',{name:'删除',exact:true}).click();await dialog.getByRole('alert').waitFor();await dialog.getByText(record.title,{exact:true}).waitFor();await dialog.getByRole('button',{name:'删除',exact:true}).click();await dialog.getByRole('button',{name:'撤销删除 / 取消'}).waitFor();const attempts=writes.filter(v=>v.path.endsWith('/delete'));assert.equal(attempts[1].key,attempts[2].key);
 await dialog.getByRole('button',{name:'关闭记录管理'}).click();await page.getByRole('button',{name:'记录管理',exact:true}).click();await dialog.getByRole('button',{name:'撤销删除 / 取消'}).waitFor();await dialog.getByRole('button',{name:'撤销删除 / 取消'}).click();await dialog.getByText(record.title,{exact:true}).waitFor();
 await dialog.getByRole('button',{name:'对话与回收站'}).click();await dialog.getByText(conversation.title,{exact:true}).waitFor();await dialog.getByRole('button',{name:'移入回收站'}).click();await dialog.getByText('这里还没有对话。').waitFor();await dialog.getByLabel('显示对话范围',{exact:true}).selectOption('trash');await dialog.getByRole('button',{name:'恢复对话'}).waitFor();await page.setViewportSize({width:390,height:844});await page.screenshot({path:output+'/crud-conversation-trash-mobile.png',fullPage:true});
 assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));await dialog.getByRole('button',{name:'恢复对话'}).click();await dialog.getByText('这里还没有对话。').waitFor();assert.equal((await page.evaluate(()=>window.qaChanges)).length,2);
 await dialog.getByRole('button',{name:'我的日常记录'}).click();await dialog.getByLabel('记录类型').selectOption('transaction');await dialog.getByText('午餐',{exact:true}).waitFor();await page.screenshot({path:output+'/crud-ledger-mobile.png',fullPage:true});assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));assert.equal(await dialog.getByRole('link',{name:'查看 / 修改'}).getAttribute('href'),'/app/ledger?tab=transactions');
 await dialog.getByRole('button',{name:'关闭记录管理'}).click();await page.getByRole('button',{name:'记录管理',exact:true}).focus();assert.deepEqual(errors,[]);console.log('Records, deletion retry/undo/reload, conversation trash/restore and mobile layout passed.');
}catch(error){console.error(errors);await page.screenshot({path:output+'/crud-qa-failure.png',fullPage:true});throw error;}finally{await browser.close();}

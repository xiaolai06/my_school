// Browser plugin not available. Real web UI and Agent runtime, isolated DB and local synthetic model.
import assert from 'node:assert/strict';
import express from 'express';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {assistantFixture} from './fixtures/assistant-runtime.mjs';
const output=process.env.ASSISTANT_DAILY_QA_OUTPUT??join(tmpdir(),'orulink-assistant-daily-qa');mkdirSync(output,{recursive:true});
const base=process.env.UI_BASE??'http://127.0.0.1:5181';
let f,server,browser;
const errors=[],checks=[];
try {
  f=await assistantFixture();
  await f.service.saveProfile(f.actors[0],'default',{...f.config,expectedVersion:f.profile.version,strictTools:false,streaming:false});
  f.setResponder(async(req,res,body)=>{
    const called=body.messages.some(message=>(message.tool_calls??[]).some(tool=>tool.function.name==='summary_brief_read'));
    const call={id:'ui_daily_call',type:'function',function:{name:'summary_brief_read',arguments:JSON.stringify({date:f.tomorrow,modules:['calendar','tasks'],limit:10})}};
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id:'ui_daily',object:'chat.completion',created:1,model:body.model,choices:[{index:0,message:{role:'assistant',content:called?'已查到明天的真实安排和待办，详情见来源。':null,...(!called?{tool_calls:[call]}:{})},finish_reason:called?'stop':'tool_calls'}],usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30}}));return true;
  });
  const {createAssistantRouter}=await import('../apps/server/src/modules/assistant/routes.ts');
  const app=express();app.use(express.json());app.post('/api/auth/refresh',(_req,res)=>res.json({ok:true,data:f.sessions[0]}));app.use(createAssistantRouter(f.service));
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const apiBase=`http://127.0.0.1:${server.address().port}`;
  const {chromium}=await import(pathToFileURL(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
  browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();await context.grantPermissions(['local-network-access'],{origin:base});
  page.on('pageerror',e=>errors.push(e.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  const react=(await(await fetch(base+'/src/main.tsx')).text()).match(/from "([^"]+\/react\.js[^"]*)"/)[1];
  await page.route('**/src/features/devices/RobotVoice.tsx*',route=>route.fulfill({contentType:'text/javascript',body:`import React from '${react}';export function RobotVoiceProvider({children}){return children;}export function useRobotVoice(){return {status:null,clientId:'qa',busy:false,error:'',act:async()=>true};}`}));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    const response=await route.fetch({url:apiBase+url.pathname+url.search});await route.fulfill({response});
  });
  await page.goto(base+'/app/assistant');await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();
  assert.match(await page.title(),/AI 助手/);assert.equal(await page.locator('vite-error-overlay').count(),0);
  const input=page.getByLabel('你的问题或操作要求');
  await page.getByRole('button',{name:'打开常用指令',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'常用指令',exact:true});await dialog.waitFor();
  await page.getByLabel('搜索常用指令').fill('不存在的工具');await page.getByRole('status').filter({hasText:'没有匹配的指令'}).waitFor();
  await page.getByLabel('搜索常用指令').fill('/brief');assert.equal(await dialog.locator('section button').count(),1);
  await dialog.getByRole('button',{name:/今日简报/}).click();assert.match(await input.inputValue(),/今日简报/);assert.equal(f.requests.length,0,'Choosing a shortcut does not submit automatically');
  await page.waitForFunction(()=>document.activeElement?.id==='assistant-message');checks.push('search, selection, no auto-send and composer focus');
  await input.fill('/brief');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByText('已查到明天的真实安排和待办，详情见来源。',{exact:true}).waitFor();
  const conversation=f.service.conversations(f.actors[0]).items[0],detail=f.service.detail(f.actors[0],conversation.id);
  assert.ok(detail.turns[0].toolActivity.some(tool=>tool.name==='summary.brief.read'));
  assert.ok(detail.messages.at(-1).sourceRefs.some(ref=>ref.module==='tasks'));checks.push('slash command through real Agent runtime with source receipts');
  await page.screenshot({path:join(output,'daily-assistant-desktop.png'),animations:'disabled'});
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:900});await page.getByRole('button',{name:'打开常用指令',exact:true}).click();await dialog.waitFor();
    assert.equal(await dialog.locator('section button').count(),16);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    await page.screenshot({path:join(output,`daily-shortcuts-${width}.png`),animations:'disabled'});
    await page.getByLabel('搜索常用指令').fill('写作');await dialog.getByRole('button',{name:/帮我写一段/}).click();assert.match(await input.inputValue(),/不替我发送或发布/);
    await page.getByRole('button',{name:'打开常用指令',exact:true}).click();await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  }
  checks.push('16 shortcuts, desktop/mobile, writing draft boundary and Escape');assert.deepEqual(errors,[]);
  writeFileSync(join(output,'daily-ui-report.json'),JSON.stringify({checks,errors,liveModelTested:false,hardwareTested:false},null,2));console.log(JSON.stringify({passed:true,checks,output}));
} finally {await browser?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await f?.close();}

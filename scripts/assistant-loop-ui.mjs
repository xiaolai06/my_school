/** Browser plugin unavailable; use bundled Playwright with isolated accounts and model service. */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {assistantFixture} from './fixtures/assistant-runtime.mjs';
import {protocolResponder} from './fixtures/assistant-loop.mjs';

const output=process.env.ASSISTANT_LOOP_QA_OUTPUT??join(tmpdir(),'orulink-assistant-loop-qa');mkdirSync(output,{recursive:true});
const checks=[],errors=[];let f,browser,vite,server,page;
const check=(name,value)=>{assert.ok(value,name);checks.push(name);console.log('PASS '+name);};
const shot=name=>page.screenshot({path:join(output,name+'.png')});
try{
 f=await assistantFixture();f.setResponder(protocolResponder());const actor=f.actors[0];
 await f.service.saveProfile(actor,'default',{...f.config,expectedVersion:f.profile.version,model:'fixture-loop-a',modelIds:['fixture-loop-a','fixture-loop-b'],strictTools:false,streaming:false});
 let playwright;try{playwright=await import('playwright');}catch{playwright=await import(pathToFileURL(join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);}
 const [{createServer},{default:express},{createAssistantRouter},{createAcademicRouter}]=await Promise.all([import('vite'),import('express'),import('../apps/server/src/modules/assistant/routes.ts'),import('../apps/server/src/modules/academics/routes.ts')]);
 let actorIndex=0;const app=express();app.use(express.json());app.post('/api/auth/refresh',(_req,res)=>res.json({ok:true,data:f.sessions[actorIndex]}));app.use(createAssistantRouter(f.service));app.use(createAcademicRouter(f.service.registry.academic));
 server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 vite=await createServer({root:resolve('apps/web'),configFile:resolve('apps/web/vite.config.ts'),cacheDir:join(f.temp,'node_modules','.vite'),envFile:false,mode:'test',define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('')},server:{host:'127.0.0.1',port:0,strictPort:false,proxy:{'/api':{target:`http://127.0.0.1:${server.address().port}`,changeOrigin:true}}}});await vite.listen();
 browser=await playwright.chromium.launch({executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync),headless:true});
 page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>errors.push(e.message));const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
 await page.goto(base+'/app/assistant');await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();
 await page.getByLabel('当前模型',{exact:true}).waitFor();
 check('chat header has one model selector',await page.getByLabel('当前模型',{exact:true}).count()===1&&await page.locator('header').getByLabel('当前模型',{exact:true}).isVisible());
 await page.getByLabel('当前模型',{exact:true}).click();check('all configurations share one model selector',await page.getByRole('option').count()===3);await page.getByRole('group',{name:'Campus · 日常助手',exact:true}).getByRole('option',{name:'fixture-loop-b',exact:true}).click();
 await page.getByRole('button',{name:'打开 Agent 配置'}).click();check('configuration has no module checkboxes',await page.getByLabel('课程',{exact:true}).count()===0&&await page.getByLabel('任务',{exact:true}).count()===0);check('encrypted credential stays masked and absent',await page.getByLabel('API 密钥',{exact:true}).inputValue()==='');
 await page.getByRole('button',{name:'获取模型列表',exact:true}).click();await page.getByText('已获取 4 个模型',{exact:false}).waitFor();check('discovery fills the switchable model list',await page.getByLabel('模型 ID',{exact:true}).count()===4);
 await shot('01-multiple-models-settings');await page.getByRole('button',{name:'保存并使用',exact:true}).click();await page.getByRole('heading',{name:'编辑模型配置',exact:true}).waitFor({state:'hidden'});
 await page.getByLabel('当前模型',{exact:true}).click();check('saved catalog is available outside settings',await page.getByRole('option').count()===5);await page.getByRole('group',{name:'Campus · 日常助手',exact:true}).getByRole('option',{name:'fixture-loop-b',exact:true}).click();
 await page.reload();await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();check('model choice survives refresh',(await page.getByLabel('当前模型',{exact:true}).innerText()).includes('fixture-loop-b'));
 await page.getByRole('button',{name:'打开 Agent 配置'}).click();await page.getByRole('button',{name:'复制当前配置',exact:true}).click();await page.getByLabel('配置名称',{exact:true}).fill('Responses · 常用助手');
 await page.getByLabel('调用协议',{exact:true}).click();await page.getByRole('option',{name:'Responses · 兼容协议',exact:true}).click();check('copy retains key without returning plaintext',await page.getByLabel('API 密钥',{exact:true}).inputValue()==='');
 await page.getByRole('button',{name:'保存并使用',exact:true}).click();await page.getByRole('heading',{name:'编辑模型配置',exact:true}).waitFor({state:'hidden'});const copiedSelection=await page.evaluate(owner=>localStorage.getItem(`orulink:assistant:${owner}:profile`),actor.userId);check('copied configuration becomes freely selectable',f.service.gateway.profile(actor.userId,copiedSelection).name==='Responses · 常用助手');
 await page.getByLabel('当前模型',{exact:true}).click();check('same ID from distinct providers remains distinguishable',await page.getByRole('option').count()===9);await page.getByRole('group',{name:'Responses · 常用助手',exact:true}).getByRole('option',{name:'fixture-loop-b',exact:true}).click();
 const send=async text=>{await page.getByLabel('你的问题或操作要求').fill(text);await page.getByRole('button',{name:'发送消息',exact:true}).click();};
 await send('创建连续联调任务');await page.getByRole('button',{name:'确认保存',exact:true}).waitFor({timeout:15000});check('creation shows preview without committing',!f.service.registry.academic.list('task',actor.userId,{}).some(t=>t.title==='联调连续任务'));
 await page.getByRole('button',{name:'补充或修改草稿',exact:true}).click();check('draft follow-up entry fills composer',(await page.getByLabel('你的问题或操作要求').inputValue()).includes('草稿'));
 await page.getByLabel('你的问题或操作要求').fill('补充未确认草稿的截止时间');check('pending draft allows a follow-up message',await page.getByRole('button',{name:'发送消息',exact:true}).isEnabled());await page.getByRole('button',{name:'发送消息',exact:true}).click();
 await page.waitForFunction(()=>[...document.querySelectorAll('[aria-label="操作草稿与回执"]')].some(el=>el.textContent.includes('截止时间')&&el.textContent.includes('10/08')),{},{timeout:15000});
 check('revised draft is a single confirmation card',await page.getByRole('button',{name:'确认保存',exact:true}).count()===1);await shot('02-revised-draft');
 await page.getByRole('button',{name:'确认保存',exact:true}).click();await page.getByRole('button',{name:'继续修改',exact:true}).waitFor();
 check('confirmation commits the revised task',f.service.registry.academic.list('task',actor.userId,{}).some(t=>t.title==='联调连续任务'&&t.dueAt==='2026-10-08T10:00:00.000Z'));
 await page.getByRole('button',{name:'查询最新记录',exact:true}).click();check('saved record has a direct query entry',(await page.getByLabel('你的问题或操作要求').inputValue()).includes('联调连续任务'));
 await page.getByRole('button',{name:'继续修改',exact:true}).click();check('saved record has a direct edit entry',(await page.getByLabel('你的问题或操作要求').inputValue()).includes('修改'));
 await send('多事项联调：查询刚保存的任务，修改截止和优先级，再查询其他任务');await page.getByRole('button',{name:'确认保存',exact:true}).waitFor({timeout:15000});
 await page.waitForFunction(()=>document.querySelectorAll('[aria-label="本轮事项执行计划"] li[data-state="complete"]').length===2);
 check('multi-objective progress distinguishes completed queries and pending write',await page.getByLabel('本轮事项执行计划').locator('li').count()===3&&await page.getByLabel('本轮事项执行计划').getByText('待确认保存',{exact:true}).count()===1);
 check('update preview shows the named real record',await page.getByText('操作对象',{exact:true}).isVisible()&&await page.getByRole('link',{name:/联调连续任务/}).count()>0);
 await shot('03-multiple-objectives');await page.getByRole('button',{name:'确认保存',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('[aria-label="本轮事项执行计划"] li[data-state="complete"]').length===3);
 check('confirmed update closes all plan steps',f.service.registry.academic.list('task',actor.userId,{}).some(t=>t.title==='联调连续任务'&&t.version===2&&t.priority==='high'));
 check('chosen Responses model drives real SDK tool calls',f.requests.filter(r=>r.body.model==='fixture-loop-b').every(r=>r.path.endsWith('/responses')));await shot('04-complete-desktop');
 for(const width of [768,390,320]){
  await page.setViewportSize({width,height:900});await page.waitForTimeout(150);check(`${width}px chat has no horizontal overflow`,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));check(`${width}px model switching remains available`,await page.getByLabel('当前模型',{exact:true}).isVisible());
  if(width===390)await shot('05-complete-mobile');
  await page.getByRole('button',{name:'打开 Agent 配置'}).click();check(`${width}px configuration stays within viewport`,await page.getByRole('dialog').evaluate(el=>el.getBoundingClientRect().right<=innerWidth&&el.getBoundingClientRect().left>=0));await page.getByLabel('调用协议',{exact:true}).click();check(`${width}px custom protocol menu opens in modal`,await page.getByRole('option',{name:'Responses · 兼容协议',exact:true}).isVisible());await page.keyboard.press('Escape');await page.keyboard.press('Escape');await page.getByRole('heading',{name:'编辑模型配置',exact:true}).waitFor({state:'hidden'});
 }
 await page.setViewportSize({width:1440,height:1000});
 const latest=await f.service.saveProfile(actor,null,{...f.config,name:'刚加入的新服务',model:'fixture-new-provider'});
 await page.getByLabel('当前模型',{exact:true}).click();await page.getByRole('group',{name:'刚加入的新服务',exact:true}).getByRole('option',{name:'fixture-new-provider',exact:true}).waitFor();check('opening selector refreshes newly saved models',await page.getByRole('option').count()===10);
 await page.getByLabel('当前模型搜索').fill('刚加入');check('model search filters provider and name',await page.getByRole('option').count()===1);await page.getByRole('group',{name:'刚加入的新服务',exact:true}).getByRole('option',{name:'fixture-new-provider',exact:true}).click();
 await page.getByRole('button',{name:'打开 Agent 配置'}).click();check('choosing a model also chooses its bound service',await page.getByLabel('配置名称',{exact:true}).inputValue()===latest.name&&await page.getByLabel('API 基础地址',{exact:true}).inputValue()===f.base);
 await page.getByLabel('模型服务',{exact:true}).click();await page.getByRole('option',{name:'DeepSeek · 官方服务',exact:true}).click();check('provider preset resets old model IDs and defaults',await page.getByLabel('模型 ID',{exact:true}).inputValue()===''&&await page.getByLabel('模型 ID',{exact:true}).count()===1&&await page.getByLabel('模型显示名称',{exact:true}).inputValue()==='');
 check('provider change never reuses another service key',await page.getByRole('button',{name:'获取模型列表',exact:true}).isDisabled());await page.keyboard.press('Escape');
 actorIndex=1;await page.reload();await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();check('account switch isolates models and history',await page.getByLabel('当前模型',{exact:true}).count()===0&&await page.getByRole('button',{name:'选择模型',exact:true}).isVisible()&&await page.getByText('联调连续任务',{exact:true}).count()===0);
 check('no uncaught browser error',errors.length===0);writeFileSync(join(output,'report.json'),JSON.stringify({checks,errors,provider:'local isolated protocol fixture',liveModelTested:false},null,2));console.log(`Completed ${checks.length} checks. Evidence: ${output}`);
}catch(error){if(page)await shot('failure').catch(()=>{});writeFileSync(join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));throw error;}
finally{await browser?.close();await vite?.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await f?.close();}

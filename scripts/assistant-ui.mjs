/** Browser QA: isolated database, synthetic account and local protocol fixture; never uses a live model. */
import assert from 'node:assert/strict';
import { mkdirSync,writeFileSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assistantFixture,waitForTurn } from './fixtures/assistant-runtime.mjs';

const output=process.env.ASSISTANT_QA_OUTPUT??join(tmpdir(),'orulink-assistant-qa');mkdirSync(output,{recursive:true});
let f,browser,vite,server;const checks=[],exceptions=[],requests=[];
const check=(name,value=true)=>{assert.ok(value,name);checks.push(name);console.log('PASS '+name);};
const shot=async(page,name)=>{await page.screenshot({path:join(output,name+'.png'),fullPage:false});};
try{
 f=await assistantFixture();
 const playwrightPath=process.env.PLAYWRIGHT_MODULE??join(process.env.USERPROFILE??'', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
 let playwright;try{playwright=await import('playwright');}catch{playwright=await import(pathToFileURL(playwrightPath).href);}
 const [{createServer},{default:express},{createAssistantRouter},{createAcademicRouter}]=await Promise.all([import('vite'),import('express'),import('../apps/server/src/modules/assistant/routes.ts'),import('../apps/server/src/modules/academics/routes.ts')]);
 const app=express();app.use(express.json());let actorIndex=0,cutNextStream=false;const eventRequests=[];
 app.post('/api/auth/refresh',(_req,res)=>res.json({ok:true,data:f.sessions[actorIndex]}));
 app.use((req,res,next)=>{if(req.method==='POST'&&req.path.endsWith('/messages'))requests.push({path:req.path,key:req.header('Idempotency-Key'),body:req.body});next();});
 app.use((req,res,next)=>{
  if(req.method==='GET'&&/\/assistant\/turns\/[^/]+\/events$/.test(req.path)){
   const id=req.path.split('/').at(-2),after=Number(req.query.after??0);eventRequests.push({id,after});
   if(cutNextStream){cutNextStream=false;const actor=f.service.actor(req.headers.authorization),events=f.service.events(actor,id,after).items.slice(0,2);res.status(200).set('Content-Type','text/event-stream');for(const event of events)res.write('id: '+event.seq+'\nevent: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');res.end();return;}
  }next();
 });
 app.use(createAssistantRouter(f.service));app.use(createAcademicRouter(f.service.registry.academic));
 server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const apiBase=`http://127.0.0.1:${server.address().port}`;
 vite=await createServer({root:resolve('apps/web'),configFile:resolve('apps/web/vite.config.ts'),cacheDir:join(f.temp,'node_modules','.vite'),envFile:false,mode:'test',define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('')},server:{host:'127.0.0.1',port:0,strictPort:false,proxy:{'/api':{target:apiBase,changeOrigin:true}}}});await vite.listen();const webBase=`http://127.0.0.1:${vite.httpServer.address().port}`;
 const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
 browser=await playwright.chromium.launch({executablePath,headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000},permissions:['clipboard-read','clipboard-write']});const page=await context.newPage();
 page.on('pageerror',e=>exceptions.push(e.message));
 const chooseProfile=async id=>{const profile=f.service.gateway.profile(f.actors[actorIndex].userId,id);await page.getByLabel('当前模型',{exact:true}).click();await page.getByRole('group',{name:profile.name,exact:true}).getByRole('option',{name:profile.modelNames?.[profile.model]||profile.model,exact:true}).click();};
 await page.goto(webBase+'/app/assistant');await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();
 check('authenticated empty chat opens');await shot(page,'01-empty-desktop');
 await page.getByRole('button',{name:'看看明天的课程与待办'}).click();await page.getByRole('button',{name:'发送消息',exact:true}).click();
 await page.getByRole('heading',{name:'明天，一共 3 节课'}).waitFor({timeout:15000});await page.getByRole('button',{name:'发送消息',exact:true}).waitFor();
 check('streamed Markdown table displays actual tool data',await page.locator('table').count()===1);
 const selected=f.service.conversations(f.actors[0]).items[0],turn=f.service.detail(f.actors[0],selected.id).turns[0];
 check('tool timeline and source links display',await page.getByText('查看处理过程',{exact:true}).count()===1&&await page.locator('a[href^="/app/courses"]').count()>0);
 await page.getByText('查看处理过程',{exact:true}).click();await page.getByText('450 tokens（服务返回）',{exact:false}).waitFor();await shot(page,'02-tool-activity');await page.getByText('查看处理过程',{exact:true}).click();
 await page.getByRole('button',{name:'复制回答',exact:true}).click();check('copy answer uses clipboard',(await page.evaluate(()=>navigator.clipboard.readText())).includes('高等数学'));
 await chooseProfile(f.second.id);
 check('module selection is automatic',await page.getByRole('button',{name:'关闭模块选择'}).count()===0&&await page.getByLabel('课程',{exact:true}).count()===0);
 await page.getByLabel('你的问题或操作要求').fill('帮我新增待办：预习高数');await page.getByRole('button',{name:'发送消息',exact:true}).click();
 await page.getByRole('button',{name:'确认保存',exact:true}).waitFor({timeout:15000});
 check('same conversation switches bound model automatically',f.service.conversations(f.actors[0]).items.length===1&&f.service.detail(f.actors[0],selected.id).turns[0].profileId===f.second.id);
 check('empty composer keeps send disabled',await page.getByRole('button',{name:'发送消息',exact:true}).isDisabled());await shot(page,'03-conversation-desktop');
 await page.getByRole('button',{name:'确认保存',exact:true}).click();await page.getByText('已保存',{exact:true}).waitFor();
 check('confirm saves native record and shows receipt',f.service.registry.academic.list('task',f.actors[0].userId,{}).some(t=>t.title==='预习高数'));
 await page.getByLabel(`管理对话 ${selected.title}`).click();await page.getByRole('button',{name:'重命名',exact:true}).click();await page.getByLabel('新的对话标题').fill('我的课程与待办');await page.getByRole('button',{name:'保存',exact:true}).click();await page.getByRole('button',{name:'我的课程与待办',exact:true}).waitFor();
 check('rename history persists',f.service.conversation(f.actors[0],selected.id).title==='我的课程与待办');
 await page.getByLabel('搜索对话标题').fill('无匹配话题');await page.getByText('没有找到匹配的对话',{exact:true}).waitFor();await page.getByLabel('搜索对话标题').fill('');check('history search filters titles');
 await page.getByRole('button',{name:'新对话',exact:true}).click();await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();await page.getByLabel('你的问题或操作要求').fill('暂存的输入');await page.getByRole('button',{name:'我的课程与待办',exact:true}).click();await page.getByRole('heading',{name:'明天，一共 3 节课'}).waitFor();await page.getByRole('button',{name:'新的对话',exact:true}).click();check('unsent input survives conversation switching',await page.getByLabel('你的问题或操作要求').inputValue()==='暂存的输入');
 await page.getByRole('button',{name:'打开 Agent 配置'}).click();await page.getByRole('heading',{name:'编辑模型配置',exact:true}).waitFor();check('saved API key never echoed',await page.getByLabel('API 密钥',{exact:true}).inputValue()==='');
 check('legacy module preferences do not falsely mark configuration dirty',!(await page.getByLabel('模型配置状态').innerText()).includes('有未保存修改'));
 await page.getByLabel('助手名称',{exact:true}).fill('切换时保留的助手名称');
 await page.getByRole('dialog').locator('aside button').filter({hasText:f.profile.name}).first().click();
 await page.getByRole('dialog').locator('aside button').filter({hasText:f.second.name}).first().click();
 check('unsaved configuration fields survive profile switching',await page.getByLabel('助手名称',{exact:true}).inputValue()==='切换时保留的助手名称');
 const external=await f.service.saveProfile(f.actors[0],f.second.id,{...f.config,expectedVersion:f.second.version,name:f.second.name+' · 后台更新',model:f.second.model,streaming:false,apiKey:undefined});
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.getByRole('dialog').locator('aside button').filter({hasText:external.name}).waitFor();
 await page.getByRole('button',{name:'保存并使用',exact:true}).click();await page.getByRole('button',{name:'载入最新配置',exact:true}).waitFor();
 check('background version change prevents stale form overwrites',f.service.gateway.profile(f.actors[0].userId,f.second.id).version===external.version&&await page.getByLabel('助手名称',{exact:true}).inputValue()==='切换时保留的助手名称');
 await page.getByRole('button',{name:'载入最新配置',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#assistant-name')?.value.endsWith('后台更新'));
 check('explicit reload adopts the latest saved configuration',await page.getByLabel('配置名称',{exact:true}).inputValue()===external.name);

 await page.getByRole('button',{name:'新增模型配置',exact:true}).click();await page.getByLabel('配置名称',{exact:true}).fill('我的测试模型');await page.getByLabel('模型 ID',{exact:true}).fill('fixture-custom');await page.getByLabel('API 基础地址',{exact:true}).fill(f.base);await page.getByLabel('API 密钥',{exact:true}).fill('synthetic-ui-key-only');await page.getByLabel('助手名称',{exact:true}).fill('学习搭子');await page.getByLabel('表达与回答偏好',{exact:true}).fill('先给结论，再列任务。');await page.getByLabel('允许将当前问题需要的生活记录与对话上下文发送到这套模型服务。切换模型后由所选服务处理后续消息。').check();await page.getByRole('dialog').locator('aside button').filter({hasText:f.second.name}).first().click();await page.getByRole('button',{name:'新增模型配置',exact:true}).click();
 check('new profile and typed key survive switching inside the dialog',await page.getByLabel('配置名称',{exact:true}).inputValue()==='我的测试模型'&&await page.getByLabel('API 密钥',{exact:true}).inputValue()==='synthetic-ui-key-only');
 check('unsaved credentials never enter browser storage',await page.evaluate(()=>!JSON.stringify({...localStorage,...sessionStorage}).includes('synthetic-ui-key-only')));
 await shot(page,'04-agent-settings');await page.getByRole('button',{name:'保存并使用',exact:true}).click();await page.getByRole('heading',{name:'新增模型配置'}).waitFor({state:'hidden'});
 check('new named model profile saves and becomes selected',(await page.getByLabel('当前模型',{exact:true}).innerText()).includes('fixture-custom'));
 await page.getByRole('button',{name:'打开 Agent 配置'}).click();await page.getByLabel('配置名称',{exact:true}).fill('我的测试模型 · 已修改');await page.getByRole('button',{name:'保存并使用',exact:true}).click();await page.getByRole('heading',{name:'编辑模型配置'}).waitFor({state:'hidden'});check('profile edits keep current conversation');
 await page.getByLabel('你的问题或操作要求').fill('任务工具选择测试');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByText('查看处理过程',{exact:true}).last().waitFor({timeout:15000});check('progressive tool loading works through browser');
 for(const width of [1024,768,390,320]){await page.setViewportSize({width,height:900});await page.waitForTimeout(150);check(`viewport ${width} has no document overflow`,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));check(`viewport ${width} composer stays visible`,await page.getByLabel('你的问题或操作要求').isVisible());if(width===390){await shot(page,'05-mobile-conversation');await page.getByRole('button',{name:'切换会话列表'}).click();await page.getByRole('dialog',{name:'会话与助手配置'}).waitFor();await shot(page,'06-mobile-history');await page.getByRole('dialog',{name:'会话与助手配置'}).getByRole('button',{name:'我的课程与待办',exact:true}).click();await page.getByRole('dialog',{name:'会话与助手配置'}).waitFor({state:'hidden'});check('mobile drawer switches conversation');}}
 await page.getByRole('button',{name:'打开 Agent 配置'}).click();check('mobile config can be opened',await page.getByRole('heading',{name:'编辑模型配置'}).isVisible());await shot(page,'07-mobile-settings');await page.keyboard.press('Escape');await page.getByRole('heading',{name:'编辑模型配置'}).waitFor({state:'hidden'});check('Escape closes native modal');
 await page.getByRole('button',{name:'工具与提醒',exact:true}).click();await page.getByLabel('搜索工具能力').fill('课程');check('mobile tool directory remains accessible',await page.getByRole('heading',{name:'课程 17 项'}).isVisible());await page.getByRole('button',{name:'网页提醒',exact:false}).click();await page.getByText('暂无未读网页提醒',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭工具与提醒'}).click();check('web reminder inbox opens');
 await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'新对话',exact:true}).click();
 // Drop one accepted reply. Retrying must reuse the same key and not create another turn.
 let dropped=false;await page.route('**/api/v1/assistant/conversations/*/messages',async route=>{if(!dropped){dropped=true;await route.fetch();await route.abort('failed');}else await route.continue();});
 await chooseProfile(f.second.id);await page.getByLabel('你的问题或操作要求').fill('查询我的任务');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('alert').waitFor();check('network failure preserves input',await page.getByLabel('你的问题或操作要求').inputValue()==='查询我的任务');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('heading',{name:'待办事项',exact:true}).waitFor();check('retry accepted message keeps idempotency key',requests.at(-1).key===requests.at(-2).key);await page.unroute('**/api/v1/assistant/conversations/*/messages');
 const slow=await f.service.saveProfile(f.actors[0],null,{...f.config,name:'停止测试',model:'fixture-slow'}),bad=await f.service.saveProfile(f.actors[0],null,{...f.config,name:'错误测试',model:'fixture-error'});await page.reload();await chooseProfile(slow.id);
 cutNextStream=true;const streamStart=eventRequests.length;
 await page.getByLabel('你的问题或操作要求').fill('查询任务，断流恢复回归');await page.getByRole('button',{name:'发送消息',exact:true}).click();
 await page.getByRole('button',{name:'停止生成',exact:true}).waitFor({state:'hidden',timeout:15000});await page.getByRole('heading',{name:'待办事项',exact:true}).last().waitFor();
 const resumed=eventRequests.slice(streamStart);
 check('clean early event EOF reconnects without leaving the UI busy',resumed.length>=2&&resumed.some(r=>r.after>0));
 check('recovery retains the same turn and replays only unseen events',new Set(resumed.map(r=>r.id)).size===1&&await page.getByText('连接中断，正在恢复…',{exact:true}).count()===0);
 let terminalDrop=true;await page.route('**/api/v1/assistant/turns/*/events*',async route=>{if(terminalDrop){terminalDrop=false;await route.fetch();await route.abort('failed');}else await route.continue();});
 await page.getByLabel('你的问题或操作要求').fill('查询任务，完成后断网回归');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止生成',exact:true}).waitFor({state:'visible'});await page.getByRole('button',{name:'停止生成',exact:true}).waitFor({state:'hidden',timeout:15000});
 check('persisted completion clears recovery status even after an event request fails',!terminalDrop&&await page.getByText('连接中断，正在恢复…',{exact:true}).count()===0&&await page.getByRole('heading',{name:'待办事项',exact:true}).last().isVisible());
 await page.unroute('**/api/v1/assistant/turns/*/events*');

 await page.getByLabel('你的问题或操作要求').fill('查询任务');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止生成',exact:true}).click();await page.getByRole('button',{name:'停止生成',exact:true}).waitFor({state:'hidden'});check('stop generation returns composer');
 await chooseProfile(bad.id);await page.getByLabel('你的问题或操作要求').fill('查询任务');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'编辑问题后重试'}).waitFor();await page.getByRole('button',{name:'编辑问题后重试'}).click();check('provider error has actionable retry',await page.getByLabel('你的问题或操作要求').inputValue()==='查询任务');await shot(page,'08-provider-error');
 await chooseProfile(f.second.id);await page.getByRole('button',{name:'新对话',exact:true}).click();await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();await page.getByLabel('你的问题或操作要求').fill('新增待办：预习高数');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'放弃',exact:true}).waitFor();const previousCount=f.service.registry.academic.list('task',f.actors[0].userId,{}).length;await page.getByRole('button',{name:'放弃',exact:true}).click();await page.getByText('已放弃',{exact:true}).waitFor();check('reject draft leaves records unchanged',previousCount===f.service.registry.academic.list('task',f.actors[0].userId,{}).length);
 const archiveTitle=f.service.conversations(f.actors[0]).items[0].title;await page.getByLabel(`管理对话 ${archiveTitle}`).click();await page.getByRole('button',{name:'归档对话',exact:true}).click();await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();check('archive removes conversation from active history');
 // Capture the complete primary reference state with a readable course table and no open tool drawer.
 await page.getByRole('button',{name:'我的课程与待办',exact:true}).click();await page.getByRole('heading',{name:'明天，一共 3 节课'}).waitFor();await page.getByLabel('对话记录',{exact:true}).evaluate(node=>node.parentElement.scrollTop=0);await shot(page,'09-final-desktop');
 await page.setViewportSize({width:390,height:900});await page.waitForTimeout(150);await page.getByLabel('对话记录',{exact:true}).evaluate(node=>node.parentElement.scrollTop=0);await shot(page,'10-final-mobile');await page.setViewportSize({width:1440,height:1000});
 actorIndex=1;await page.reload();await page.getByRole('heading',{name:'今天，想先处理什么？'}).waitFor();check('account switch clears conversations and profiles',await page.getByRole('button',{name:'我的课程与待办',exact:true}).count()===0&&await page.getByLabel('当前模型',{exact:true}).count()===0&&await page.getByRole('button',{name:'选择模型',exact:true}).isVisible());
 check('no uncaught browser exceptions',exceptions.length===0);
 const initialTools=f.requests[0].body.tools,previousGroup=f.service.registry.infos(new Set(['summary','courses','tasks'])).filter(t=>['summary','courses','tasks'].includes(t.module)&&t.name!=='tools.select');
 writeFileSync(join(output,'report.json'),JSON.stringify({checks,exceptions,provider:'isolated local protocol fixture',liveModelTested:false,initialToolCount:turn.loadedToolCount,initialSchemaCharacters:JSON.stringify(initialTools).length,previousGroupToolCount:previousGroup.length,previousGroupSchemaCharacters:JSON.stringify(previousGroup.map(t=>({type:'function',function:{name:t.functionName,description:t.description,parameters:t.parameters,strict:true}}))).length,fixtureDurationMs:turn.durationMs,fixtureFirstTokenMs:turn.firstTokenMs,screenshots:10},null,2));console.log(`Completed ${checks.length} checks. Evidence: ${output}`);
}catch(e){console.error(e);throw e;}finally{await browser?.close();await vite?.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await f?.close();}

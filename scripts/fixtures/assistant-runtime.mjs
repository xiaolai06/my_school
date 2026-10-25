import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname,basename,resolve } from 'node:path';
import http from 'node:http';
export async function assistantFixture(){
 const temp=mkdtempSync(join(tmpdir(),'orulink-assistant-'));
 Object.assign(process.env,{NODE_ENV:'test',DATABASE_FILE:':memory:',JWT_ACCESS_SECRET:'assistant-fixture-access-secret-only',JWT_REFRESH_SECRET:'assistant-fixture-refresh-secret-only',ASSISTANT_KEY_FILE:join(temp,'assistant.key'),ASSISTANT_ALLOW_LOCAL_API:'true'});
 const [{openDatabase,createDatabaseAccess},{createAuthRepository},{issueTokens},{AssistantService},shared]=await Promise.all([import('../../apps/server/src/db/index.ts'),import('../../apps/server/src/modules/auth/auth.repository.ts'),import('../../apps/server/src/lib/jwt.ts'),import('../../apps/server/src/modules/assistant/service.ts'),import('@orulink/shared')]);
 const db=openDatabase(':memory:'),database=createDatabaseAccess(db),repo=createAuthRepository(database),service=new AssistantService(database,{startSchedulers:false});
 const users=['林同学','周同学'].map((name,i)=>repo.insertUser({name,studentNo:`20268899${i}`,email:`assistant${i}@example.test`,phone:`1399999120${i}`,passwordHash:'synthetic-not-real-credentials'}));
 const tokens=users.map(u=>{const t=issueTokens({id:u.id,studentNo:u.student_no,email:u.email});repo.insertRefreshToken({userId:u.id,sessionId:t.sessionId,jti:t.refreshJti,token:t.refreshToken,expiresAt:new Date(t.refreshExpiresAt),ipAddress:null,userAgent:null});return t;});
 const actors=tokens.map(t=>service.actor(`Bearer ${t.accessToken}`));
 const sessions=users.map((u,i)=>({accessToken:tokens[i].accessToken,accessTokenExpiresAt:tokens[i].accessExpiresAt,user:{id:u.id,name:u.name,studentNo:u.student_no,email:u.email,phone:u.phone,avatarUrl:null,status:'active',emailVerified:false,createdAt:u.created_at}}));
 const today=shared.academicLocalParts(new Date().toISOString(),'Asia/Shanghai').date,tomorrow=shared.addAcademicDays(today,1),academic=service.registry.academic;
 const monday=shared.addAcademicDays(today,1-shared.academicWeekday(today));
 const term=academic.create('term',users[0].id,{name:'秋季学期',startsOn:monday,endsOn:shared.addAcademicDays(monday,84),teachingWeekStart:monday,timezone:'Asia/Shanghai'});
 for(const [name,startLocalTime,endLocalTime,location] of [['高等数学','08:00','09:50','教学楼 301'],['大学英语','10:10','12:00','文科楼 102'],['数据结构','14:00','15:50','理科楼 405']])academic.create('course',users[0].id,{termId:term.id,name,teacherNote:'测试老师',location,rules:[{weekday:shared.academicWeekday(tomorrow),startLocalTime,endLocalTime,startWeek:1,endWeek:12,weekParity:'all',location}]});
 academic.create('task',users[0].id,{title:'完成数据结构实验报告',plannedDate:tomorrow,dueAt:tomorrow+'T10:00:00.000Z'});
 academic.create('task',users[0].id,{title:'整理大学英语复习资料',plannedDate:tomorrow});
 academic.create('task',users[1].id,{title:'其他账号不可见的任务'});
 const requests=[];let responder=null;
 const provider=http.createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url.endsWith('/models')){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:['fixture-campus','fixture-light','fixture-loop-a','fixture-loop-b'].map(id=>({id,owned_by:'isolated-fixture'}))}));return;}
  let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw),messages=body.messages??body.input??[],lastUser=[...messages].reverse().find(m=>m.role==='user'),input=typeof lastUser?.content==='string'?lastUser.content:JSON.stringify(lastUser?.content??'');
  requests.push({path:req.url,body});
  if(responder&&await responder(req,res,body))return;
  if(body.model==='fixture-error'){res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture-only-secret-must-not-escape',type:'authentication_error',code:'invalid_api_key'}}));return;}
  if(body.model==='fixture-slow')await new Promise(r=>setTimeout(r,2000));
  const names=(body.tools??[]).map(t=>t.function?.name??t.name),toolMessages=messages.filter(m=>m.role==='tool'),previousTools=messages.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls??[]).map(t=>t.function.name);
  let tool=null,text='';
  const selectTest=input.includes('工具选择测试');
  if(selectTest&&!previousTools.includes('tools_select'))tool={name:'tools_select',arguments:{names:['summary.day.read']}};
  else if(selectTest&&!previousTools.includes('summary_day_read'))tool={name:'summary_day_read',arguments:{date:tomorrow,modules:['tasks']}};
  // This older fixture deliberately exercises the retained confirmation API.
  // The default direct-write catalog is covered by assistant-direct.test.mjs.
  else if(/新增|添加|预习高数/.test(input)&&!names.includes('tasks_create_draft')&&!previousTools.includes('tasks_create_draft'))tool={name:'tools_select',arguments:{names:['tasks.create_draft']}};
  else if(/新增|添加|预习高数/.test(input)&&!previousTools.includes('tasks_create_draft'))tool={name:'tasks_create_draft',arguments:{data:{title:'预习高数',plannedDate:tomorrow},references:[]}};
  else if(!selectTest&&!/新增|添加|预习高数/.test(input)&&names.includes('courses_day_read')&&!previousTools.includes('courses_day_read'))tool={name:'courses_day_read',arguments:{date:tomorrow}};
  else if(!selectTest&&!/新增|添加|预习高数/.test(input)&&names.includes('tasks_list')&&!previousTools.includes('tasks_list'))tool={name:'tasks_list',arguments:{view:'all',limit:20}};
  else if(/新增|添加|预习高数/.test(input))text='已为你准备 **预习高数** 的待办草稿。请核对下面的内容，确认后保存。';
  else {
   const values=toolMessages.map(m=>{try{return JSON.parse(m.content);}catch{return {};}}),courses=values.find(v=>v.data?.items?.[0]?.occurrenceId)?.data.items??[],tasks=values.find(v=>v.data?.items?.[0]?.kind)?.data.items??[];
   text=(courses.length?'## 明天，一共 '+courses.length+' 节课\n\n| 时间 | 课程 | 地点 |\n| --- | --- | --- |\n'+courses.map(c=>`| ${new Date(c.time.startsAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'})} | ${c.title} | ${c.location} |`).join('\n')+'\n\n':'')+'### 待办事项\n\n'+(tasks.length?tasks.map(t=>'- '+t.title).join('\n'):'本次查询已完成，请查看已有记录。');
  }
  if(req.url.endsWith('/responses')){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:'resp_fixture',object:'response',created_at:Math.floor(Date.now()/1000),status:'completed',model:body.model,output:[{id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Responses 协议连接完成。',annotations:[]}]}],usage:{input_tokens:44,output_tokens:16,total_tokens:60,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}}));return;}
  if(tool&&!names.includes(tool.name)){res.writeHead(422,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture expected tool not loaded '+tool.name}}));return;}
  const base={id:'chatcmpl_fixture',object:'chat.completion',created:Math.floor(Date.now()/1000),model:body.model};
  if(!body.stream){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({...base,choices:[{index:0,message:{role:'assistant',content:tool?null:text,...(tool?{tool_calls:[{id:'call_'+tool.name,type:'function',function:{name:tool.name,arguments:JSON.stringify(tool.arguments)}}]}:{})},finish_reason:tool?'tool_calls':'stop'}],usage:{prompt_tokens:120,completion_tokens:30,total_tokens:150}}));return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const chunk=(delta,finish_reason=null,usage)=>res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:usage?[]:[{index:0,delta,finish_reason}],...(usage?{usage}:{})})+'\n\n');
  chunk({role:'assistant'});
  if(tool){chunk({tool_calls:[{index:0,id:'call_'+tool.name,type:'function',function:{name:tool.name,arguments:JSON.stringify(tool.arguments)}}]});chunk({},'tool_calls');}
  else {for(const part of text.match(/.{1,16}|\n/gs)??[]){if(res.destroyed)return;chunk({content:part});await new Promise(r=>setTimeout(r,12));}chunk({},'stop');}
  chunk({},null,{prompt_tokens:120,completion_tokens:30,total_tokens:150});res.end('data: [DONE]\n\n');
 });
 provider.listen(0,'127.0.0.1');await new Promise(r=>provider.once('listening',r));const base=`http://127.0.0.1:${provider.address().port}/v1`;
 const config={expectedVersion:0,name:'Campus · 日常助手',agentName:'拾光助手',instructions:'回答优先使用清晰的表格。',apiBaseUrl:base,model:'fixture-campus',protocol:'chat_completions',strictTools:true,streaming:true,apiKey:'synthetic-test-key-only',enabledModules:['summary','courses','tasks','calendar','projects','resources','journal'],processingConsent:true};
 const profile=await service.saveProfile(actors[0],'default',config);
 const second=await service.saveProfile(actors[0],null,{...config,name:'轻量助手',model:'fixture-light',streaming:false});
 return {temp,db,database,service,users,tokens,actors,sessions,requests,base,config,profile,second,today,tomorrow,setResponder(handler){responder=handler;},async close(){await service.shutdown();provider.closeAllConnections();await new Promise(r=>provider.close(r));db.close();if(dirname(resolve(temp))!==resolve(tmpdir())||!basename(temp).startsWith('orulink-assistant-'))throw new Error('Unexpected fixture cleanup path');rmSync(temp,{recursive:true,force:true});}};
}
export async function waitForTurn(service,actor,id){for(let n=0;n<200;n++){const turn=service.turn(actor,id);if(!['queued','planning'].includes(turn.state))return turn;await new Promise(r=>setTimeout(r,25));}throw new Error('Fixture turn timed out');}

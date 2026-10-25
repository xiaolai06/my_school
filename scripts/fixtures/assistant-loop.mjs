export function protocolResponder() {
 let callSeq=0;
 return async(req,res,body)=>{
  if(!body.model.startsWith('fixture-loop'))return false;
  const responses=req.url.endsWith('/responses'),messages=body.messages??body.input??[];
  if(!responses&&messages.some(message=>message.tool_calls?.length&&message.reasoning_content!==`isolated reasoning for ${message.tool_calls[0].id}`))throw new Error('Provider reasoning was not replayed for a tool response');
  const input=JSON.stringify([...messages].reverse().find(m=>m.role==='user')?.content??'');
  const calls=responses?messages.filter(m=>m.type==='function_call').map(m=>({id:m.call_id,name:m.name})):messages.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls??[]).map(m=>({id:m.id,name:m.function.name}));
  const values=(responses?messages.filter(m=>m.type==='function_call_output').map(m=>({id:m.call_id,text:m.output})):messages.filter(m=>m.role==='tool').map(m=>({id:m.tool_call_id,text:m.content}))).map(m=>({name:calls.find(c=>c.id===m.id)?.name,value:JSON.parse(m.text)}));
  const context=values.find(v=>v.name==='context_records')?.value.data;
  const record=context?.items.find(item=>item.record.title==='联调连续任务')?.record;
  const draft=context?.drafts[0];
  const steps=[{id:'read',title:'查询刚保存的任务',module:'tasks',action:'read',dependsOn:[]},{id:'edit',title:'修改截止时间与优先级',module:'tasks',action:'update',dependsOn:['read']},{id:'other',title:'查询其他待办',module:'tasks',action:'read',dependsOn:[]}];
  if(input.includes('失败事项')&&calls.some(call=>call.name==='work_step')){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'isolated provider failure'}}));return true;}
  let flow;
  if(input.includes('失败事项'))flow=[()=>({name:'work_plan',args:{steps}}),()=>({name:'work_step',args:{id:'read',state:'running'}})];
  else if(input.includes('补充未确认'))flow=[()=>({name:'context_records',args:{query:'联调连续任务'}}),()=>({name:'actions_revise_draft',args:{draftId:draft.id,expectedVersion:draft.version,argumentsJson:JSON.stringify({...draft.arguments,data:{...draft.arguments.data,description:'搜索暗号 alpha 高数复习',dueAt:'2026-10-08T18:00:00+08:00'}})}})];
  else if(input.includes('多事项联调'))flow=[
   ()=>({name:'work_plan',args:{steps}}),()=>({name:'work_step',args:{id:'read',state:'running'}}),()=>({name:'context_records',args:{query:'联调连续任务'}}),()=>({name:'tasks_get',args:{id:record.id}}),()=>({name:'work_step',args:{id:'read',state:'complete'}}),()=>({name:'work_step',args:{id:'edit',state:'running'}}),()=>({name:'tasks_update_draft',args:{id:record.id,expectedVersion:record.version,fields:['dueAt','priority'],changes:{dueAt:'2026-10-09T18:00:00+08:00',priority:'high'}}}),()=>({name:'work_step',args:{id:'other',state:'running'}}),()=>({name:'tasks_list',args:{q:'数据结构',limit:10}}),()=>({name:'work_step',args:{id:'other',state:'complete'}})
  ];
  else flow=[()=>({name:'tasks_create_draft',args:{data:{title:'联调连续任务'},references:[]}})];
  const substantive=calls.filter(c=>c.name!=='tools_select').length;
  const wanted=substantive<flow.length?flow[substantive]():null,names=(body.tools??[]).map(t=>t.function?.name??t.name);
  let next=wanted;
  if(next&&!names.includes(next.name))next={name:'tools_select',args:{names:['context.records','actions.revise_draft','work.plan','work.step','tasks.get','tasks.list','tasks.create_draft','tasks.update_draft']}};
  const text=wanted?'':'已按事项整理，修改等待页面确认；正式记录以保存回执为准。';
  const id=`call_loop_${++callSeq}`;
  let payload;
  if(responses)payload={id:`resp_${callSeq}`,object:'response',created_at:Math.floor(Date.now()/1000),status:'completed',model:body.model,output:next?[{id:`fc_${callSeq}`,type:'function_call',call_id:id,name:next.name,arguments:JSON.stringify(next.args),status:'completed'}]:[{id:`msg_${callSeq}`,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}],usage:{input_tokens:100,output_tokens:20,total_tokens:120,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
  else payload={id:`chatcmpl_${callSeq}`,object:'chat.completion',created:Math.floor(Date.now()/1000),model:body.model,choices:[{index:0,message:{role:'assistant',content:next?null:text,...(next?{reasoning_content:`isolated reasoning for ${id}`,tool_calls:[{id,type:'function',function:{name:next.name,arguments:JSON.stringify(next.args)}}]}:{})},finish_reason:next?'tool_calls':'stop'}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}};
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(payload));return true;
 };
}

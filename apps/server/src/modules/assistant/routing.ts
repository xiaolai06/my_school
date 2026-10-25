import type { AssistantModule } from '@orulink/shared';
import type { BusinessToolRegistry, ToolContext } from './tools.js';
import { lifeModules,focusSceneIntent } from './life.js';

export const controlTools=['tools.activate_modules','tools.select','actions.batch_draft'];
export function musicIntent(input:string):'play'|'next'|'stop'|'status'|'list'|null {
 const topic=/放(?:首|一首)?歌|听歌|音乐|来首|来一首|换一首|再来一首|下一首|雨声|音效|庆祝|播放.{0,8}(歌|曲)/.test(input);
 if(!topic)return null;
 if(/停(?:止|掉|下)?|别放|不放|不要放|不想听|不要听|别播|关闭|关掉/.test(input))return 'stop';
 if(/换一首|再来一首|下一首/.test(input))return 'next';
 if(/状态|在放什么|正在放|放的什么|播放进度/.test(input))return 'status';
 if(/有哪些|有什么|能放什么|曲库|歌单|查找|搜索/.test(input))return 'list';
 return 'play';
}
export function chooseModules(input:string,allowed:Set<AssistantModule>,selected:AssistantModule[]|null,previous:AssistantModule[]=[],hasFocus=false){
 const candidates=selected?.length?selected.filter(v=>v!=='summary'):lifeModules(input,previous).filter(module=>module!=='summary'&&allowed.has(module));
 if(!selected?.length&&allowed.has('focus')&&focusSceneIntent(input,hasFocus)&&!candidates.includes('focus'))candidates.unshift('focus');
 return [...new Set<AssistantModule>(['summary',...(candidates.length?candidates:['calendar','tasks'] as AssistantModule[])])].filter(v=>allowed.has(v)).slice(0,3);
}
/** Small initial schemas; more specific schemas are discovered from a concise module index. */
export function loadStarterTools(registry:BusinessToolRegistry,ctx:ToolContext,input=''){
 ctx.loadedTools.clear();controlTools.forEach(name=>ctx.loadedTools.add(name));if(ctx.followUp)ctx.loadedTools.add('context.records');
 if(ctx.activeModules.has('summary')&&/简报|重要事项|重要安排|逾期|今天.{0,8}(安排|截止)|明天.{0,12}(课程|日程|待办|提醒)|播报.{0,8}(安排|事项|清单)/.test(input))ctx.loadedTools.add('summary.brief.read');
 if(ctx.activeModules.has('summary')&&/个人消息|我的消息|未读|收件箱/.test(input))ctx.loadedTools.add('summary.inbox.read');
 if(ctx.activeModules.has('calendar')&&/规划|空档|空闲|时间安排/.test(input))ctx.loadedTools.add('planning.day.propose');
 if(/撤销|回退/.test(input)){ctx.loadedTools.add('actions.recent');ctx.loadedTools.add('actions.undo');}
 if(ctx.activeModules.has('summary')&&/统计|分析|负担|优先|安排|计划|简报/.test(input))ctx.loadedTools.add('summary.schedule.analysis');
 const writing=/新增|添加|增加|帮我记|记一下|创建|修改|更新|删除|取消|完成|恢复|开始|提醒/.test(input);
 for(const module of ctx.activeModules){
  if(module==='summary')continue;
  if(module==='focus'){
   ['focus.get_active',...(/暂停|停一下|歇一会|休息一下/.test(input)?['focus.pause']:[]),...(/继续|接着|恢复计时/.test(input)?['focus.resume']:[]),...(/开始|启动|来.{0,3}专注/.test(input)?['focus.start']:[]),...(/结束|停止计时|完成专注/.test(input)?['focus.finish']:[])].filter(name=>registry.tools.has(name)).forEach(name=>ctx.loadedTools.add(name));
   continue;
  }
  const music=module==='devices'?musicIntent(input):null;
  if(music){
   const names=music==='stop'?['music.stop','music.status']:music==='next'?['music.next','music.status','music.list']:music==='status'||music==='list'?['music.status','music.list']:['music.list','music.play','music.status'];
   names.filter(name=>registry.tools.has(name)).forEach(name=>ctx.loadedTools.add(name));
   continue;
  }
  const scored=[...registry.tools.values()].filter(t=>t.module===module&&!t.hidden&&!t.name.startsWith('music.')).map(t=>({t,score:(/\.list$|\.search$/.test(t.name)?8:0)+(/\.get$/.test(t.name)?5:0)+(/day\.read$/.test(t.name)&&/哪天|明天|今天|后天|昨天|日/.test(input)?20:0)+(/schedule|agenda|range/.test(t.name)&&/课|日程|安排|哪天|明天|今天/.test(input)?12:0)+(writing&&/create(?:_draft)?$/.test(t.name)?15:0)+(writing&&/update(?:_draft)?$/.test(t.name)&&/修改|更新|完成/.test(input)?18:0)+(writing&&/delete(?:_draft)?$/.test(t.name)&&/删除|取消/.test(input)?20:0)+(t.name.includes('.shared_create_draft')?(/组织|共同|共享|成员|发布|活动/.test(input)?4:-20):0)})).sort((a,b)=>b.score-a.score);
  scored.slice(0,ctx.followUp?2:3).forEach(({t})=>ctx.loadedTools.add(t.name));
 }
 // Keep the first request small even when a composite daily tool is preloaded.
 // Remaining schemas stay discoverable through tools.select.
 ctx.loadedTools=new Set([...ctx.loadedTools].slice(0,9));
 return indexTools(registry,ctx);
}
export function indexTools(registry:BusinessToolRegistry,ctx:ToolContext){return [...registry.tools.values()].filter(t=>!t.hidden&&ctx.activeModules.has(t.module)&&ctx.enabledModules.has(t.module)&&!controlTools.includes(t.name)).map(t=>({name:t.name,mode:t.mode,description:t.description.split('。')[0]!.slice(0,72)}));}

import type {AssistantOperationFeedback} from '@orulink/shared';
/** Keep only bounded presentation fields from real device-service results. */
export function operationFeedback(name:string,value:unknown):AssistantOperationFeedback|undefined {
  if(!['music.play','music.next','music.stop','music.status'].includes(name)||!value||typeof value!=='object')return;
  const record=value as Record<string,unknown>;
  const states:Record<string,string>={idle:'尚未播放',preparing:'准备播放',queued:'等待播放',playing:'正在播放',completed:'播放完成',stopping:'停止待确认',stopped:'已停止',failed:'播放失败',unknown:'播放结果待确认'};
  if(typeof record.state!=='string'||!states[record.state])return;
  const track=record.track as {title?:unknown}|null;
  return {label:states[record.state]!,detail:typeof track?.title==='string'?track.title.slice(0,100):'机器人音乐',url:'/app/devices?module=music',observedAt:new Date().toISOString()};
}

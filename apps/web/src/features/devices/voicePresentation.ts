import type {VoicePhase,VoiceSessionView} from '@orulink/shared';
export const voicePhaseLabels:Record<VoicePhase,string>={off:'监听已关闭',starting:'正在准备麦克风',armed:'等待唤醒',listening:'我在听',transcribing:'正在识别语音',thinking:'正在处理请求',synthesizing:'正在准备回答声音',speaking:'正在回答',followup:'可以继续说',awaiting_confirmation:'请在网页核对草稿',stopping:'正在关闭麦克风',error:'需要检查语音服务'};
export function voicePhaseLabel(session:VoiceSessionView):string {
  if(!session.stateFresh&&!session.cleanupConfirmed)return '正在确认机器人状态';
  if(session.phase==='starting'||(['armed','listening','followup'].includes(session.phase)&&!session.microphoneOpen))return '正在准备麦克风';
  return session.phase==='thinking'&&session.activity?session.activity:voicePhaseLabels[session.phase];
}

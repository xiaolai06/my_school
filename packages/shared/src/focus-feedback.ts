/** Spoken milestones use accumulated focus time, excluding pauses. */
export type FocusFeedbackStage = 'started' | 'joined' | 'midpoint' | 'soon' | 'paused' | 'resumed' | 'completed' | 'stopped';
export interface FocusTiming {
  title: string;
  durationMinutes: number;
  remindBeforeMinutes?: number;
  elapsedSeconds: number;
  resumedAt: string;
  state: string;
}
export function focusElapsedSeconds(focus: FocusTiming, now = Date.now()): number {
  return Math.max(0, focus.elapsedSeconds + (focus.state === 'running' ? Math.max(0, (now - Date.parse(focus.resumedAt)) / 1000) : 0));
}
export function focusTimeText(seconds: number): string {
  const value = Math.max(0, Math.ceil(seconds)), minutes = Math.floor(value / 60), rest = value % 60;
  return minutes && rest ? `${minutes} 分 ${rest} 秒` : minutes ? `${minutes} 分钟` : `${rest} 秒`;
}
export function focusFeedbackPlan(durationMinutes: number, remindBeforeMinutes = 0) {
  const total = durationMinutes * 60, half = total / 2, soon = total - remindBeforeMinutes * 60;
  // Nearby intermediate milestones share the halfway announcement.
  const merged = remindBeforeMinutes > 0 && Math.abs(soon - half) < 60;
  const milestones: { stage: 'midpoint' | 'soon'; elapsedSeconds: number; merged: boolean }[] = [
    { stage: 'midpoint', elapsedSeconds: half, merged },
  ];
  if (remindBeforeMinutes > 0 && !merged) milestones.push({ stage: 'soon', elapsedSeconds: soon, merged: false });
  return milestones.sort((a, b) => a.elapsedSeconds - b.elapsedSeconds);
}
export function focusFeedbackText(stage: FocusFeedbackStage, focus: FocusTiming, now = Date.now()): string {
  const total = focus.durationMinutes * 60, elapsed = Math.min(total, focusElapsedSeconds(focus, now));
  const remaining = focusTimeText(total - elapsed), title = focus.title.replace(/\s+/g, ' ').trim().slice(0, 60);
  switch (stage) {
    case 'started': return `开始啦，这次专注“${title}”，共 ${focus.durationMinutes} 分钟。我会在一半时提醒你，完成后我们休息一下。`;
    case 'joined': return `我来陪你专注“${title}”，还剩 ${remaining}。保持自己的节奏就好。`;
    case 'midpoint': return `已经坚持到一半啦，${focusFeedbackPlan(focus.durationMinutes, focus.remindBeforeMinutes).some(v => v.merged) ? '这也是本次的结束前提醒，' : ''}还剩 ${remaining}。保持这个节奏，继续加油。`;
    case 'soon': return `这次专注还剩 ${remaining}，可以开始整理一下当前的思路了。`;
    case 'paused': return `计时已暂停，还剩 ${remaining}。休息一下，准备好后再继续。`;
    case 'resumed': return `继续计时啦，还剩 ${remaining}。我们接着来。`;
    case 'completed': return `这轮 ${focus.durationMinutes} 分钟的专注时间完成啦，辛苦了！可以放松一下眼睛，活动活动身体。`;
    case 'stopped': return `本次专注已提前结束，累计 ${focusTimeText(elapsed)}。调整好节奏，下次再继续。`;
  }
}

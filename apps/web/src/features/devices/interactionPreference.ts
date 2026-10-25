export type InteractionPreference={alias:string;replyLength:'brief'|'natural'|'detailed'};
const block=/\n?\[ORULINK_INTERACTION_PREFERENCES\]\n([^\n]*)\n\[\/ORULINK_INTERACTION_PREFERENCES\]/g;
export function readInteractionPreference(instructions:string):InteractionPreference {
  try { const match=[...instructions.matchAll(block)].at(-1);const value=JSON.parse(match?.[1]??'null');
    if(value&&typeof value.alias==='string'&&value.alias.length<=32&&['brief','natural','detailed'].includes(value.replyLength))return {alias:value.alias,replyLength:value.replyLength};
  }catch{/* Keep unrelated profile instructions intact. */}
  return {alias:'',replyLength:'natural'};
}
export function writeInteractionPreference(instructions:string,value:InteractionPreference):string {
  const normalized={alias:value.alias.trim().replace(/[\r\n]/g,' ').slice(0,32),replyLength:value.replyLength};
  return instructions.replace(block,'').trimEnd()+'\n[ORULINK_INTERACTION_PREFERENCES]\n'+JSON.stringify({...normalized,guidance:'alias 仅用于自然称呼；留空不反复询问名字。replyLength brief 简短、natural 随问题、detailed 详细；用户当轮要求优先，关键操作结果与依据必须完整，不修改授权规则。'})+'\n[/ORULINK_INTERACTION_PREFERENCES]';
}

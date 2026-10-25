import type { AssistantMessage, AssistantModule, AssistantTurn } from '@orulink/shared';

/** Include every recorded scope; the message's turn may be older than the UI's 30-turn page. */
export function historyScope(turn:AssistantTurn):AssistantModule[]{
 return [...new Set([...(turn.selectedModules??[]),...(turn.usedModules?.length?turn.usedModules:turn.activeModules??[]),...(turn.requestedSensitiveModules??[])])];
}
/** Missing or empty turn metadata cannot establish that an old message is appropriate for this purpose. */
export function visibleHistory(messages:AssistantMessage[],scopes:ReadonlyMap<string,readonly AssistantModule[]>,currentTurn:string,allowed:ReadonlySet<AssistantModule>){
 return messages.filter(message=>{
  if(message.role==='system')return false;
  if(message.turnId===currentTurn)return true;
  const scope=message.turnId?scopes.get(message.turnId):undefined;
  return !!scope&&scope.length>0&&[...scope,...message.sourceRefs.map(ref=>ref.module)].every(module=>allowed.has(module as AssistantModule));
 });
}

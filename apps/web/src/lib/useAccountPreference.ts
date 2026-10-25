import {useEffect,useState} from 'react';

/** Local convenience settings only. Never persist microphone consent or session authority. */
export function useAccountPreference<T>(key:string,initial:T,valid:(value:unknown)=>value is T) {
  const read = () => { try { const value:unknown=JSON.parse(localStorage.getItem(key)??'null');return valid(value)?value:initial; }catch{return initial;} };
  const [value,setValue]=useState<T>(read);
  useEffect(()=>{setValue(read());},[key]);
  const save=(next:T)=>{setValue(next);try{localStorage.setItem(key,JSON.stringify(next));}catch{/* Storage may be disabled; keep the setting for this page. */}};
  return [value,save] as const;
}

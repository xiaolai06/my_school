import { useEffect, useId, useRef, useState } from 'react';
import { IconChevronDown, IconFolder, IconPlus, IconTrash } from '@/components/Icons';
import styles from './AssistantSettings.module.css';

export interface ModelConfigurationEntry { key:string; id:string; name:string }

export function ModelConfiguration({rows,defaultModel,onChange,onDefault,errors,disabled}:{
 rows:ModelConfigurationEntry[]; defaultModel:string; onChange:(rows:ModelConfigurationEntry[])=>void;
 onDefault:(id:string)=>void; errors:Record<string,string>; disabled:boolean;
}) {
 const prefix=useId(),known=useRef(new Set(rows.map(row=>row.key)));
 const [expanded,setExpanded]=useState(()=>new Set(rows.slice(0,1).map(row=>row.key)));
 useEffect(()=>{const added=rows.filter(row=>!known.current.has(row.key));known.current=new Set(rows.map(row=>row.key));if(added.length)setExpanded(previous=>new Set([...previous,...added.map(row=>row.key)]));},[rows]);
 useEffect(()=>{const invalid=rows.filter(row=>errors[`models.${row.key}.id`]||errors[`models.${row.key}.name`]);if(invalid.length)setExpanded(previous=>new Set([...previous,...invalid.map(row=>row.key)]));},[errors,rows]);
 const update=(row:ModelConfigurationEntry,field:'id'|'name',value:string)=>onChange(rows.map(item=>item.key===row.key?{...item,[field]:value,...(field==='id'&&(!item.name||item.name===item.id.slice(0,80))?{name:value.slice(0,80)}:{})}:item));
 return <div className={styles.modelRows}>
  {rows.map(row=>{
   const isDefault=row.id.trim()===defaultModel.trim(),idError=errors[`models.${row.key}.id`],nameError=errors[`models.${row.key}.name`];
   return <div key={row.key} className={styles.modelRow}>
    <details open={expanded.has(row.key)}>
     <summary onClick={event=>{event.preventDefault();setExpanded(previous=>{const next=new Set(previous);if(next.has(row.key))next.delete(row.key);else next.add(row.key);return next;});}}>
      <IconChevronDown size={16}/><IconFolder size={17}/><span><strong>{row.name||row.id||'新模型'}</strong>{row.id&&row.name!==row.id?<small>{row.id}</small>:null}</span>{isDefault&&row.id?<em>默认</em>:null}
     </summary>
     <div className={styles.modelRowBody}>
      <div className={styles.modelColumns}>
       <label htmlFor={`${prefix}-${row.key}-id`}><span>模型 ID <span className={styles.required}>*</span></span><input id={`${prefix}-${row.key}-id`} aria-label="模型 ID" value={row.id} onChange={event=>update(row,'id',event.target.value)} maxLength={160} placeholder="例如 deepseek-flash" spellCheck={false} required aria-invalid={!!idError} aria-describedby={idError?`${prefix}-${row.key}-id-error`:undefined}/>{idError?<small id={`${prefix}-${row.key}-id-error`} className={styles.fieldError}>{idError}</small>:null}</label>
       <label htmlFor={`${prefix}-${row.key}-name`}><span>显示名称 <span className={styles.required}>*</span></span><input id={`${prefix}-${row.key}-name`} aria-label="模型显示名称" value={row.name} onChange={event=>update(row,'name',event.target.value)} maxLength={80} placeholder="例如 DeepSeek Flash" required aria-invalid={!!nameError} aria-describedby={nameError?`${prefix}-${row.key}-name-error`:undefined}/>{nameError?<small id={`${prefix}-${row.key}-name-error`} className={styles.fieldError}>{nameError}</small>:null}</label>
      </div>
      <button type="button" className={styles.defaultModel} onClick={()=>onDefault(row.id)} disabled={disabled||!row.id.trim()||isDefault}>{isDefault?'当前默认模型':'设为默认模型'}</button>
     </div>
    </details>
    <button type="button" className={styles.removeModel} disabled={disabled||rows.length===1} onClick={()=>onChange(rows.filter(item=>item.key!==row.key))} aria-label={`删除模型 ${row.name||row.id||'新模型'}`} title={rows.length===1?'至少保留一个模型':'删除模型'}><IconTrash size={17}/></button>
   </div>;
  })}
  <button type="button" className={styles.addModel} disabled={disabled||rows.length>=100} onClick={()=>onChange([...rows,{key:crypto.randomUUID(),id:'',name:''}])}><IconPlus size={16}/>添加模型</button>
 </div>;
}

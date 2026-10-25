import { useEffect, useState, type CSSProperties } from 'react';
import type { AcademicOrganization, OrganizationLogoSymbol } from '@orulink/shared';
import { useOrganizationClient } from './context';
import styles from './OrganizationsPage.module.css';
const paths:Record<OrganizationLogoSymbol,React.ReactNode>={
  compass:<><circle cx="24" cy="24" r="16"/><path d="m31 17-5 11-9 3 5-11Z"/><path d="M24 5v3M24 40v3M5 24h3M40 24h3"/></>,
  mountain:<><path d="m4 36 14-23 10 14 5-8 11 17H4Z"/><path d="m13 22 5 3 4-4M29 26l4 3 4-3"/><circle cx="34" cy="10" r="3"/></>,
  camera:<><rect x="6" y="13" width="36" height="26" rx="5"/><path d="m15 13 3-5h12l3 5"/><circle cx="24" cy="26" r="8"/><path d="M36 19h1"/></>,
  leaf:<><path d="M8 33C4 15 23 7 40 8c0 18-9 34-25 29"/><path d="M8 42 31 18M15 34v-9M22 28h10"/></>,
  music:<><path d="M19 33V11l21-4v22M19 18l21-4"/><ellipse cx="13" cy="35" rx="6" ry="5"/><ellipse cx="34" cy="31" rx="6" ry="5"/></>,
  code:<><path d="m16 13-11 11 11 11m16-22 11 11-11 11M28 7l-8 34"/></>,
  book:<><path d="M24 13C17 8 10 8 5 11v26c6-3 12-3 19 1 7-4 13-4 19-1V11c-5-3-12-3-19 2v25"/><path d="M11 17h6M31 17h6"/></>,
  star:<path d="m24 5 6 12 13 2-10 10 2 14-11-7-12 7 3-14L5 19l13-2Z"/>,
  heart:<><path d="M24 40 7 23C-3 8 17 1 24 14 31 1 51 8 41 23Z"/><path d="M14 13c-3 0-4 2-4 4"/></>,
  planet:<><circle cx="24" cy="24" r="12"/><ellipse cx="24" cy="24" rx="23" ry="7" transform="rotate(-30 24 24)"/><path d="M32 6h1M9 39h1"/></>,
  palette:<><path d="M25 5C13 4 5 12 5 24s9 19 18 19c7 0 6-7 3-9-4-5 1-8 6-7 7 1 12-2 11-9C42 10 34 5 25 5Z"/><circle cx="16" cy="17" r="2"/><circle cx="27" cy="13" r="2"/><circle cx="36" cy="19" r="2"/><circle cx="12" cy="28" r="2"/></>,
  sun:<><circle cx="24" cy="24" r="10"/><path d="M24 2v5M24 41v5M2 24h5M41 24h5M8 8l4 4M36 36l4 4M40 8l-4 4M12 36l-4 4"/></>,
};
export const logoLabels:Record<OrganizationLogoSymbol,string>={compass:'探索',mountain:'山野',camera:'摄影',leaf:'自然',music:'音乐',code:'科技',book:'阅读',star:'星辰',heart:'公益',planet:'宇宙',palette:'艺术',sun:'阳光'};
export function LogoGlyph({symbol}:{symbol:OrganizationLogoSymbol}){return <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[symbol]}</svg>;}
export function OrganizationImage({id,alt,className,onClick}:{id:string;alt:string;className?:string;onClick?:()=>void}){const client=useOrganizationClient(),[url,setUrl]=useState(''),[failed,setFailed]=useState(false);useEffect(()=>{const controller=new AbortController();let owned='';setUrl('');setFailed(false);void client.image(id,AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])).then(blob=>{if(!controller.signal.aborted){owned=URL.createObjectURL(blob);setUrl(owned);}}).catch(()=>{if(!controller.signal.aborted)setFailed(true);});return()=>{controller.abort();if(owned)URL.revokeObjectURL(owned);};},[client,id]);return url?<img className={className} src={url} alt={alt} onClick={onClick}/>:<span className={`${className??''} ${styles.imageFallback}`} role="img" data-image-state={failed?'failed':'loading'} aria-label={failed?`${alt}暂时无法读取`:`正在读取${alt}`}><LogoGlyph symbol="camera"/><small>{failed?'图片暂时无法读取':'正在读取图片…'}</small></span>;}
export function OrganizationLogo({org,small=false}:{org:Pick<AcademicOrganization,'name'|'color'|'logoKind'|'logoText'|'logoSymbol'|'logoMediaId'>;small?:boolean}){return <span className={`${styles.mark} ${small?styles.smallMark:''} ${org.logoKind==='image'&&org.logoMediaId?styles.imageMark:''}`} style={{'--org-color':/^#[\da-fA-F]{6}$/.test(org.color)?org.color:'#347cf0'} as CSSProperties}>{org.logoKind==='image'&&org.logoMediaId?<OrganizationImage id={org.logoMediaId} alt={`${org.name} Logo`}/>:org.logoKind==='symbol'?<LogoGlyph symbol={org.logoSymbol}/>:<b>{org.logoText||Array.from(org.name).slice(0,2).join('')}</b>}</span>;}

import { createContext, useContext, type ReactNode } from 'react';
import { formatLedgerAmount, ledgerConvertFromCny, ledgerCurrencyInfo, type LedgerCurrency, type LedgerEntry } from '@orulink/shared';
import { apiRequest } from '@/lib/http';
import { today } from './model';

export interface LedgerRequestOptions { method?: 'GET'|'POST'|'PATCH'|'DELETE'; body?: unknown; headers?: Record<string,string>; signal?: AbortSignal }
export interface LedgerClient { asOf: string; request<T>(path:string,options?:LedgerRequestOptions):Promise<T> }
export const liveLedgerClient: LedgerClient = {get asOf(){return today();},request:apiRequest};
const ClientContext=createContext<LedgerClient>(liveLedgerClient);
export function LedgerClientProvider({client,children}:{client:LedgerClient;children:ReactNode}) { return <ClientContext.Provider value={client}>{children}</ClientContext.Provider>; }
export const useLedgerClient=()=>useContext(ClientContext);

export type LedgerDisplayCurrency=LedgerCurrency|'original';
interface DisplaySettings { currency:LedgerDisplayCurrency; exchangeRate:string|null }
const DisplayContext=createContext<DisplaySettings>({currency:'CNY',exchangeRate:null});
export function LedgerDisplayProvider({currency,exchangeRate,children}:DisplaySettings&{children:ReactNode}) { return <DisplayContext.Provider value={{currency,exchangeRate}}>{children}</DisplayContext.Provider>; }
export function useLedgerDisplay() {
  const settings=useContext(DisplayContext);
  const unit=settings.currency==='original'?'CNY':settings.currency;
  const converted=(minor:number)=>ledgerConvertFromCny(minor,unit,settings.exchangeRate);
  const format=(minor:number)=>{const value=converted(minor);return value===null?'—':`${unit==='CNY'?'':'≈ '}${formatLedgerAmount(value,unit)}`;};
  return {...settings,unit,name:ledgerCurrencyInfo(unit).name,format,
    entry:(entry:LedgerEntry)=>settings.currency==='original'?formatLedgerAmount(entry.amountMinor,entry.currency):format(entry.baseAmountMinor),
    entryHint:(entry:LedgerEntry)=>settings.currency==='original'?entry.currency:entry.currency!=='CNY'?`${formatLedgerAmount(entry.amountMinor,entry.currency)} · 汇率 ${entry.exchangeRate}`:'',
    axis:(minor:number)=>{const value=converted(minor);return value===null?'—':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(value/10**ledgerCurrencyInfo(unit).digits);},
  };
}

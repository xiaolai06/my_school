import { createContext, useContext, type ReactNode } from 'react';
import { apiRequest } from '@/lib/http';
export interface OrganizationRequest { method?:'GET'|'POST'|'PATCH'|'DELETE'|'PUT';body?:unknown;headers?:Record<string,string>;signal?:AbortSignal;binary?:boolean;uploadBody?:Blob }
export interface OrganizationClient { mode:'live'|'demo'; userId?:string; request<T>(path:string,options?:OrganizationRequest):Promise<T>; image(id:string,signal?:AbortSignal):Promise<Blob>; dispose?:()=>void }
export const liveOrganizationClient:OrganizationClient={mode:'live',request:apiRequest,image:(id,signal)=>apiRequest(`/api/v1/organization-images/${encodeURIComponent(id)}/content`,{binary:true,signal:signal??AbortSignal.timeout(15000)})};
const context=createContext(liveOrganizationClient);
export const useOrganizationClient=()=>useContext(context);
export function OrganizationClientProvider({client,children}:{client:OrganizationClient;children:ReactNode}){return <context.Provider value={client}>{children}</context.Provider>;}

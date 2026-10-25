import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { config } from '../../env.js';
import { ApiError } from '../../lib/http.js';

function publicAddress(address:string):boolean {
  const v=address.toLowerCase();
  if(isIP(v)===4){const [a=0,b=0]=v.split('.').map(Number);return a!==0&&a!==10&&a!==127&&!(a===169&&b===254)&&!(a===192&&(b===168||b===0||b===2))&&!(a===198&&(b===18||b===19||b===51))&&!(a===203&&b===0)&&!(a===172&&b>=16&&b<=31)&&!(a===100&&b>=64&&b<=127)&&a<224;}
  if(v.startsWith('::ffff:'))return publicAddress(v.slice(7));
  return isIP(v)===6&&!/^(::|fc|fd|fe[89ab]|ff|2001:db8)/.test(v);
}
export function endpointUrl(raw:string):URL {
  let url:URL;try{url=new URL(raw);}catch{throw new ApiError('VALIDATION_FAILED',{message:'请填写有效 API 基础地址'});}
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const allowLocal=process.env.ASSISTANT_ALLOW_LOCAL_API==='true'||(!config.isProduction&&process.env.ASSISTANT_ALLOW_LOCAL_API!=='false');
  if(url.username||url.password||url.search||url.hash||!['https:','http:'].includes(url.protocol)||(url.protocol==='http:'&&!(local&&allowLocal)))throw new ApiError('VALIDATION_FAILED',{message:'API 地址须为 HTTPS；开发环境也支持本机 HTTP 地址，不能含用户名、密码或查询参数'});
  if(local&&!allowLocal)throw new ApiError('FORBIDDEN',{message:'此部署未允许本机模型地址'});
  const host=url.hostname.replace(/^\[|\]$/g,'');
  if(isIP(host)&&!local&&!publicAddress(host))throw new ApiError('FORBIDDEN',{message:'模型 API 不能指向内网、保留或元数据地址'});
  url.pathname=url.pathname.replace(/\/(chat\/completions|responses|models)\/?$/,'').replace(/\/$/,'')||'/';
  return url;
}
type Address={address:string;family:number};
async function targetAddresses(url:URL,signal?:AbortSignal):Promise<Address[]> {
  const host=url.hostname.replace(/^\[|\]$/g,''),local=['localhost','127.0.0.1','::1'].includes(host);
  const deadline=AbortSignal.any([AbortSignal.timeout(4000),...(signal?[signal]:[])]);
  const addresses=isIP(host)?[{address:host,family:isIP(host)}]:await new Promise<Address[]>((resolve,reject)=>{
    const abort=()=>reject(Object.assign(new Error('DNS cancelled'),{code:'ETIMEDOUT'}));
    deadline.addEventListener('abort',abort,{once:true});
    if(deadline.aborted){abort();return;}
    lookup(host,{all:true}).then(resolve,reject).finally(()=>deadline.removeEventListener('abort',abort));
  });
  if(!addresses.length||(!local&&addresses.some(v=>!publicAddress(v.address))))throw new ApiError('FORBIDDEN',{message:'模型 API 不能指向内网、保留或元数据地址'});
  return addresses.sort((a,b)=>a.family-b.family);
}
/** Saving must not depend on the provider's DNS or availability. DNS is checked at request time. */
export async function validateEndpoint(raw:string){return endpointUrl(raw).toString().replace(/\/$/,'');}

function proxyFor(url:URL):string|undefined {
  const host=url.hostname.toLowerCase();
  if(['localhost','127.0.0.1','[::1]'].includes(host))return;
  const noProxy=(process.env.NO_PROXY??process.env.no_proxy??'').split(',').map(v=>v.trim().toLowerCase()).filter(Boolean);
  if(noProxy.some(value=>value==='*'||host===value||host.endsWith(value.startsWith('.')?value:'.'+value)))return;
  const proxy=process.env.ASSISTANT_HTTPS_PROXY??process.env.HTTPS_PROXY??process.env.https_proxy??process.env.HTTP_PROXY??process.env.http_proxy;
  if(!proxy)return;
  let parsed:URL;try{parsed=new URL(proxy);}catch{throw new ApiError('VALIDATION_FAILED',{message:'服务器的模型代理地址无效，请检查 ASSISTANT_HTTPS_PROXY。'});}
  if(!['http:','https:'].includes(parsed.protocol))throw new ApiError('VALIDATION_FAILED',{message:'模型代理只支持 HTTP / HTTPS CONNECT，请检查服务器代理配置。'});
  return proxy;
}
export function connectionError(error:unknown):string {
  const code=(error as {code?:string;cause?:{code?:string}})?.code??(error as {cause?:{code?:string}})?.cause?.code;
  if(['EACCES','EPERM'].includes(code??''))return '服务器被运行环境禁止访问外网。请让后端以允许联网的方式运行；修改模型名称或密钥无法解决此问题。';
  if(['ENOTFOUND','EAI_AGAIN'].includes(code??''))return '服务器无法解析模型服务域名，请检查基础地址、DNS 和服务器网络。';
  if(['CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','ERR_TLS_CERT_ALTNAME_INVALID','SELF_SIGNED_CERT_IN_CHAIN'].includes(code??''))return '模型连接的 HTTPS 证书验证失败，请检查服务或代理证书；密钥没有发送到未经验证的连接。';
  if(['ETIMEDOUT','ENETUNREACH','EHOSTUNREACH'].includes(code??''))return '服务器连接模型服务超时或网络不可达，请检查服务器网络与代理设置。';
  if(code==='ECONNREFUSED')return '模型服务或服务器代理拒绝连接，请检查地址、端口和代理是否运行。';
  return '服务器无法连接模型服务，请检查 API 地址、服务器网络和代理设置。';
}

/** Pin every DNS result, including the CONNECT destination; preserve TLS host verification. */
export function providerFetch(base:URL,options:{allowQuery?:boolean}={}):typeof fetch {
  return async(input,init)=>{
    const reqInput=input instanceof Request?input:null;
    // Do not normalize the request path: only configured base URLs are normalized.
    const url=new URL(String(reqInput?.url??input));
    if(url.origin!==base.origin||url.username||url.password||(!options.allowQuery&&url.search)||url.hash||!url.pathname.startsWith(base.pathname.replace(/\/$/,'')+'/'))throw new ApiError('FORBIDDEN',{message:options.allowQuery?'订阅请求超出已配置来源地址':'模型请求超出已配置 API 地址'});
    const callerSignal=init?.signal??reqInput?.signal;
    const signal=AbortSignal.any([AbortSignal.timeout(120000),...(callerSignal?[callerSignal]:[])]);
    const addresses=await targetAddresses(base,signal),proxy=proxyFor(url);
    const headers={...Object.fromEntries(new Headers(init?.headers??reqInput?.headers).entries()),'accept-encoding':'identity'};
    const method=init?.method??reqInput?.method??'GET';
    let lastError:unknown;
    for(const address of addresses){
      signal.throwIfAborted();let connected=false;
      try{return await new Promise<Response>((resolve,reject)=>{
        let agent:HttpsProxyAgent<string>|undefined;
        if(proxy){
          agent=new HttpsProxyAgent(proxy,{timeout:4000});const connect=agent.connect.bind(agent);
          agent.connect=(req,opts)=>connect(req,opts.secureEndpoint?{...opts,host:address.address,servername:url.hostname.replace(/^\[|\]$/g,'')}:{...opts,host:address.address});
        }
        const req=(url.protocol==='https:'?https:http).request(url,{method,headers,agent:agent??false,
          lookup:(_host,options,callback)=>{if(typeof options==='object'&&options.all)(callback as Function)(null,[address]);else (callback as Function)(null,address.address,address.family);}},res=>{
          clearTimeout(connectTimer);
          if(res.statusCode&&res.statusCode>=300&&res.statusCode<400){res.destroy();reject(new ApiError('FORBIDDEN',{message:'模型 API 重定向被拒绝，请直接配置最终地址'}));return;}
          let bytes=0;res.on('data',chunk=>{bytes+=chunk.length;if(bytes>5*1024*1024)res.destroy(new Error('模型响应超出上限'));});
          const responseHeaders=new Headers();for(const [key,value] of Object.entries(res.headers))if(value)responseHeaders.set(key,Array.isArray(value)?value.join(','):value);
          try{resolve(new Response([204,205,304].includes(res.statusCode??0)?null:Readable.toWeb(res) as ReadableStream,{status:res.statusCode??502,headers:responseHeaders}));}catch(error){res.destroy();reject(error);}
        });
        const connectTimer=setTimeout(()=>req.destroy(Object.assign(new Error('Connection timeout'),{code:'ETIMEDOUT'})),4000);
        req.once('socket',socket=>{socket.once(url.protocol==='https:'?'secureConnect':'connect',()=>{connected=true;clearTimeout(connectTimer);});});
        const abort=()=>req.destroy(signal.reason instanceof Error?signal.reason:new Error('模型请求已停止'));
        signal.addEventListener('abort',abort,{once:true});
        req.on('close',()=>{clearTimeout(connectTimer);signal.removeEventListener('abort',abort);agent?.destroy();});req.on('error',reject);
        if(signal.aborted){abort();return;}
        if(init?.body){if(typeof init.body!=='string'&&!Buffer.isBuffer(init.body)){req.destroy();reject(new Error('Unsupported provider request body'));return;}req.write(init.body);}
        req.end();
      });}catch(error){
        lastError=error;
        // A failed POST may have already been accepted. Retry only pre-connection failures.
        if(error instanceof ApiError||signal.aborted||connected||!['EACCES','EPERM','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','ETIMEDOUT','ECONNRESET'].includes((error as {code?:string}).code??''))throw error;
      }
    }
    throw lastError;
  };
}

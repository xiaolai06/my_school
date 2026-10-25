import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it, type TestContext } from 'node:test';
import express from 'express';
import { errorHandler, notFoundHandler } from '../../middleware/error.js';
import { issueTokens } from '../../lib/jwt.js';
import { authFixture } from '../../test-support/auth.js';
import { createLedgerRouter } from './routes.js';
import { LedgerService } from './service.js';

async function httpFixture(t: TestContext) {
  const f=authFixture(t); f.clock.now=Date.now(); const user=f.seedUser(); const tokens=issueTokens({id:user.id,studentNo:user.student_no,email:user.email});
  f.repository.insertRefreshToken({userId:user.id,sessionId:tokens.sessionId,jti:tokens.refreshJti,token:tokens.refreshToken,expiresAt:new Date(tokens.refreshExpiresAt),ipAddress:null,userAgent:null});
  const service=new LedgerService(f.database,f.now); const app=express(); app.use(express.json({limit:'64kb'})); app.use('/api/v1/ledger',createLedgerRouter(service)); app.use(notFoundHandler); app.use(errorHandler);
  const server=createServer(app); await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve)); const address=server.address(); assert.ok(address && typeof address==='object');
  t.after(()=>new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();}));
  const request=async(path:string,options:{method?:string;body?:unknown;key?:string;auth?:boolean;raw?:string}={})=>{
    const response=await fetch(`http://127.0.0.1:${address.port}/api/v1/ledger${path}`,{method:options.method??'GET',headers:{...(options.auth===false?{}:{Authorization:`Bearer ${tokens.accessToken}`}),...(options.body!==undefined||options.raw!==undefined?{'Content-Type':'application/json'}:{}),...(options.key?{'Idempotency-Key':options.key}:{})},body:options.raw??(options.body===undefined?undefined:JSON.stringify(options.body)),signal:AbortSignal.timeout(3000)});
    const data=await response.json() as {ok:boolean;data:any;error?:{code:string};meta?:{contractVersion:number}}; return {response,data};
  };
  return {...f,user,tokens,service,request};
}
const input={type:'expense',amountMinor:1850,category:'餐饮',occurredAt:'2030-01-10T04:00:00Z',tags:['饮食'],note:'午饭'};
describe('Ledger HTTP 集成（独立内存库，无正式账号/数据）',()=>{
  it('无凭证拒绝；首次查询空数据；私有no-store和v1包络',async t=>{
    const f=await httpFixture(t); assert.equal((await f.request('/summary?month=2030-01',{auth:false})).response.status,401);
    const result=await f.request('/summary?month=2030-01'); assert.equal(result.response.status,200); assert.equal(result.data.data.expenseMinor,0); assert.equal(result.data.meta?.contractVersion,1); assert.match(result.response.headers.get('Cache-Control')??'',/no-store/);
  });
  it('创建/幂等/查询/编辑/删除闭环与版本冲突',async t=>{
    const f=await httpFixture(t); const key='ledger_http_create_key'; const created=await f.request('/transactions',{method:'POST',body:input,key}); assert.equal(created.response.status,201);
    const entry=created.data.data; assert.equal((await f.request('/transactions',{method:'POST',body:input,key})).data.data.id,entry.id);
    assert.equal((await f.request('/transactions',{method:'POST',body:{...input,amountMinor:500},key})).response.status,409);
    const list=await f.request('/transactions?month=2030-01&tag=%E9%A5%AE%E9%A3%9F'); assert.equal(list.data.data.total,1);
    const edited=await f.request(`/transactions/${entry.id}`,{method:'PATCH',body:{...input,amountMinor:2500,expectedVersion:1},key:'ledger_http_edit_key'}); assert.equal(edited.data.data.version,2);
    assert.equal((await f.request(`/transactions/${entry.id}`,{method:'DELETE',body:{expectedVersion:1},key:'ledger_http_delete_stale'})).response.status,409);
    assert.equal((await f.request(`/transactions/${entry.id}`,{method:'DELETE',body:{expectedVersion:2},key:'ledger_http_delete_key'})).response.status,200);
    assert.equal((await f.request('/summary?month=2030-01')).data.data.expenseMinor,0);
  });
  it('预算、店铺与workspace同一真源',async t=>{
    const f=await httpFixture(t); const shop=(await f.request('/shops',{method:'POST',body:{name:'校园二手铺'},key:'ledger_http_shop_key'})).data.data;
    const budget=(await f.request('/budgets',{method:'POST',body:{name:'经营预算',amountMinor:5000,rule:'all',startDate:'2030-01-01',endDate:'2030-01-31',scope:'shop',shopId:shop.id},key:'ledger_http_budget_key'})).data.data;
    assert.equal((await f.request('/transactions',{method:'POST',body:{...input,shopId:shop.id,category:'进货采购'},key:'ledger_http_shop_entry'})).response.status,201);
    const workspace=(await f.request('/workspace?month=2030-01')).data.data; assert.equal(workspace.budgets[0].spentMinor,1850); assert.equal(workspace.shops[0].expenseMinor,1850);
    assert.equal((await f.request(`/transactions?month=2030-01&budgetId=${budget.id}`)).data.data.total,1);
  });
  it('缺幂等键、未知字段、无效日期/时区/查询、非法JSON均可读错误',async t=>{
    const f=await httpFixture(t); assert.equal((await f.request('/transactions',{method:'POST',body:input})).response.status,400);
    for (const path of ['/summary?month=2030-13','/summary?startDate=2030-02-30','/summary?timezone=UTC','/transactions?unknown=1','/transactions?scope=shop','/transactions?page=0']) assert.equal((await f.request(path)).response.status,400,path);
    assert.equal((await f.request('/transactions',{method:'POST',raw:'{oops',key:'ledger_http_invalid_json'})).response.status,400);
    const bad=await f.request('/transactions',{method:'POST',body:{...input,ownerUserId:'forged'},key:'ledger_http_bad_owner'}); assert.equal(bad.data.error?.code,'VALIDATION_FAILED');
  });
  it('会话撤销/账号停用立即阻止访问和写入',async t=>{
    const f=await httpFixture(t); f.database.execute('UPDATE users SET status=? WHERE id=?','disabled',f.user.id); assert.equal((await f.request('/workspace')).response.status,403);
    f.database.execute('UPDATE users SET status=? WHERE id=?','active',f.user.id); f.repository.revokeAuthSession(f.tokens.sessionId!);
    const result=await f.request('/summary'); assert.equal(result.response.status,401); assert.equal(result.data.error?.code,'SESSION_REVOKED');
  });
});

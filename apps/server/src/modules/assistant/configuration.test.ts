import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it, type TestContext } from 'node:test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import express from 'express';
import { issueTokens } from '../../lib/jwt.js';
import { authFixture } from '../../test-support/auth.js';
import { notFoundHandler } from '../../middleware/error.js';
import { RobotClient, RobotError } from '../../integrations/robot/RobotClient.js';
import { RobotService } from '../devices/service.js';
import { RobotVoiceService } from '../devices/voice.js';
import { createRobotRouter } from '../devices/routes.js';
import { AssistantService } from './service.js';
import { createAssistantRouter } from './routes.js';
import { compatibleFetch, encryptKey, decryptKey } from './provider.js';
import { connectionError } from './transport.js';

class OfflineClient extends RobotClient {
  override async request<T>(): Promise<T> { throw new RobotError('CONNECTOR_UNAVAILABLE', '隔离测试：没有连接硬件', 503); }
}

async function fixture(t: TestContext) {
  const f = authFixture(t); f.clock.now = Date.now();
  const directory = mkdtempSync(join(tmpdir(), 'orulink-config-test-')), previousKeyFile = process.env.ASSISTANT_KEY_FILE;
  process.env.ASSISTANT_KEY_FILE = join(directory, 'assistant.key');
  const users = [f.seedUser(1), f.seedUser(2)];
  const tokens = users.map(user => {
    const token = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
    f.repository.insertRefreshToken({ userId: user.id, sessionId: token.sessionId, jti: token.refreshJti, token: token.refreshToken, expiresAt: new Date(token.refreshExpiresAt), ipAddress: null, userAgent: null });
    return token;
  });
  let providerCalls = 0, mode = 'normal';
  const provider = createServer((req, res) => {
    providerCalls++;
    if (req.headers.authorization !== 'Bearer fixture-model-key' || mode === 'denied') { res.writeHead(401).end(); return; }
    if(req.url==='/v1/chat/completions'||req.url==='/v1/responses'){
      let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
        const input=JSON.parse(body);
        if(input.model==='missing-model'){res.writeHead(404).end();return;}
        if(mode==='slow')return;
        if(req.url==='/v1/responses'){
          const finished=input.input.some((v:{type:string})=>v.type==='function_call_output');
          const output=finished?[{type:'message',role:'assistant',content:[{type:'output_text',text:'连接正常'}]}]:[{type:'function_call',id:'fc_ping',call_id:'call_fixture_ping',name:'connection_ping',arguments:'{}'}];
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({output}));return;
        }
        const message=input.messages.some((v:{role:string})=>v.role==='tool')||mode==='no-tools'?{role:'assistant',content:'连接正常'}:{role:'assistant',content:null,tool_calls:[{id:'call_fixture_ping',type:'function',function:{name:'connection_ping',arguments:'{}'}}]};
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message}]}));
      });return;
    }
    if (req.url !== '/v1/models' || mode === 'unsupported') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fixture-chat' }, { id: 'fixture-chat' }, null, { id: 'fixture-reasoning', owned_by: 'fixture' }] }));
  });
  await new Promise<void>(done => provider.listen(0, '127.0.0.1', done));
  const providerAddress = provider.address(); assert.ok(providerAddress && typeof providerAddress === 'object');
  const base = `http://127.0.0.1:${providerAddress.port}/v1`;
  const assistant = new AssistantService(f.database, { startSchedulers: false });
  const robot = new RobotService(f.database, new OfflineClient()), voice = new RobotVoiceService(robot, assistant);
  const app = express(); app.use(express.json());
  // Use production registration order: the device router precedes the assistant router.
  app.use(createRobotRouter(robot, voice)); app.use(createAssistantRouter(assistant)); app.use(notFoundHandler);
  const server = createServer(app); await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  t.after(async () => {
    await voice.shutdown(); await assistant.shutdown();
    for (const listener of [server, provider]) { listener.closeAllConnections(); await new Promise<void>(done => listener.close(() => done())); }
    if (previousKeyFile === undefined) delete process.env.ASSISTANT_KEY_FILE; else process.env.ASSISTANT_KEY_FILE = previousKeyFile;
    assert.equal(dirname(resolve(directory)), resolve(tmpdir())); assert.ok(basename(directory).startsWith('orulink-config-test-')); rmSync(directory, { recursive: true, force: true });
  });
  const request = async (path: string, options: { method?: string; body?: unknown; key?: string; account?: number; authenticated?: boolean } = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1${path}`, {
      method: options.method ?? 'GET', signal: AbortSignal.timeout(5000), headers: {
        ...(options.authenticated === false ? {} : { Authorization: `Bearer ${tokens[options.account ?? 0]!.accessToken}` }),
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(options.key ? { 'Idempotency-Key': options.key } : {}),
      }, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    return { status: response.status, headers: response.headers, body: await response.json() as { ok: boolean; data: any; error?: { code: string; message: string } } };
  };
  const config = { expectedVersion: 0, name: '隔离测试模型', agentName: '校园助手', instructions: '', apiBaseUrl: base, model: 'fixture-chat', protocol: 'chat_completions', strictTools: true, streaming: true, apiKey: 'fixture-model-key', clearApiKey: false, enabledModules: ['summary', 'tasks'], processingConsent: true };
  return { ...f, request, config, base, calls: () => providerCalls, setMode: (value: string) => { mode = value; } };
}

describe('助手配置与设备路由集成回归（隔离账号、数据库和模型服务）', () => {
  it('设备拦截不影响模型新增、编辑或对话创建，设备写入仍要求操作编号', async t => {
    const f = await fixture(t);
    const created = await f.request('/assistant/profiles', { method: 'POST', body: f.config }); assert.equal(created.status, 201);
    const id = created.body.data.id;
    const edited = await f.request(`/assistant/profiles/${id}`, { method: 'PUT', body: { ...f.config, expectedVersion: 1, name: '已修改' } }); assert.equal(edited.status, 200); assert.equal(edited.body.data.version, 2);
    assert.equal((await f.request('/assistant/conversations', { method: 'POST', body: {} })).status, 201);
    const persisted = await f.request('/assistant/profiles'); assert.equal(persisted.body.data.items.find((p: { id: string }) => p.id === id).name, '已修改'); assert.ok(!JSON.stringify(persisted.body).includes('fixture-model-key'));
    assert.equal((await f.request('/robot/voice/settings', { method: 'PUT', body: {} })).status, 422);
    assert.equal((await f.request('/events')).status, 200);
  });
  it('模型列表支持临时密钥、已保存密钥，并限制账号和服务地址', async t => {
    const f = await fixture(t), input = { apiBaseUrl: f.base, apiKey: 'fixture-model-key' };
    const found = await f.request('/assistant/models/discover', { method: 'POST', body: input }); assert.equal(found.status, 200); assert.equal(found.body.data.items.length, 2); assert.match(found.headers.get('Cache-Control') ?? '', /no-store/);
    const saved = await f.request('/assistant/profiles', { method: 'POST', body: f.config }), id = saved.body.data.id;
    assert.equal((await f.request('/assistant/models/discover', { method: 'POST', body: { apiBaseUrl: f.base, profileId: id } })).status, 200);
    const before = f.calls();
    assert.equal((await f.request('/assistant/models/discover', { method: 'POST', account: 1, body: { apiBaseUrl: f.base, profileId: id } })).status, 404);
    assert.equal((await f.request('/assistant/models/discover', { method: 'POST', body: { apiBaseUrl: 'http://127.0.0.1:9/v1', profileId: id } })).status, 400);
    assert.equal(f.calls(), before);
    assert.equal((await f.request('/assistant/models/discover', { method: 'POST', authenticated: false, body: input })).status, 401);
  });
  it('语音设置实际写入、递增版本，重复请求回放且不覆盖其他账号', async t => {
    const f = await fixture(t), input = { expectedVersion: 0, wakeWord: '你好小光', profileId: 'default', silenceMs: 450, followupSeconds: 20, spokenReply: false };
    const options = { method: 'PUT', body: input, key: 'voice-config-replay-0001' };
    const first = await f.request('/robot/voice/settings', options), replay = await f.request('/robot/voice/settings', options);
    assert.equal(first.status, 200); assert.equal(first.body.data.version, 1); assert.deepEqual(replay.body.data, first.body.data);
    assert.equal((await f.request('/robot/voice')).body.data.settings.wakeWord, '你好小光');
    assert.equal((await f.request('/robot/voice/settings', { ...options, key: 'voice-config-new-000002' })).body.error?.code, 'VERSION_CONFLICT');
    assert.equal((await f.request('/robot/voice', { account: 1 })).body.data.settings.version, 0);
  });
  it('模型服务不支持列表或拒绝密钥时返回可操作的错误', async t => {
    const f = await fixture(t), options = { method: 'POST', body: { apiBaseUrl: f.base, apiKey: 'fixture-model-key' } };
    f.setMode('unsupported'); const missing = await f.request('/assistant/models/discover', options); assert.equal(missing.status, 400); assert.match(missing.body.error?.message ?? '', /手动填写/);
    f.setMode('denied'); const denied = await f.request('/assistant/models/discover', options); assert.equal(denied.status, 400); assert.match(denied.body.error?.message ?? '', /密钥/);
  });
  it('保存与联网解耦，完整端点自动整理，已存密钥保持且未授权状态明确',async t=>{
    const f=await fixture(t);
    const created=await f.request('/assistant/profiles',{method:'POST',body:{...f.config,apiBaseUrl:'https://no-such-provider.invalid/v1/chat/completions',processingConsent:false}});
    assert.equal(created.status,201);assert.equal(created.body.data.apiBaseUrl,'https://no-such-provider.invalid/v1');assert.equal(created.body.data.hasApiKey,true);assert.equal(created.body.data.processingConsent,false);assert.equal(created.body.data.configured,false);
    const id=created.body.data.id,{apiKey,...withoutKey}=f.config;
    const saved=await f.request(`/assistant/profiles/${id}`,{method:'PUT',body:{...withoutKey,expectedVersion:1,apiBaseUrl:'https://no-such-provider.invalid/v1/models'}});
    assert.equal(saved.status,200);assert.equal(saved.body.data.hasApiKey,true);assert.equal(saved.body.data.configured,true);
  });
  it('连接测试验证工具往返，复用密钥而不代替用户授权，不支持工具时明确说明',async t=>{
    const f=await fixture(t),saved=await f.request('/assistant/profiles',{method:'POST',body:{...f.config,processingConsent:false}}),id=saved.body.data.id;
    const input={apiBaseUrl:f.base,profileId:id,model:'fixture-chat',protocol:'chat_completions',strictTools:false};
    const result=await f.request('/assistant/models/test',{method:'POST',body:input});
    assert.equal(result.status,200);assert.equal(result.body.data.connected,true);assert.equal(result.body.data.toolsVerified,true);assert.match(result.headers.get('Cache-Control')??'',/no-store/);
    const profile=(await f.request('/assistant/profiles')).body.data.items.find((v:{id:string})=>v.id===id);assert.equal(profile.version,1);assert.equal(profile.processingConsent,false);assert.equal(profile.configured,false);
    const responses=await f.request('/assistant/models/test',{method:'POST',body:{...input,protocol:'responses'}});assert.equal(responses.status,200);assert.equal(responses.body.data.toolsVerified,true);
    f.setMode('no-tools');const limited=await f.request('/assistant/models/test',{method:'POST',body:input});assert.equal(limited.body.data.connected,true);assert.equal(limited.body.data.toolsVerified,false);
    assert.equal((await f.request('/assistant/models/test',{method:'POST',account:1,body:input})).status,404);
    f.setMode('normal');assert.equal((await f.request('/assistant/models/test',{method:'POST',body:{...input,model:'missing-model'}})).status,400);
  });
  it('DeepSeek 兼容层关闭思考并移除严格调用要求，保持其他服务的参数',async()=>{
    const requests:Record<string,any>[]=[];const stub:typeof fetch=async(_url,init)=>{requests.push(JSON.parse(String(init?.body)));return new Response('{}');};
    const body=JSON.stringify({messages:[],tools:[{type:'function',function:{name:'fixture',strict:true}}]});
    await compatibleFetch(new URL('https://api.deepseek.com/v1'),stub)('https://api.deepseek.com/v1/chat/completions',{method:'POST',body});
    assert.equal(requests[0]?.thinking.type,'disabled');assert.equal(requests[0]?.tools[0].function.strict,false);
    await compatibleFetch(new URL('https://example.com/v1'),stub)('https://example.com/v1/chat/completions',{method:'POST',body});assert.equal(requests[1]?.tools[0].function.strict,true);assert.equal(requests[1]?.thinking,undefined);
    assert.match(connectionError({code:'EACCES'}),/运行环境禁止访问外网/);assert.match(connectionError({code:'ENOTFOUND'}),/域名/);
  });
  it('密钥可重复解密、账号绑定，丢失主密钥时不生成替代文件',async t=>{
    await fixture(t);const file=process.env.ASSISTANT_KEY_FILE!;
    const encrypted=encryptKey('fixture-owner','fixture-key');assert.notEqual(encrypted,'fixture-key');assert.equal(decryptKey('fixture-owner',encrypted),'fixture-key');assert.equal(decryptKey('fixture-owner',encrypted),'fixture-key');assert.throws(()=>decryptKey('other-owner',encrypted));
    const restarted=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',"const {decryptKey}=await import(process.env.FIXTURE_PROVIDER_MODULE);if(decryptKey('fixture-owner',process.env.FIXTURE_CIPHER)!=='fixture-key')process.exit(1);"],{env:{...process.env,FIXTURE_PROVIDER_MODULE:new URL('./provider.ts',import.meta.url).href,FIXTURE_CIPHER:encrypted},windowsHide:true,timeout:10000,encoding:'utf8'});
    assert.equal(restarted.status,0,'新进程应能使用已存加密文件解密测试密钥');
    rmSync(file);assert.throws(()=>decryptKey('fixture-owner',encrypted));assert.equal(existsSync(file),false);
  });
  it('新诊断请求替换旧诊断，取消后立即重试不会被旧请求锁住',async t=>{
    const f=await fixture(t),body={apiBaseUrl:f.base,apiKey:'fixture-model-key',model:'fixture-chat',protocol:'chat_completions',strictTools:false};
    f.setMode('slow');const old=f.request('/assistant/models/test',{method:'POST',body});
    await new Promise(resolve=>setTimeout(resolve,40));f.setMode('normal');
    const current=await f.request('/assistant/models/test',{method:'POST',body});assert.equal(current.status,200);assert.equal(current.body.data.toolsVerified,true);
    assert.equal((await old).status,499);
  });
});

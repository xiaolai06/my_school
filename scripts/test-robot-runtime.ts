/** Complete HTTP + Python bridge + worker integration using isolated test data.
 * Explicit simulation only. Never imports an SDK context or starts a real daemon.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const root = resolve(import.meta.dirname, '..');
const directory = await mkdtemp(join(tmpdir(), 'orulink-robot-'));
const python = process.env.ORULINK_PYTHON ?? 'C:/Users/win11/anaconda3/envs/watcherobot/python.exe';
const children: ChildProcess[] = [];
let output = '';
const start = (args: string[], env: NodeJS.ProcessEnv) => {
  const child = spawn(python, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  child.stdout?.on('data', chunk => { output += String(chunk); });
  child.stderr?.on('data', chunk => { output += String(chunk); });
  return child;
};
async function freePort(): Promise<number> {
  const listener = createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const address = listener.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return address.port;
}
const port = await freePort();
Object.assign(process.env, { NODE_ENV: 'test', DATABASE_FILE: ':memory:', JWT_ACCESS_SECRET: 'robot-test-access-key-not-for-production', JWT_REFRESH_SECRET: 'robot-test-refresh-key-not-for-production',
  ORULINK_ROBOT_MODE: 'simulated', ORULINK_CONNECTOR_URL: `http://127.0.0.1:${port}`, ORULINK_CONNECTOR_TOKEN: 'test-backend-to-connector-independent-secret', ORULINK_ROBOT_INGRESS_TOKEN: 'test-connector-to-backend-independent-secret', RATE_LIMIT_MAX: '1000' });
const { createApp } = await import('../apps/server/src/app.js');
const { closeDb, getDb } = await import('../apps/server/src/db/index.js');
const auth = await import('../apps/server/src/modules/auth/auth.service.js');
const context = { ipAddress: '127.0.0.1', userAgent: 'robot-integration-test' };
const account = await auth.register({ name: '联调用户', studentNo: '20249991', email: 'robot@test.local', phone: '13999999991', password: 'robotTest2026', agreedToTerms: true }, context);
const outsider = await auth.register({ name: '无权用户', studentNo: '20249992', email: 'outsider@test.local', phone: '13999999992', password: 'robotTest2026', agreedToTerms: true }, context);
process.env.ORULINK_DEVICE_ADMIN_USER_IDS = account.user.id;
const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address(); assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
let token = account.tokens.accessToken;
let passed = 0;
async function call(path: string, data?: unknown, override?: string, method?: string, key?: string) {
  const response = await fetch(base + path, { method: method ?? (data === undefined ? 'GET' : 'POST'), headers: {
    Authorization: `Bearer ${override ?? token}`, ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key ?? `robot_${crypto.randomUUID()}` }),
  }, ...(data === undefined ? {} : { body: JSON.stringify(data) }), signal: AbortSignal.timeout(10000) });
  if (response.headers.get('content-type')?.startsWith('image/') || response.headers.get('content-type')?.startsWith('audio/')) return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), body: null };
  return { status: response.status, body: await response.json() as any, bytes: Buffer.alloc(0) };
}
async function wait<T>(action: () => Promise<T>, accept: (value: T) => boolean, timeout = 15000): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const value = await action(); if (accept(value)) return value; } catch { /* bounded startup only */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Timed out waiting for simulated integration\n' + output.slice(-5000));
}
const check = (label: string) => { passed += 1; console.log(`✓ ${label}`); };
async function result(commandId: string) {
  return wait(() => call(`/api/v1/device-commands/${commandId}`), value => ['succeeded', 'failed', 'cancelled', 'unknown'].includes(value.body?.data?.state));
}
try {
  const sourcePath = join(root, 'apps/robot-connector/src');
  start(['-m', 'orulink_connector'], { PYTHONPATH: sourcePath, ORULINK_CONNECTOR_PORT: String(port), ORULINK_CONNECTOR_TOKEN: process.env.ORULINK_CONNECTOR_TOKEN,
    ORULINK_ROBOT_INGRESS_TOKEN: process.env.ORULINK_ROBOT_INGRESS_TOKEN, ORULINK_BACKEND_URL: base, ORULINK_ROBOT_MODE: 'simulated', ORULINK_ROBOT_DATA_DIR: directory });
  await wait(() => readFile(join(directory, 'worker-bootstrap.json'), 'utf8'), value => value.includes('simulated'));
  start(['-m', 'orulink_connector.simulator', '--bootstrap', join(directory, 'worker-bootstrap.json')], { PYTHONPATH: sourcePath });
  const status = await wait(() => call('/api/v1/devices/status'), value => value.body?.data?.application?.state === 'ready');
  assert.equal(status.body.data.mode, 'simulated'); assert.equal(status.body.data.grant.state, 'not_authorized'); check('模拟模式、真实分层字段与未授权状态');
  const ds = status.body.data.deviceSessionId;
  assert.equal((await call('/api/v1/devices/commands', { deviceSessionId: ds, type: 'camera.capture', payload: {} })).status, 403); check('没有授权不能调用硬件');
  assert.equal((await call('/api/v1/robot/music/play', {deviceSessionId:ds})).status,403);check('音乐选曲同样要求设备声音授权');
  assert.equal((await call('/api/v1/devices/grants', { deviceSessionId: ds, recipientUserId: outsider.user.id, role: 'owner', scopes: ['robot.camera'] }, outsider.tokens.accessToken)).status, 403); check('普通注册账号不能自动认领 owner');
  const grant = await call('/api/v1/devices/grants', { deviceSessionId: ds, recipientUserId: account.user.id, role: 'owner', scopes: ['device.status', 'robot.camera', 'robot.behavior', 'robot.microphone', 'robot.audio', 'robot.presentation'] });
  assert.equal(grant.status, 201); check('可信管理员显式授权当前连接');
  const musicCatalog=await call('/api/v1/robot/music');assert.equal(musicCatalog.body.data.tracks.length,39);assert.equal(musicCatalog.body.data.state.state,'idle');
  assert.equal((await call('/api/v1/robot/music/play',{deviceSessionId:ds,trackId:'nonexistent_song'})).status,404);
  const musicKey=`music_${crypto.randomUUID()}`,musicInput={deviceSessionId:ds,trackId:musicCatalog.body.data.tracks[0].id};
  const music=await call('/api/v1/robot/music/play',musicInput,undefined,undefined,musicKey);assert.equal(music.status,202);
  const replayMusic=await call('/api/v1/robot/music/play',musicInput,undefined,undefined,musicKey);assert.equal(replayMusic.body.data.id,music.body.data.id);
  const musicDone=await wait(()=>call('/api/v1/robot/music'),value=>['completed','failed','unknown'].includes(value.body?.data?.state?.state));
  assert.equal(musicDone.body.data.state.state,'completed',JSON.stringify(musicDone.body));
  const musicCommand=await call('/api/v1/device-commands/'+musicDone.body.data.state.commandId);assert.equal(musicCommand.body.data.execution.state,'succeeded');assert.equal(musicCommand.body.data.execution.sdkState,'simulated');
  assert.equal((await call('/api/v1/robot/music/stop',{})).body.data.state,'completed');check('本地音乐经过完整HTTP/媒体/模拟设备链路，幂等且以真实执行回执完成');
  const key = `robot_${crypto.randomUUID()}`;
  const capture = { deviceSessionId: ds, type: 'camera.capture', payload: {} };
  const first = await call('/api/v1/devices/commands', capture, undefined, undefined, key);
  assert.equal(first.status, 202);
  const repeated = await call('/api/v1/devices/commands', capture, undefined, undefined, key);
  assert.equal(repeated.body.data.id, first.body.data.id); check('同键同参数只产生一个指令');
  const different = await call('/api/v1/devices/commands', { deviceSessionId: ds, type: 'behavior.play', payload: { preset: 'happy', repeat: 1 } }, undefined, undefined, key);
  assert.equal(different.status, 409); check('同键异参数拒绝');
  const photograph = await result(first.body.data.id);
  assert.equal(photograph.body.data.state, 'succeeded', JSON.stringify(photograph.body));
  assert.equal(photograph.body.data.execution.sdkState, 'simulated');
  const mediaId = photograph.body.data.delivery.mediaIds[0];
  const bytes = await call('/api/v1/device-media/' + mediaId);
  assert.equal(bytes.status, 200); assert.equal(bytes.bytes[0], 255); assert.equal(bytes.bytes[1], 216); check('worker→connector→后端私有 JPEG 完成交付');
  assert.equal((await call('/api/v1/device-media/' + mediaId, undefined, outsider.tokens.accessToken)).status, 404);
  assert.equal((await call('/api/v1/device-commands/' + first.body.data.id, undefined, outsider.tokens.accessToken)).status, 404); check('跨账号指令/媒体不可读');
  const card = await call('/api/v1/robot-presentations', { deviceSessionId: ds, text: '下午三点去图书馆', preset: 'idle' });
  assert.equal(card.status, 202); assert.equal(card.body.data.card.physicalTextSupported, false);
  assert.equal((await result(card.body.data.command.id)).body.data.state, 'succeeded'); check('网页信息卡与机器人预设显示分项完成');
  const voice = await call('/api/v1/robot/utterances', { text: '帮我截个图吧' });
  assert.equal(voice.body.data.intent, 'camera.capture'); assert.equal(voice.body.data.requiresConfirmation, true);
  assert.equal((await call('/api/v1/robot/utterances', { text: '不要拍照' })).body.data.intent, 'none'); check('语音意图只给确认草稿；否定语句不执行');
  const record = await call('/api/v1/devices/commands', { deviceSessionId: ds, type: 'microphone.record', payload: { durationSeconds: 3 } });
  const recording = await result(record.body.data.id); assert.equal(recording.body.data.state, 'succeeded');
  const wavId = recording.body.data.delivery.mediaIds[0]; const wav = await call('/api/v1/device-media/' + wavId);
  assert.equal(wav.bytes.toString('ascii', 0, 4), 'RIFF'); assert.equal(wav.bytes.toString('ascii', 8, 12), 'WAVE'); check('3 秒录音生成有效私有 WAV（模拟静音，不伪装识别）');
  assert.equal((await call('/api/v1/robot/transcriptions', { mediaId: wavId, consent: false })).status, 403);
  assert.equal((await call('/api/v1/robot/transcriptions', { mediaId: wavId, consent: true })).status, 503); check('ASR 未配置明确失败、无同意不上传');
  const playback = await call('/api/v1/devices/commands', { deviceSessionId: ds, type: 'audio.play', payload: { mediaId: wavId } });
  assert.equal((await result(playback.body.data.id)).body.data.state, 'succeeded'); check('授权媒体→opaque 播放资产→worker 回放链路');
  const events = await call('/api/v1/events'); assert.ok(events.body.data.items.length > 0);
  assert.equal((await call('/api/v1/events?after=' + encodeURIComponent(events.body.data.nextCursor), undefined, outsider.tokens.accessToken)).status, 409); check('用户游标与领域事件隔离');
  const privateResponse = await fetch(base + '/internal/v1/robot/events/batches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(privateResponse.status, 401); check('私有 ingress 不能因 URL 名 internal 免鉴权');
  await auth.logout(account.tokens.refreshToken, context);
  assert.equal((await call('/api/v1/devices/status')).status, 401); check('登出后旧 access 立即失去设备资格');
  const login = await auth.login({ identifier: '20249991', password: 'robotTest2026', rememberMe: true }, context); token = login.tokens.accessToken;
  assert.equal((await call('/api/v1/device-media/' + mediaId)).status, 200); check('重新登录后本人历史媒体仍可访问');
  await call('/api/v1/devices/grants/' + grant.body.data.id, { expectedVersion: grant.body.data.version }, undefined, 'DELETE');
  assert.equal((await call('/api/v1/devices/commands', capture)).status, 403); check('撤权立即阻止新采集');
  console.log(`\nRobot integration: ${passed} checks passed. SIMULATION ONLY; no device acceptance claimed.`);
} finally {
  for (const child of children.reverse()) {
    if (child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]); }
  }
  await new Promise<void>(resolve => server.close(() => resolve())); closeDb();
  await mkdir(join(root, 'tmp/robot-validation'), { recursive: true });
  await rm(directory, { recursive: true, force: true });
}

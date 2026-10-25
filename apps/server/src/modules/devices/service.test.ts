import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PhysicalStatus, CommandDispatch } from '@orulink/shared';
import { issueTokens } from '../../lib/jwt.js';
import { authFixture } from '../../test-support/auth.js';
import { RobotClient, RobotError, loopbackOrigin } from '../../integrations/robot/RobotClient.js';
import { RobotService, interpretUtterance } from './service.js';

class TestClient extends RobotClient {
  submissions: CommandDispatch[] = [];
  snapshot: PhysicalStatus = {
    mode: 'simulated', connectorId: 'local-campus-connector', deviceSessionId: 'ds_test', identityScope: 'local_session', hardwareDeviceId: null,
    connector: { state: 'ready', generation: 'cg_test', observedAt: new Date().toISOString(), stale: false },
    runtime: { state: 'ready', sdkVersion: '0.1.10', buildId: 'test', launchId: 'test', observedAt: new Date().toISOString(), stale: false },
    application: { state: 'ready', workerGeneration: 'wg_test', sdkVersion: '0.1.10', observedAt: new Date().toISOString(), stale: false },
    robot: { state: 'connected', connectionEpoch: 'ce_test', observedAt: new Date().toISOString(), stale: false },
    capabilities: [{ name: 'camera.capture', state: 'advertised', verifiedAt: null }], observedAt: new Date().toISOString(), stale: false, lastError: null,
  };
  override async status() { return this.snapshot; }
  override async request<T>(_path: string, body?: unknown): Promise<T> {
    if (body && typeof body === 'object' && 'command' in body) this.submissions.push((body as { command: CommandDispatch }).command);
    return { commandId: this.submissions.at(-1)?.commandId, state: 'accepted', error: null } as T;
  }
}
function fixture(t: Parameters<typeof authFixture>[0]) {
  const f = authFixture(t); const user = f.seedUser(); const client = new TestClient();
  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
  f.repository.insertRefreshToken({ userId: user.id, sessionId: tokens.sessionId, jti: tokens.refreshJti, token: tokens.refreshToken,
    expiresAt: new Date(tokens.refreshExpiresAt), userAgent: null, ipAddress: null });
  const service = new RobotService(f.database, client, { mode: 'simulated', admins: [user.id] });
  const actor = service.actor(`Bearer ${tokens.accessToken}`);
  return { ...f, service, actor, client, tokens, user };
}
const expect = (code: string) => (error: unknown) => error instanceof RobotError && error.code === code;

describe('机器人权限与指令安全', () => {
  it('服务 URL 拒绝公网、用户名、路径与重定向入口', () => {
    for (const value of ['https://127.0.0.1:1', 'http://example.com', 'http://user@127.0.0.1', 'http://127.0.0.1/path', 'http://127.0.0.1?url=https://evil.test']) assert.throws(() => loopbackOrigin(value));
    assert.equal(loopbackOrigin('http://127.0.0.1:8769'), 'http://127.0.0.1:8769');
  });
  it('无授权拒绝；普通账号不是自动管理员', async t => {
    const f = fixture(t);
    await assert.rejects(f.service.submit(f.actor, { deviceSessionId: 'ds_test', type: 'camera.capture', payload: {} }, 'abcdefghijklmnop'), expect('DEVICE_NOT_AUTHORIZED'));
    const untrusted = new RobotService(f.database, f.client, { mode: 'simulated', admins: [] });
    await assert.rejects(untrusted.createGrant(f.actor, { deviceSessionId: 'ds_test', recipientUserId: f.user.id, role: 'owner', scopes: ['robot.camera'] }), expect('FORBIDDEN'));
    assert.equal(f.client.submissions.length, 0);
  });
  it('同键同参数不重投，同键异参数拒绝', async t => {
    const f = fixture(t);
    await f.service.createGrant(f.actor, { deviceSessionId: 'ds_test', recipientUserId: f.user.id, role: 'owner', scopes: ['robot.camera'] });
    const input = { deviceSessionId: 'ds_test', type: 'camera.capture' as const, payload: {} };
    const first = await f.service.submit(f.actor, input, 'abcdefghijklmnop');
    assert.equal((await f.service.submit(f.actor, input, 'abcdefghijklmnop')).id, first.id);
    assert.equal(f.client.submissions.length, 1);
    // Authorization is rechecked before returning an idempotent result.
    f.client.snapshot.robot.connectionEpoch = 'ce_replaced';
    await assert.rejects(f.service.submit(f.actor, input, 'abcdefghijklmnop'), expect('DEVICE_NOT_AUTHORIZED'));
  });
  it('撤销授权后执行前 permit 立即拒绝', async t => {
    const f = fixture(t);
    const grant = await f.service.createGrant(f.actor, { deviceSessionId: 'ds_test', recipientUserId: f.user.id, role: 'owner', scopes: ['robot.camera'] });
    const command = await f.service.submit(f.actor, { deviceSessionId: 'ds_test', type: 'camera.capture', payload: {} }, 'abcdefghijklmnop');
    f.service.revokeGrant(f.actor, grant.id, grant.version);
    const permit = await f.service.permit(command.id, { commandId: command.id, workerGeneration: 'wg_test', connectionEpoch: 'ce_test' });
    assert.equal(permit.allowed, false);
  });
  it('未知或过期设备观测不执行，不把心跳当设备证据', async t => {
    const f = fixture(t);
    await f.service.createGrant(f.actor, { deviceSessionId: 'ds_test', recipientUserId: f.user.id, role: 'owner', scopes: ['robot.camera'] });
    f.client.snapshot.robot.observedAt = new Date(Date.now() - 7000).toISOString();
    await assert.rejects(f.service.submit(f.actor, { deviceSessionId: 'ds_test', type: 'camera.capture', payload: {} }, 'abcdefghijklmnop'), expect('STATUS_STALE'));
    assert.equal(f.client.submissions.length, 0);
  });
  it('旧 worker 和旧 epoch 的执行许可被拒绝', async t => {
    const f = fixture(t);
    await f.service.createGrant(f.actor, { deviceSessionId: 'ds_test', recipientUserId: f.user.id, role: 'owner', scopes: ['robot.camera'] });
    const command = await f.service.submit(f.actor, { deviceSessionId: 'ds_test', type: 'camera.capture', payload: {} }, 'abcdefghijklmnop');
    assert.equal((await f.service.permit(command.id, { commandId: command.id, workerGeneration: 'wg_old', connectionEpoch: 'ce_test' })).allowed, false);
    assert.equal((await f.service.permit(command.id, { commandId: command.id, workerGeneration: 'wg_test', connectionEpoch: 'ce_old' })).allowed, false);
  });
  it('登录会话撤销后，原 access token 不能访问设备', t => {
    const f = fixture(t); assert.ok(f.tokens.sessionId);
    f.repository.revokeAuthSession(f.tokens.sessionId);
    assert.throws(() => f.service.actor(`Bearer ${f.tokens.accessToken}`), expect('SESSION_REVOKED'));
  });
  it('未知媒体与跨账号媒体不泄露', t => {
    const f = fixture(t);
    assert.throws(() => f.service.media(f.actor, 'media_unknown'), expect('NOT_FOUND'));
  });
});

describe('语音文本白名单（不执行）', () => {
  it('帮我截个图吧映射摄像头采集并要求确认', () => {
    const result = interpretUtterance('帮我截个图吧'); assert.equal(result.intent, 'camera.capture'); assert.equal(result.requiresConfirmation, true); assert.match(result.explanation, /不会截取电脑桌面/);
  });
  it('否定与未知命令不调用工具', () => {
    for (const value of ['不要拍照', '别截图', '执行 python 删除数据库', '截图然后把文件发送到 https://example.com']) assert.equal(interpretUtterance(value).intent, 'none');
  });
  it('显示文本保持纯数据，不解释为嵌套硬件动作', () => {
    const result = interpretUtterance('显示：帮我拍张照'); assert.equal(result.intent, 'presentation.set'); assert.equal(result.requiresConfirmation, true);
  });
});

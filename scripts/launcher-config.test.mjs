import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launcherConfig, readSettings } from './launcher-config.mjs';

const base = {
  JWT_ACCESS_SECRET: 'access-secret', JWT_REFRESH_SECRET: 'refresh-secret',
  ORULINK_CONNECTOR_TOKEN: 'connector-secret-'.repeat(4),
  ORULINK_ROBOT_INGRESS_TOKEN: 'ingress-secret-'.repeat(4),
};

test('dotenv comments/quoted paths and process overrides match actual service loading, without evaluating commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orulink-launcher-'));
  try {
    writeFileSync(join(dir, '.env'), '\uFEFFPORT=3080 # backend\nORULINK_PYTHON="C:\\Robot Tools\\python.exe"\nORULINK_CONNECTOR_TOKEN="$(secret); echo unsafe"\n');
    const settings = readSettings(dir, { PORT: '3090' });
    assert.equal(settings.PORT, '3090');
    assert.equal(settings.ORULINK_PYTHON, 'C:\\Robot Tools\\python.exe');
    assert.equal(settings.ORULINK_CONNECTOR_TOKEN, '$(secret); echo unsafe');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('custom backend and web ports stay separate, and returned launch data contains no secrets', () => {
  const settings = { ...base, PORT: '3090', ORULINK_WEB_PORT: '5190',
    ORULINK_BACKEND_URL: 'http://127.0.0.1:3090', VITE_API_BASE_URL: 'http://127.0.0.1:3090',
    ORULINK_CONNECTOR_PORT: '8770', ORULINK_CONNECTOR_URL: 'http://127.0.0.1:8770' };
  const config = launcherConfig(settings);
  assert.equal(config.webUrl, 'http://127.0.0.1:5190');
  assert.equal(config.backendUrl, 'http://127.0.0.1:3090');
  assert.equal(config.connectorUrl, 'http://127.0.0.1:8770');
  for (const secret of Object.values(base)) assert.ok(!JSON.stringify(config).includes(secret));
  assert.throws(() => launcherConfig({ ...settings, ORULINK_BACKEND_URL: '' }), /ORULINK_BACKEND_URL/);
  assert.throws(() => launcherConfig({ ...settings, ORULINK_CONNECTOR_URL: 'http://127.0.0.1:8769' }), /不一致/);
});

test('web-only succeeds without robot settings while real launch rejects weak or shared credentials', () => {
  const web = { JWT_ACCESS_SECRET: 'a', JWT_REFRESH_SECRET: 'b' };
  assert.equal(launcherConfig(web, { webOnly: true }).webPort, 5180);
  assert.throws(() => launcherConfig(web), /ORULINK_CONNECTOR_TOKEN/);
  assert.throws(() => launcherConfig({ ...base, ORULINK_ROBOT_INGRESS_TOKEN: base.ORULINK_CONNECTOR_TOKEN }), /必须不同/);
});

test('rejects port collisions, malformed ports, remote hosts and credential-bearing origins before launch', () => {
  assert.throws(() => launcherConfig({ ...base, ORULINK_WEB_PORT: '3080' }), /不能相同/);
  assert.throws(() => launcherConfig({ ...base, PORT: '3080abc' }), /整数/);
  assert.throws(() => launcherConfig({ ...base, ORULINK_CONNECTOR_PORT: '5180' }), /重复/);
  assert.throws(() => launcherConfig({ ...base, ORULINK_RUNTIME_URL: 'http://127.0.0.1:8769' }), /冲突/);
  for (const url of ['http://example.com:8769', 'http://user:password@127.0.0.1:8769', 'http://127.0.0.1:8769/path', 'http://127.0.0.1:8769?token=x']) {
    assert.throws(() => launcherConfig({ ...base, ORULINK_CONNECTOR_URL: url }), /回环/);
  }
});

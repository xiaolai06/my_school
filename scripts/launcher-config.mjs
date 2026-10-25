import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function readSettings(projectRoot, environment = process.env) {
  const path = resolve(projectRoot, '.env');
  const file = existsSync(path) ? dotenv.parse(readFileSync(path)) : {};
  return { ...file, ...environment };
}

function port(value, fallback, name) {
  const raw = value || String(fallback);
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw new Error(`${name} 必须是 1–65535 的整数。`);
  }
  return Number(raw);
}

function origin(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} 地址格式不正确。`); }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`${name} 必须是数字回环 HTTP 地址，不带路径或凭证。`);
  }
  return url.origin;
}

// Only non-secret launcher data crosses into PowerShell or appears in output.
export function launcherConfig(settings, { webOnly = false } = {}) {
  const host = settings.HOST || '127.0.0.1';
  const backendPort = port(settings.PORT, 3080, 'PORT');
  const webPort = port(settings.ORULINK_WEB_PORT, 5180, 'ORULINK_WEB_PORT');
  const backendUrl = origin(`http://${host === '::1' ? '[::1]' : host}:${backendPort}`, 'HOST');
  const apiUrl = origin(settings.VITE_API_BASE_URL || backendUrl, 'VITE_API_BASE_URL');
  if (apiUrl !== backendUrl) throw new Error('VITE_API_BASE_URL 必须与本机后端地址一致。');
  const webUrl = `http://127.0.0.1:${webPort}`;
  if (host !== '127.0.0.1') throw new Error('双击本机启动请使用 HOST=127.0.0.1，确保登录 Cookie 主机一致。');
  if (backendPort === webPort) throw new Error('网页和后端端口不能相同。');
  for (const name of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    if (!settings[name]) throw new Error(`.env 缺少 ${name}。`);
  }
  const result = { backendUrl, backendPort, webUrl, webPort, apiUrl, python: settings.ORULINK_PYTHON || '' };
  if (webOnly) return result;
  const connectorHost = settings.ORULINK_CONNECTOR_HOST || '127.0.0.1';
  const connectorPort = port(settings.ORULINK_CONNECTOR_PORT, 8769, 'ORULINK_CONNECTOR_PORT');
  const connectorUrl = origin(`http://${connectorHost === '::1' ? '[::1]' : connectorHost}:${connectorPort}`, 'ORULINK_CONNECTOR_HOST');
  if (origin(settings.ORULINK_CONNECTOR_URL || connectorUrl, 'ORULINK_CONNECTOR_URL') !== connectorUrl) {
    throw new Error('ORULINK_CONNECTOR_URL 与连接服务的 HOST/PORT 不一致。');
  }
  if (origin(settings.ORULINK_BACKEND_URL || 'http://127.0.0.1:3080', 'ORULINK_BACKEND_URL') !== backendUrl) {
    throw new Error('修改后端端口时，请同时设置 ORULINK_BACKEND_URL。');
  }
  if ([backendPort, webPort].includes(connectorPort)) throw new Error('连接服务端口不能与网页或后端重复。');
  for (const name of ['ORULINK_CONNECTOR_TOKEN', 'ORULINK_ROBOT_INGRESS_TOKEN']) {
    if (!settings[name] || settings[name].length < 32) throw new Error(`.env 的 ${name} 需要至少 32 个字符的独立密钥。`);
  }
  if (settings.ORULINK_CONNECTOR_TOKEN === settings.ORULINK_ROBOT_INGRESS_TOKEN) throw new Error('两个机器人服务密钥必须不同。');
  const mode = settings.ORULINK_ROBOT_MODE || 'real';
  if (!['real', 'simulated'].includes(mode)) throw new Error('ORULINK_ROBOT_MODE 只能是 real 或 simulated。');
  const runtimeUrl = origin(settings.ORULINK_RUNTIME_URL || 'http://127.0.0.1:8767', 'ORULINK_RUNTIME_URL');
  if ([backendPort, webPort, connectorPort].includes(Number(new URL(runtimeUrl).port || 80))) throw new Error('Runtime 端口与项目服务端口冲突。');
  return { ...result, connectorUrl, connectorPort, runtimeUrl, mode,
    bootstrapPath: resolve(settings.ORULINK_ROBOT_DATA_DIR || resolve(settings.LOCALAPPDATA || settings.USERPROFILE || root, 'ORULINK/robot-data'), 'worker-bootstrap.json'),
    adminConfigured: Boolean(settings.ORULINK_DEVICE_ADMIN_USER_IDS?.trim()) };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--init') && !existsSync(resolve(root, '.env'))) {
    const sample = readFileSync(resolve(root, '.env.example'), 'utf8');
    const prepared = sample.replace(/^ORULINK_CONNECTOR_TOKEN=.*$/m, `ORULINK_CONNECTOR_TOKEN=${randomBytes(48).toString('base64url')}`)
      .replace(/^ORULINK_ROBOT_INGRESS_TOKEN=.*$/m, `ORULINK_ROBOT_INGRESS_TOKEN=${randomBytes(48).toString('base64url')}`);
    writeFileSync(resolve(root, '.env'), prepared, { flag: 'wx' });
  }
  const settings = readSettings(root);
  const config = launcherConfig(settings, { webOnly: args.includes('--web-only') });
  if (args.includes('--connector-status')) {
    const response = await fetch(`${config.connectorUrl}/internal/status`, {
      headers: { authorization: `Bearer ${settings.ORULINK_CONNECTOR_TOKEN}` },
      signal: AbortSignal.timeout(3000), redirect: 'error',
    });
    if (!response.ok) throw new Error('连接服务凭证不匹配或状态不可读；检查旧窗口是否使用同一份 .env。');
    const body = await response.json();
    if (body.data?.connectorId !== 'local-campus-connector' || body.data?.mode !== config.mode) {
      throw new Error('端口上的连接服务与本项目配置不一致。');
    }
    console.log(JSON.stringify({ application: body.data.application, robot: body.data.robot, stale: body.data.stale }));
  } else {
    console.log(JSON.stringify(config));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

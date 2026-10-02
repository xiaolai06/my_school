import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function testFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    if (entry.name.endsWith('.test.ts')) return [path];
    return [];
  }).sort();
}

// Preserve OS/PATH variables, but never inherit server configuration or secrets
// from a production shell. NODE_ENV=test also prevents env.ts reading .env.
const env = { ...process.env };
const serverConfig = /^(NODE_ENV|PORT|HOST|DATABASE_FILE|JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|ACCESS_TOKEN_TTL|REFRESH_TOKEN_TTL|CORS_ORIGINS|EXPOSE_VERIFICATION_CODE|TRUST_PROXY_HOPS|COOKIE_SAMESITE|COOKIE_SECURE|RATE_LIMIT_\w+|CODE_\w+|REFRESH_REUSE_GRACE_MS|PURGE_INTERVAL_MS|AUTH_EVENT_RETENTION_DAYS)$/;
for (const key of Object.keys(env)) {
  if (serverConfig.test(key)) delete env[key];
}
Object.assign(env, {
  NODE_ENV: 'test',
  DATABASE_FILE: ':memory:',
  JWT_ACCESS_SECRET: 'orulink-unit-test-access-key-not-for-production',
  JWT_REFRESH_SECRET: 'orulink-unit-test-refresh-key-not-for-production',
});

const args = process.argv.slice(2);
let nodeArgs;
if (args[0] === '--e2e') {
  // This child owns both the HTTP listener and its in-memory database.
  env.RATE_LIMIT_MAX = '1000';
  env.EXPOSE_VERIFICATION_CODE = 'true';
  nodeArgs = ['--import', 'tsx', resolve(root, '../../scripts/e2e-auth-isolated.ts'), ...args.slice(1)];
} else {
  const files = testFiles(join(root, 'src'));
  if (files.length === 0) throw new Error('No server test files found');
  nodeArgs = ['--import', 'tsx', '--test', ...args, ...files];
}
const result = spawnSync(process.execPath, nodeArgs, { cwd: root, env, stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);

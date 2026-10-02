/** 由测试 runner 启动：随机回环端口 + 同进程内存库，结束时自动释放。 */
import { once } from 'node:events';

import { createApp } from '../apps/server/src/app.js';
import { closeDb, getDb } from '../apps/server/src/db/index.js';
import { config } from '../apps/server/src/env.js';

if (config.nodeEnv !== 'test' || config.databaseFile !== ':memory:') {
  throw new Error('请通过 npm run test:e2e:isolated 运行；禁止对开发/生产库执行隔离测试');
}

getDb();
const server = createApp().listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法确定测试监听端口');
  process.env.API_BASE = `http://127.0.0.1:${address.port}`;
  process.env.E2E_IN_PROCESS = '1';
  await import('./e2e-auth.js');
} finally {
  try {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    closeDb();
  }
}

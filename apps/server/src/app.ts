import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';

import { config } from './env.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { generalRateLimit } from './middleware/rateLimit.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';

/**
 * Express 应用装配。
 *
 * 单独成文件（而非写在 index.ts 里）的目的：让测试可以 import 本文件拿到一个
 * 配好中间件的 app 实例，不必真的监听端口。
 */
export function createApp(): Express {
  const app = express();

  // 部署在 Nginx / 网关之后时才能信任 X-Forwarded-For，否则 req.ip 恒为代理地址
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      // 前端与 API 同源部署时 CSP 由 web 侧设置；此处关闭避免重复且与 Vite 冲突
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        // 无 Origin 头的请求（curl、同源、SSR）直接放行
        if (!origin) {
          callback(null, true);
          return;
        }
        const allowed = config.corsOrigins.includes(origin);
        callback(allowed ? null : new Error(`CORS 拒绝的来源：${origin}`), allowed);
      },
      credentials: true,
      methods: ['GET', 'POST', 'OPTIONS'],
    }),
  );

  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use(generalRateLimit);

  app.get('/', (_req, res) => {
    res.json({
      ok: true,
      data: {
        name: 'ORULINK 认证服务',
        version: '0.1.0',
        endpoints: [
          'POST /api/auth/register',
          'POST /api/auth/login',
          'POST /api/auth/refresh',
          'POST /api/auth/logout',
          'POST /api/auth/forgot-password/code',
          'POST /api/auth/reset-password',
          'GET  /api/auth/me',
          'GET  /api/auth/health',
        ],
      },
    });
  });

  app.use('/api/auth', createAuthRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

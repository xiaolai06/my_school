import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';

import { config } from './env.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { generalRateLimit } from './middleware/rateLimit.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createRobotRouter } from './modules/devices/routes.js';
import { createAcademicRouter } from './modules/academics/routes.js';
import { createLedgerRouter } from './modules/ledger/routes.js';
import { createJournalRouter } from './modules/journal/routes.js';
import { createResourceRouter } from './modules/resources/routes.js';
import { createCalendarRouter } from './modules/calendar/routes.js';
import { createAssistantRouter } from './modules/assistant/routes.js';
import { AssistantService } from './modules/assistant/service.js';
import { RobotService, serviceAuthentication } from './modules/devices/service.js';
import { RobotVoiceService } from './modules/devices/voice.js';
import { CampusService } from './modules/campus/service.js';
import { createCampusRouter } from './modules/campus/routes.js';

/**
 * Express 应用装配。
 *
 * 单独成文件（而非写在 index.ts 里）的目的：让测试可以 import 本文件拿到一个
 * 配好中间件的 app 实例，不必真的监听端口。
 */
export function createApp(): Express {
  const app = express();

  // 默认不信任 X-Forwarded-For（TRUST_PROXY_HOPS=0）。
  // 直连部署时一旦开启信任，客户端可伪造 XFF 冒充任意 IP，
  // 限流分桶与审计日志的 IP 字段会同时失效。仅在确实位于网关之后才设为真实层数。
  app.set('trust proxy', config.trustProxyHops > 0 ? config.trustProxyHops : false);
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
        // 不在白名单：返回 false 而非抛 Error。
        // cors 中间件此时只是不下发 CORS 响应头，由浏览器自行拦截；
        // 而抛 Error 会落到全局错误处理器，被记为 500 级未捕获异常并打堆栈，
        // 既语义不对（应为 403），又会用客户端可控的 Origin 字段污染错误日志。
        callback(null, config.corsOrigins.includes(origin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  // 顺序要点：通用限流在 body 解析**之前**。
  // 若先 express.json 再限流，攻击者可持续发送大 body 消耗解析资源，直到被拦下为止。
  app.use((req, res, next) => {
    // Private event delivery has independent service authentication; v1 reads are
    // bounded per active user by the device router, not the campus NAT IP.
    if (req.path.startsWith('/internal/v1/robot/') || (req.path.startsWith('/api/v1/') && req.method === 'GET')) next();
    else generalRateLimit(req, res, next);
  });
  const json=express.json({limit:'64kb'}),sourceJson=express.json({limit:'256kb'});
  app.use('/internal/v1/robot/voice', (req,res,next)=>{try{serviceAuthentication(req.headers.authorization);next();}catch{res.status(401).json({ok:false,error:{code:'UNAUTHORIZED',message:'私有语音服务认证失败'}});}}, express.raw({type:['audio/wav','application/octet-stream'],limit:'330kb'}));
  app.use((req,res,next)=>/^\/api\/v1\/(assistant|campus)\/(resources\/[^/]+\/text|information)$/.test(req.path)?sourceJson(req,res,next):json(req,res,next));
  app.use(cookieParser());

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
  app.use('/api/v1/ledger', createLedgerRouter());
  app.use(createResourceRouter());
  app.use(createJournalRouter());
  app.use(createAcademicRouter());
  app.use(createCalendarRouter());
  const assistantService=new AssistantService();
  const robotService=new RobotService();
  const robotVoiceService=new RobotVoiceService(robotService,assistantService);
  app.locals.robotVoiceService=robotVoiceService;
  app.use(createRobotRouter(robotService,robotVoiceService));
  app.locals.assistantService=assistantService;
  app.use(createAssistantRouter(assistantService));
  const campusService=new CampusService(assistantService,robotService,robotVoiceService);
  app.locals.campusService=campusService;
  app.use(createCampusRouter(campusService));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

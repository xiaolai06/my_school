import { createApp } from './app.js';
import { closeDb, getDb, purgeExpired } from './db/index.js';
import { config } from './env.js';
import { logger } from './lib/logger.js';

/** 进程启动前必须通过的检查，任一失败都不应带着半成品状态对外服务。 */
function assertPortAvailable(port: number, host: string): void {
  // 由 listen 的 'error' 事件兜底，这里只做提前提示
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`端口不合法：${port}`);
  }
  logger.debug('端口检查通过', { port, host });
}

/**
 * 周期清理过期数据。
 *
 * 之前 purgeExpired 只在启动时调一次，而 refresh_tokens 每次登录都会新增一行，
 * 长期运行后该表会单调增长到很大。定时清理后，表的规模被「当前有效会话数」约束住。
 *
 * unref() 保证这个定时器不阻止进程退出（优雅关闭逻辑靠它能跑完）。
 */
function schedulePurge(): NodeJS.Timeout {
  const timer = setInterval(() => {
    try {
      const purged = purgeExpired();
      if (purged.codes + purged.refreshTokens + purged.authEvents > 0) {
        logger.debug('过期数据清理完成', purged);
      }
    } catch (error) {
      // 清理失败不应影响服务可用性，下个周期重试即可
      logger.error('过期数据清理失败', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, config.security.purgeIntervalMs);
  timer.unref();
  return timer;
}

function main(): void {
  assertPortAvailable(config.port, config.host);

  // 预热数据库连接并建表，尽早暴露 schema 问题
  getDb();
  const purgedAtStartup = purgeExpired();
  if (purgedAtStartup.codes + purgedAtStartup.refreshTokens + purgedAtStartup.authEvents > 0) {
    logger.info('已清理过期数据', purgedAtStartup);
  }
  schedulePurge();

  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    logger.info('ORULINK 认证服务已启动', {
      url: `http://${config.host}:${config.port}`,
      env: config.nodeEnv,
      cors: config.corsOrigins.join(', '),
      trustProxyHops: config.trustProxyHops,
      cookieSameSite: config.cookie.sameSite,
    });
    if (config.exposeVerificationCode) {
      logger.warn('开发模式：验证码会打印到控制台，切勿用于生产环境');
    }
    if (config.trustProxyHops === 0) {
      logger.warn(
        '当前未信任 X-Forwarded-For（TRUST_PROXY_HOPS=0，客户端无法伪造 IP，是安全默认值）。' +
          '若服务确实位于反向代理之后，请设为代理层数，否则限流会把所有请求归为同一个 IP。',
      );
    }
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      logger.error(`端口 ${config.port} 已被占用。请修改 .env 中的 PORT 后重试。`);
    } else {
      logger.error('服务启动失败', { message: error.message });
    }
    process.exit(1);
  });

  /** 优雅关闭：先停止接收新连接，再关闭数据库。 */
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`收到 ${signal}，开始优雅关闭`);
    const connectionsClosed = new Promise<void>((resolve) => server.close(() => resolve()));
    void Promise.all([connectionsClosed, app.locals.campusService.shutdown().then(()=>app.locals.robotVoiceService.shutdown()).then(() => app.locals.assistantService.shutdown())]).then(() => {
      closeDb();
      logger.info('已安全退出');
      process.exit(0);
    }).catch(() => {
      logger.error('助手活动轮次未能安全结束，退出服务并保留数据库');
      process.exit(1);
    });
    // 兜底：10 秒内没关完就强制退出，避免容器停不下来
    setTimeout(() => {
      logger.warn('关闭超时，强制退出');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

try {
  main();
} catch (error) {
  logger.error('启动失败', { message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}

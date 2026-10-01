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

function main(): void {
  assertPortAvailable(config.port, config.host);

  // 预热数据库连接并建表，尽早暴露 schema 问题
  getDb();
  purgeExpired();

  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    logger.info('ORULINK 认证服务已启动', {
      url: `http://${config.host}:${config.port}`,
      env: config.nodeEnv,
      cors: config.corsOrigins.join(', '),
    });
    if (config.exposeVerificationCode) {
      logger.warn('开发模式：验证码会打印到控制台，切勿用于生产环境');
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
  const shutdown = (signal: string) => {
    logger.info(`收到 ${signal}，开始优雅关闭`);
    server.close(() => {
      closeDb();
      logger.info('已安全退出');
      process.exit(0);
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

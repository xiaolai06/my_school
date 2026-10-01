/**
 * 极简结构化日志。
 *
 * 生产环境输出单行 JSON 便于日志采集；开发环境输出带颜色的可读格式。
 * 刻意不引入 pino / winston：认证模块的日志需求简单，自实现可省去一个依赖。
 */
import { config } from '../env.js';

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const MIN_LEVEL: Level = config.isProduction ? 'info' : 'debug';

const COLORS: Record<Level, string> = {
  debug: '[90m',
  info: '[36m',
  warn: '[33m',
  error: '[31m',
};

const RESET = '[0m';

function shouldLog(level: Level): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[MIN_LEVEL];
}

function emit(level: Level, message: string, context?: Record<string, unknown>): void {
  if (!shouldLog(level)) return;

  // error 走 stderr，其余走 stdout。
  // 多数采集器（systemd journal、k8s、CloudWatch）按 fd 分流，
  // 把 error 混入 stdout 会让告警规则直接漏掉它。
  const stream = level === 'error' ? process.stderr : process.stdout;

  if (config.isProduction) {
    stream.write(
      `${JSON.stringify({
        ts: new Date().toISOString(),
        level,
        message,
        ...context,
      })}\n`,
    );
    return;
  }

  const tail = context && Object.keys(context).length > 0 ? ` ${JSON.stringify(context)}` : '';
  const stamp = new Date().toISOString().slice(11, 23);
  stream.write(
    `${COLORS[level]}${stamp} ${level.toUpperCase().padEnd(5)}${RESET} ${message}${tail}\n`,
  );
}

export const logger = {
  debug: (message: string, context?: Record<string, unknown>) => emit('debug', message, context),
  info: (message: string, context?: Record<string, unknown>) => emit('info', message, context),
  warn: (message: string, context?: Record<string, unknown>) => emit('warn', message, context),
  error: (message: string, context?: Record<string, unknown>) => emit('error', message, context),
};

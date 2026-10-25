import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

import { config } from '../env.js';
import { logger } from '../lib/logger.js';
import { ApiError } from '../lib/http.js';

/** 404 兜底：命中任何未注册路由时返回统一包络。 */
export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new ApiError('NOT_FOUND', { message: `接口不存在：${req.method} ${req.path}` }));
}

/**
 * 全局错误中间件。
 *
 * 约定：
 *  - ApiError  → 按其 code/status 原样序列化
 *  - 其余异常  → 统一 500，且**生产环境不外泄堆栈**
 *  - 无论成功失败，响应体形状恒为 { ok, data | error }
 */
export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (req.path.startsWith('/api/v1/') || req.path.startsWith('/internal/v1/robot/')) {
    const syntax = error instanceof SyntaxError && 'body' in error;
    const tooLarge = typeof error === 'object' && error !== null && 'type' in error && error.type === 'entity.too.large';
    const status = error instanceof ApiError ? error.status : syntax ? 400 : tooLarge ? 413 : 500;
    if (status >= 500) logger.error('v1 请求失败', { requestPath: req.path });
    res.status(status).json({ ok: false, error: {
      code: error instanceof ApiError ? error.code : syntax ? 'VALIDATION_FAILED' : tooLarge ? 'UPLOAD_TOO_LARGE' : 'INTERNAL_ERROR',
      message: error instanceof ApiError ? error.message : syntax ? '请求体不是合法 JSON' : tooLarge ? '请求体超过大小限制' : '服务内部错误',
    }, meta: { contractVersion: 1, requestId: `req_${randomUUID()}`, serverTime: new Date().toISOString(), eventCursor: null } });
    return;
  }
  if (error instanceof ApiError) {
    if (error.status >= 500) {
      logger.error('请求失败', { code: error.code, message: error.message });
    } else {
      logger.warn('请求被拒绝', { code: error.code, message: error.message });
    }
    res.status(error.status).json(error.toResponse());
    return;
  }

  // express.json() 解析失败
  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json(new ApiError('VALIDATION_FAILED', { message: '请求体不是合法的 JSON' }).toResponse());
    return;
  }

  logger.error('未捕获的异常', {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });

  res.status(500).json(
    new ApiError('INTERNAL_ERROR', {
      message: config.isProduction ? undefined : error instanceof Error ? error.message : undefined,
    }).toResponse(),
  );
}

/** 包裹异步处理器，把 rejected promise 转发给错误中间件。 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // 必须用 try/catch 包住：
    // 若 handler 同步抛出，下面的 .catch 根本不会被挂上，异常会直接穿透出本函数。
    // 虽然 Express 4 自己也会捕获同步异常，但那属于隐式依赖，一旦升级或
    // 中间件顺序变化就会变成未处理异常，因此显式兜住更可靠。
    try {
      Promise.resolve(handler(req, res, next)).catch(next);
    } catch (error) {
      next(error);
    }
  };
}


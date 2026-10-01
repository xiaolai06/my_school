import type { NextFunction, Request, Response } from 'express';

import { toFieldErrors, type ZodType } from '@orulink/shared';

import { ApiError } from '../lib/http.js';

/**
 * 请求体验证中间件。
 *
 * 与前端共用的 schema（来自 @orulink/shared）是**唯一可信来源**：
 * 前端的校验只为即时反馈，任何人绕过前端直连接口时，这里才是真正的关卡。
 */
export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const fields = toFieldErrors(result.error);
      next(new ApiError('VALIDATION_FAILED', { fields }));
      return;
    }
    // 用解析后的值覆盖原始请求体，后续处理拿到的是已 trim / 已转小写的干净数据
    req.body = result.data;
    next();
  };
}

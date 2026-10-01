import type { NextFunction, Request, Response } from 'express';

import { config } from '../env.js';
import { ApiError } from '../lib/http.js';

/**
 * 固定窗口内存限流。
 *
 * 说明：这是**单进程**实现，适用于开发与单实例部署。
 * 生产环境多副本时需换成 Redis 等共享存储（见 docs/TECH_STACK.md 的演进路线）。
 * 当前实现已按 key 分桶并惰性清理，避免无界增长。
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/** 惰性清理过期桶，防止 Map 无限增长。 */
function sweep(now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

let lastSweep = 0;

/**
 * 取客户端 IP 作为分桶键。
 *
 * 这里**只信 req.ip**：Express 会依据 app.set('trust proxy', …) 决定是否采信
 * X-Forwarded-For，默认不采信（见 env.ts 的 TRUST_PROXY_HOPS）。
 *
 * 曾经的实现是自己读 x-forwarded-for 并取最左一项 —— 那一项恰恰是客户端可以
 * 随意伪造的（`X-Forwarded-For: <随机串>`），攻击者每次换一个值即可让所有
 * 限流分桶全部失效。刻意不保留任何“兼容旧写法”的回退路径。
 */
function clientKey(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export interface RateLimitOptions {
  max: number;
  windowMs: number;
  /** 桶名前缀，用于区分不同动作，避免一个端点的消耗影响另一个。 */
  bucket: string;
  /**
   * 额外加入分桶键的因子（通常是账号标识）。
   *
   * 为什么不能只按 IP 限流：
   *  1) 校园网普遍处于 NAT 之后，整个宿舍共用一个出口 IP。
   *     若只按 IP 计数，一个学生的连续失败会把整栋楼一起锁死。
   *  2) 反过来，撞库攻击会轮换不同账号从同一 IP 发起，
   *     只按 IP 计数反而拦不住真正的攻击目标。
   *
   * 因此采用 IP + 账号标识 双重分桶：
   *  - 既能对「同一账号」的高频尝试单独收紧（防撞库）
   *  - 又不会因同 IP 的其他正常用户而被误伤（防误伤）
   */
  factor?: (req: Request) => string | undefined;
}

function rateLimit(options: RateLimitOptions) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const now = Date.now();

    if (now - lastSweep > 60_000) {
      sweep(now);
      lastSweep = now;
    }

    const factor = options.factor?.(req);
    const key = factor
      ? `${options.bucket}:${factor}:${clientKey(req)}`
      : `${options.bucket}:${clientKey(req)}`;

    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > options.max) {
      const retryAfter = Math.ceil((existing.resetAt - now) / 1000);
      next(
        new ApiError('RATE_LIMITED', {
          message: `操作过于频繁，请在 ${retryAfter} 秒后重试`,
        }),
      );
      return;
    }

    next();
  };
}

/**
 * 从请求体中安全地提取用于分桶的账号标识。
 * 认证路由必须先跑 validateBody，保证取到的是已 trim / 已转小写的归一化值。
 */
function identifierOf(req: Request, field: string): string | undefined {
  const body = req.body as Record<string, unknown> | undefined;
  const value = body?.[field];
  return typeof value === 'string' && value.length > 0 ? value.toLowerCase() : undefined;
}

/** 通用接口限流。 */
export const generalRateLimit = rateLimit({
  max: config.rateLimit.max,
  windowMs: config.rateLimit.windowMs,
  bucket: 'general',
});

/** 登录：按「学号/邮箱 + IP」分桶。 */
export const loginRateLimit = rateLimit({
  max: config.rateLimit.authMax,
  windowMs: config.rateLimit.authWindowMs,
  bucket: 'login',
  factor: (req) => identifierOf(req, 'identifier'),
});

/** 注册：按「学号 + IP」分桶，避免脚本批量占用注册配额。 */
export const registerRateLimit = rateLimit({
  max: config.rateLimit.registerMax,
  windowMs: config.rateLimit.authWindowMs,
  bucket: 'register',
  factor: (req) => identifierOf(req, 'studentNo'),
});

/** 发送验证码：按「目标账号 + IP」分桶。 */
export const sendCodeRateLimit = rateLimit({
  max: config.rateLimit.sendCodeMax,
  windowMs: config.rateLimit.authWindowMs,
  bucket: 'send-code',
  factor: (req) => identifierOf(req, 'identifier'),
});

/** 重置密码：按「目标账号 + IP」分桶。 */
export const resetPasswordRateLimit = rateLimit({
  max: config.rateLimit.resetPasswordMax,
  windowMs: config.rateLimit.authWindowMs,
  bucket: 'reset-password',
  factor: (req) => identifierOf(req, 'identifier'),
});


import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';

/**
 * 环境变量装载与校验。
 *
 * 刻意不引入额外校验库：配置项数量有限，手写校验可以在缺失时给出
 * 精确到变量名的错误，比通用 schema 报错更利于排查。
 */

const here = dirname(fileURLToPath(import.meta.url));

/** apps/server 目录（src/ 与 dist/ 的父目录一致）。 */
const SERVER_ROOT = resolve(here, '..');
const REPO_ROOT = resolve(SERVER_ROOT, '../..');

/** 依次向上寻找 .env，支持从仓库根或 apps/server 启动。 */
function locateEnvFile(): string | null {
  const candidates = [resolve(REPO_ROOT, '.env'), resolve(SERVER_ROOT, '.env')];
  return candidates.find((path) => existsSync(path)) ?? null;
}

// 测试配置只来自测试 runner，不读本机 .env，避免依赖开发凭证和生产配置。
const envFile = process.env.NODE_ENV === 'test' ? null : locateEnvFile();
if (envFile) dotenv.config({ path: envFile });

function required(key: string, fallback?: string): string {
  const value = process.env[key] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(
      `缺少必需的环境变量 ${key}。请复制 .env.example 为 .env 后填写。` +
        `（搜索路径：${envFile ?? '未找到 .env' }）`,
    );
  }
  return value;
}

function readString(key: string, fallback: string): string {
  return process.env[key]?.trim() || fallback;
}

function readInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`环境变量 ${key} 必须是整数，当前值：${raw}`);
  }
  return parsed;
}

function readBool(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/** 枚举值校验：非法取值直接抛错，而不是默默回退到 fallback。 */
function readEnum<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const raw = process.env[key]?.trim();
  if (!raw) return fallback;
  if (!allowed.includes(raw as T)) {
    throw new Error(`环境变量 ${key} 只能是 ${allowed.join(' / ')} 之一，当前值：${raw}`);
  }
  return raw as T;
}

function readList(key: string, fallback: string[]): string[] {
  const raw = process.env[key];
  if (!raw || raw.trim() === '') return fallback;
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const nodeEnv = readEnum('NODE_ENV', ['development', 'production', 'test'] as const, 'development');
const isProduction = nodeEnv === 'production';

const accessSecret = required('JWT_ACCESS_SECRET');
const refreshSecret = required('JWT_REFRESH_SECRET');

/** 生产环境禁止使用示例密钥启动。 */
if (isProduction) {
  for (const [name, secret] of [
    ['JWT_ACCESS_SECRET', accessSecret],
    ['JWT_REFRESH_SECRET', refreshSecret],
  ] as const) {
    if (secret.includes('change-me') || secret.length < 32) {
      throw new Error(`${name} 在生产环境必须是至少 32 字节的随机值，不能沿用示例值。`);
    }
  }
}

if (accessSecret === refreshSecret) {
  throw new Error('JWT_ACCESS_SECRET 与 JWT_REFRESH_SECRET 必须不同，避免令牌类型混淆。');
}

export const config = {
  nodeEnv,
  isProduction,
  isTest: nodeEnv === 'test',

  host: readString('HOST', '127.0.0.1'),
  port: readInt('PORT', 3080),

  databaseFile: (() => {
    const file = readString('DATABASE_FILE', './data/orulink.sqlite');
    return file === ':memory:' ? file : resolve(SERVER_ROOT, file);
  })(),

  jwt: {
    accessSecret,
    refreshSecret,
    /** jsonwebtoken 的 expiresIn 字符串格式。 */
    accessTtl: readString('ACCESS_TOKEN_TTL', '15m'),
    refreshTtl: readString('REFRESH_TOKEN_TTL', '7d'),
    issuer: 'orulink-api',
    audience: 'orulink-web',
  } as const,

  corsOrigins: readList('CORS_ORIGINS', [
    'http://localhost:5180',
    'http://127.0.0.1:5180',
  ]),

  /**
   * 反向代理层数。
   *
   * 默认 0（**不信任** X-Forwarded-For）：一旦信任，客户端就能自行伪造 XFF 头
   * 冒充任意 IP，限流分桶与审计日志的 IP 字段随之全部失效。
   * 只有在确实部署于 Nginx / 网关之后时才设为实际层数（通常为 1）。
   */
  trustProxyHops: readInt('TRUST_PROXY_HOPS', 0),

  cookie: (() => {
    const sameSite = readEnum('COOKIE_SAMESITE', ['lax', 'strict', 'none'] as const, 'lax');
    // 开发环境走 http 无法设置 Secure；生产默认开启。
    const secure = readBool('COOKIE_SECURE', isProduction);
    // 浏览器硬性要求：SameSite=None 必须配 Secure，否则 cookie 会被直接丢弃。
    if (sameSite === 'none' && !secure) {
      throw new Error(
        'COOKIE_SAMESITE=none 时必须同时设置 COOKIE_SECURE=true（浏览器会丢弃缺少 Secure 标记的 Cookie）。\n' +
          '若只想在本机联调，请保持 SameSite=lax，并确保前端页面与 API 使用**同一主机名**' +
          '（例如都用 localhost；localhost 与 127.0.0.1 属于不同的 site，Lax Cookie 不会被携带）。',
      );
    }
    return { sameSite, secure } as const;
  })(),

  /**
   * 开发模式下把验证码打印到控制台，方便本地联调。
   * 生产环境强制关闭，必须接入真实邮件 / 短信网关。
   */
  exposeVerificationCode: !isProduction && readBool('EXPOSE_VERIFICATION_CODE', true),

  rateLimit: {
    /** 单 IP 在窗口期内的最大请求数。 */
    max: readInt('RATE_LIMIT_MAX', 60),
    windowMs: readInt('RATE_LIMIT_WINDOW_MS', 60_000),
    /**
     * 敏感端点配额。实际分桶为「动作 + 账号标识 + IP」，
     * 因此这些值是「单个账号」的口径，而非「整台机器」的口径。
     */
    authMax: readInt('RATE_LIMIT_AUTH_MAX', 10),
    registerMax: readInt('RATE_LIMIT_REGISTER_MAX', 20),
    sendCodeMax: readInt('RATE_LIMIT_SEND_CODE_MAX', 10),
    resetPasswordMax: readInt('RATE_LIMIT_RESET_PASSWORD_MAX', 10),
    authWindowMs: readInt('RATE_LIMIT_AUTH_WINDOW_MS', 5 * 60_000),
  },

  /**
   * refresh token 重放检测的宽容窗口（毫秒）。
   *
   * 轮换存在一个无法完全消除的竞态：同一用户开多个标签页时，多个标签页可能拿着
   * **同一个** refresh cookie 同时到达，其中一个轮换成功，其余都会被判为“重放”。
   * 若不加区分地当作攻击处理，这些用户会在毫无异常的情况下被全端踢下线
   * （修复前之所以没暴露，是因为并发请求会静默双成功 —— 那本身就是漏洞）。
   *
   * 因此按 OAuth 2.0 BCP 的建议引入短宽容窗口：刚被轮换的令牌在窗口内被再次使用
   * 时视为并发竞态，只拒绝当前请求，不吊销会话；超出窗口仍被使用才认定为凭证泄露。
   *
   * 窗口开得越大越难被利用，但对真重放的容忍度也越高；30 秒足够覆盖同一浏览器的
   * 并发刷新，又远小于 refresh token 的 7 天寿命。
   */
  refreshReuseGraceMs: readInt('REFRESH_REUSE_GRACE_MS', 30_000),

  security: {
    /** 验证码长度与有效期。 */
    codeLength: 6,
    codeTtlMs: readInt('CODE_TTL_MS', 5 * 60_000),
    codeMaxAttempts: readInt('CODE_MAX_ATTEMPTS', 5),
    /** 同一账号重发验证码的最小间隔。 */
    codeResendCooldownMs: readInt('CODE_RESEND_COOLDOWN_MS', 60_000),
    /** 过期数据清理任务的执行间隔。 */
    purgeIntervalMs: readInt('PURGE_INTERVAL_MS', 60 * 60_000),
    /** 审计日志保留天数，超过后由清理任务删除。 */
    authEventRetentionDays: readInt('AUTH_EVENT_RETENTION_DAYS', 90),
  },
} as const;


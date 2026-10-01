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

const envFile = locateEnvFile();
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

function readList(key: string, fallback: string[]): string[] {
  const raw = process.env[key];
  if (!raw || raw.trim() === '') return fallback;
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const nodeEnv = readString('NODE_ENV', 'development');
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

  databaseFile: resolve(SERVER_ROOT, readString('DATABASE_FILE', './data/orulink.sqlite')),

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

  security: {
    /** 验证码长度与有效期。 */
    codeLength: 6,
    codeTtlMs: readInt('CODE_TTL_MS', 5 * 60_000),
    codeMaxAttempts: readInt('CODE_MAX_ATTEMPTS', 5),
    /** 同一账号重发验证码的最小间隔。 */
    codeResendCooldownMs: readInt('CODE_RESEND_COOLDOWN_MS', 60_000),
  },
} as const;


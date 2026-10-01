import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

/**
 * 密码哈希 —— 使用 Node 内置 scrypt。
 *
 * 选型说明：scrypt 是 Node `crypto` 内置的内存硬函数，**无需任何原生依赖**
 * （省去 bcrypt / argon2 的 node-gyp 编译风险），且被 OWASP 列为可接受的
 * 口令派生算法。存储格式自带算法参数，便于将来无痛升级 N/r/p。
 */

/** OWASP 建议的 scrypt 参数：N=2^15, r=8, p=1。 */
const PARAMS = { N: 32_768, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
/** scrypt 内存占用约 128 * N * r 字节，需显式抬高 maxmem 才能用大 N。 */
const MAX_MEM = 128 * PARAMS.N * PARAMS.r * 2;

export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const derived = await scrypt(plain.normalize('NFKC'), salt, KEY_LENGTH, {
    ...PARAMS,
    maxmem: MAX_MEM,
  });
  return [
    'scrypt',
    PARAMS.N,
    PARAMS.r,
    PARAMS.p,
    salt.toString('base64url'),
    derived.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6) return false;
  const [scheme, nRaw, rRaw, pRaw, saltRaw, hashRaw] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (scheme !== 'scrypt') return false;

  const N = Number.parseInt(nRaw, 10);
  const r = Number.parseInt(rRaw, 10);
  const p = Number.parseInt(pRaw, 10);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  if (N > PARAMS.N) {
    // 存储记录的参数高于本机支持上限时直接判失败，避免因内存限制导致的静默降级
    return false;
  }

  let expected: Buffer;
  let actual: Buffer;
  try {
    const salt = Buffer.from(saltRaw, 'base64url');
    actual = await scrypt(plain.normalize('NFKC'), salt, KEY_LENGTH, {
      N,
      r,
      p,
      maxmem: 128 * N * r * 2,
    });
    expected = Buffer.from(hashRaw, 'base64url');
  } catch {
    return false;
  }

  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

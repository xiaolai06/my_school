import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { config } from '../env.js';
import { logger } from '../lib/logger.js';

/**
 * SQLite 访问层。
 *
 * 选型：`node:sqlite`（Node 22.5+ 内置，Node 24 已稳定）。
 * 相比 better-sqlite3 的核心优势是**零原生依赖** —— 不需要 node-gyp 编译，
 * 在 Windows / CI 上不会因缺 Python 或 MSVC 而安装失败。
 *
 * 该模块的 API 与 better-sqlite3 基本一致，后续若要换 PostgreSQL，
 * 只需替换本文件与各 repository 的实现。
 */

let instance: DatabaseSync | null = null;

/** 定位 schema.sql —— 兼容 tsx 直跑 src/ 与编译后 dist/ 两种情况。 */
function readSchema(): string {
  // 兼容两种运行形态：
  //   tsx 直跑 src/db/index.ts  → src/db/schema.sql
  //   编译后运行 dist/db/index.js → dist/db/schema.sql（由 scripts/copy-assets.mjs 复制）
  const candidates = [
    new URL('./schema.sql', import.meta.url),
    new URL('../db/schema.sql', import.meta.url),
    new URL('../../src/db/schema.sql', import.meta.url),
  ];

  const tried: string[] = [];
  for (const url of candidates) {
    tried.push(fileURLToPath(url));
    try {
      return readFileSync(url, 'utf8');
    } catch {
      // 试下一个候选路径
    }
  }

  // 把尝试过的路径全部列出，避免「找不到文件」这类问题无从排查
  throw new Error(
    `找不到 schema.sql，无法初始化数据库表结构。\n已尝试以下路径：\n  ${tried.join('\n  ')}\n` +
      '若从 dist 运行，请确认构建时执行过 copy-assets（npm run build 已包含该步骤）。',
  );
}

export function getDb(): DatabaseSync {
  if (instance) return instance;

  mkdirSync(dirname(config.databaseFile), { recursive: true });

  const db = new DatabaseSync(config.databaseFile);

  // WAL 提升并发读性能；foreign_keys 保证级联删除生效
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(readSchema());

  logger.info('数据库已就绪', { file: config.databaseFile });
  instance = db;
  return db;
}

export function closeDb(): void {
  if (!instance) return;
  instance.close();
  instance = null;
}

/**
 * 事务包装。node:sqlite 没有内置的 transaction() 辅助方法，这里手写。
 * 嵌套调用时复用外层事务，避免 SQLite 不支持的 SAVEPOINT 嵌套语义问题。
 */
let txDepth = 0;

export function withTransaction<T>(fn: () => T): T {
  const db = getDb();
  if (txDepth > 0) return fn();

  db.exec('BEGIN');
  txDepth += 1;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      logger.error('事务回滚失败', { error: String(rollbackError) });
    }
    throw error;
  } finally {
    txDepth -= 1;
  }
}

/** 便捷查询：返回多行。 */
function queryAll<T>(sql: string, ...params: unknown[]): T[] {
  return getDb()
    .prepare(sql)
    .all(...(params as never[])) as T[];
}

/** 便捷查询：返回首行或 undefined。 */
export function queryOne<T>(sql: string, ...params: unknown[]): T | undefined {
  return getDb()
    .prepare(sql)
    .get(...(params as never[])) as T | undefined;
}

/** 便捷写入。 */
export function execute(sql: string, ...params: unknown[]): void {
  getDb()
    .prepare(sql)
    .run(...(params as never[]));
}

/**
 * 清理已过期的验证码与 refresh token。
 *
 * 属于纯 DB 维护职责，因此放在数据访问层而非业务 repository。
 * 建议由定时任务每日调用一次。
 */
export function purgeExpired(): { codes: number; refreshTokens: number } {
  const timestamp = new Date().toISOString();

  const codes = queryAll<{ id: string }>(
    'SELECT id FROM verification_codes WHERE expires_at < ?',
    timestamp,
  ).length;
  execute('DELETE FROM verification_codes WHERE expires_at < ?', timestamp);

  const refreshTokens = queryAll<{ id: string }>(
    'SELECT id FROM refresh_tokens WHERE expires_at < ?',
    timestamp,
  ).length;
  execute('DELETE FROM refresh_tokens WHERE expires_at < ?', timestamp);

  return { codes, refreshTokens };
}

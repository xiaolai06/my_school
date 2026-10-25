import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { config } from '../env.js';
import { logger } from '../lib/logger.js';
import { migrateLedgerCurrency } from './ledger-migration.js';

/** 可注入的数据访问接口；测试与生产使用同一份 SQL 和事务实现。 */
export interface DatabaseAccess {
  getDb(): DatabaseSync;
  queryOne<T>(sql: string, ...params: SQLInputValue[]): T | undefined;
  execute(sql: string, ...params: SQLInputValue[]): number;
  /** 回调必须同步完成，不能在 SQLite 事务中 await。 */
  withTransaction<T>(fn: () => T): T;
}

/** 兼容 src/ 与构建后的 dist/；schema.sql 由 copy-assets.mjs 随构建复制。 */
function readSchema(name = 'schema.sql'): string {
  const candidates = [
    new URL(`./${name}`, import.meta.url),
    new URL(`../../src/db/${name}`, import.meta.url),
  ];
  const tried: string[] = [];
  for (const url of candidates) {
    tried.push(fileURLToPath(url));
    try {
      return readFileSync(url, 'utf8');
    } catch {
      // 尝试源文件回退路径。
    }
  }
  throw new Error(`找不到 ${name}，已尝试：\n  ${tried.join('\n  ')}\n请先执行 npm run build。`);
}

/** 打开并初始化一个独立连接。调用者负责关闭；:memory: 不创建任何文件。 */
export function openDatabase(file: string): DatabaseSync {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(readSchema());
    db.exec(readSchema('ledger.sql'));
    migrateLedgerCurrency(db);
    db.exec(readSchema('robot.sql'));
    db.exec(readSchema('journal.sql'));
    db.exec(readSchema('resources.sql'));
    db.exec(readSchema('campus.sql'));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

let instance: DatabaseSync | null = null;

/** 默认连接仍然惰性打开，import 不会创建开发数据库。 */
export function getDb(): DatabaseSync {
  if (!instance) {
    instance = openDatabase(config.databaseFile);
    logger.info('数据库已就绪', { file: config.databaseFile });
  }
  return instance;
}

export function closeDb(): void {
  if (!instance) return;
  instance.close();
  instance = null;
}

// 按连接而非进程记录嵌套深度；两个独立测试库不能相互“借用”事务。
const transactionDepth = new WeakMap<DatabaseSync, number>();

/** 将连接绑定为一个实例，无需修改全局 singleton 来隔离测试。 */
export function createDatabaseAccess(connection: DatabaseSync | (() => DatabaseSync)): DatabaseAccess {
  const resolveDb = typeof connection === 'function' ? connection : () => connection;

  function queryOne<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return resolveDb().prepare(sql).get(...params) as T | undefined;
  }

  function execute(sql: string, ...params: SQLInputValue[]): number {
    return Number(resolveDb().prepare(sql).run(...params).changes);
  }

  function withTransaction<T>(fn: () => T): T {
    const db = resolveDb();
    const depth = transactionDepth.get(db) ?? 0;
    const savepoint = `orulink_tx_${depth}`;
    db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    transactionDepth.set(db, depth + 1);
    try {
      const result = fn();
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        throw new TypeError('withTransaction 回调必须同步完成，不能返回 Promise');
      }
      db.exec(depth === 0 ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      try {
        if (depth === 0) {
          db.exec('ROLLBACK');
        } else {
          db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
        }
      } catch (rollbackError) {
        logger.error('事务回滚失败', { error: String(rollbackError) });
      }
      throw error;
    } finally {
      if (depth === 0) transactionDepth.delete(db);
      else transactionDepth.set(db, depth);
    }
  }

  return { getDb: resolveDb, queryOne, execute, withTransaction };
}

/** 保持原有路由 / seed / 脚本的导出 API，不需要改调用方。 */
export const defaultDatabase = createDatabaseAccess(getDb);
export const { queryOne, execute, withTransaction } = defaultDatabase;

/** 清理过期数据；时间与连接可注入，边界测试不需要 sleep 或开发库。 */
export function purgeExpired(
  database: DatabaseAccess = defaultDatabase,
  options: { now?: number; authEventRetentionDays?: number } = {},
): { codes: number; refreshTokens: number; authEvents: number } {
  const now = options.now ?? Date.now();
  const timestamp = new Date(now).toISOString();
  const retentionDays = Math.max(1, options.authEventRetentionDays ?? config.security.authEventRetentionDays);
  // 库里的时间都是 ISO（含 T/Z），不要与 SQLite datetime() 的空格格式作字符串比较。
  const auditCutoff = new Date(now - retentionDays * 86_400_000).toISOString();

  return database.withTransaction(() => ({
    codes: database.execute('DELETE FROM verification_codes WHERE expires_at <= ?', timestamp),
    refreshTokens: database.execute('DELETE FROM refresh_tokens WHERE expires_at <= ?', timestamp),
    authEvents: database.execute('DELETE FROM auth_events WHERE created_at < ?', auditCutoff),
  }));
}

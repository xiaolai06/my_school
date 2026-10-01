/**
 * 数据库重置：清空所有表并写入默认账号。
 *
 * 实现说明：这里 **不删除数据库文件**，而是直接清表。
 * 原因有二：
 *   1) Windows 下文件被进程占用时无法删除，而最需要重置的场景
 *      （服务正在运行、开发到一半想回滚）恰恰是服务在跑的时候；
 *   2) 清表保留了已建好的 schema，无需重跑 schema.sql，更快也更安全。
 * 正确的外键顺序：先子表后父表。
 */
import { existsSync } from 'node:fs';

import { closeDb, getDb } from '../apps/server/src/db/index.js';
import { config } from '../apps/server/src/env.js';
import { hashPassword } from '../apps/server/src/lib/password.js';
import { logger } from '../apps/server/src/lib/logger.js';
import * as repo from '../apps/server/src/modules/auth/auth.repository.js';

/** 与 seed.ts 保持一致的默认账号。 */
const DEFAULT_USERS = [
  {
    name: '罗同学',
    studentNo: '20240012',
    email: '20240012@orulink.edu.cn',
    phone: '13800138000',
    password: 'orulink2026',
  },
  {
    name: '张同学',
    studentNo: '20240013',
    email: '20240013@qq.com',
    phone: '13800138001',
    password: 'orulink2026',
  },
] as const;

/**
 * 清表语句（顺序遵循外键依赖：子表 → 父表）。
 *
 * 这里直接列出完整语句而非用表名拼接：表名是 SQL 标识符，无法参数化，
 * 而拼接会引入不必要的 SQL 注入面。写成字面量可彻底消除该风险。
 */
const TRUNCATE_STATEMENTS = [
  'DELETE FROM refresh_tokens',
  'DELETE FROM verification_codes',
  'DELETE FROM auth_events',
  'DELETE FROM users',
] as const;

/** 清空所有业务表（保留表结构）。 */
function truncateAll(): number {
  const db = getDb();
  let removed = 0;

  for (const sql of TRUNCATE_STATEMENTS) {
    const info = db.prepare(sql).run();
    // node:sqlite 的 changes 在不同驱动下可能是 number 或 bigint
    removed += Number(info.changes);
  }

  // auth_events 是 AUTOINCREMENT，重置主键避免主键无限制增长
  db.exec("DELETE FROM sqlite_sequence WHERE name = 'auth_events'");
  return removed;
}

async function main(): Promise<void> {
  const skipConfirm = process.argv.includes('--yes') || process.argv.includes('-y');

  if (!existsSync(config.databaseFile)) {
    logger.info('数据库尚未创建，将直接初始化', { file: config.databaseFile });
  }

  if (!skipConfirm) {
    logger.warn('即将清空全部账号与令牌数据', {
      file: config.databaseFile,
      accounts: DEFAULT_USERS.map((u) => u.studentNo).join(', '),
    });
    logger.warn('如需跳过确认请加 --yes');
  }

  const removed = truncateAll();
  logger.info('已清空数据', { 清理行数: removed });

  for (const seed of DEFAULT_USERS) {
    repo.insertUser({
      name: seed.name,
      studentNo: seed.studentNo,
      email: seed.email,
      phone: seed.phone,
      passwordHash: await hashPassword(seed.password),
    });
    logger.info('已创建默认账号', { 学号: seed.studentNo, 邮箱: seed.email });
  }

  closeDb();

  console.log('\n默认账号已就绪：');
  for (const u of DEFAULT_USERS) {
    console.log(`  学号 ${u.studentNo}   邮箱 ${u.email}   密码 ${u.password}`);
  }
  console.log('');
}

try {
  await main();
  process.exit(0);
} catch (error) {
  logger.error('重置失败', { message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}
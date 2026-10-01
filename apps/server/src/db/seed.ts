/**
 * 开发用种子数据。
 *
 * 运行: npm run seed -w @orulink/server
 * 幂等：已存在的账号会被跳过，不会重复插入。
 */
import { closeDb, getDb } from './index.js';
import { config } from '../env.js';
import { hashPassword } from '../lib/password.js';
import * as repo from '../modules/auth/auth.repository.js';
import { logger } from '../lib/logger.js';

interface SeedUser {
  name: string;
  studentNo: string;
  email: string;
  phone: string;
  password: string;
}

const SEED_USERS: SeedUser[] = [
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
];

async function main(): Promise<void> {
  getDb();
  logger.info('开始写入种子数据', { file: config.databaseFile });

  for (const seed of SEED_USERS) {
    if (repo.findUserByStudentNo(seed.studentNo)) {
      logger.info('账号已存在，跳过', { studentNo: seed.studentNo });
      continue;
    }
    const passwordHash = await hashPassword(seed.password);
    repo.insertUser({
      name: seed.name,
      studentNo: seed.studentNo,
      email: seed.email,
      phone: seed.phone,
      passwordHash,
    });
    logger.info('已创建账号', { studentNo: seed.studentNo, email: seed.email });
  }

  logger.info('种子数据完成', { total: SEED_USERS.length });
  logger.info('可用测试凭据', { identifier: SEED_USERS[0]?.studentNo, password: SEED_USERS[0]?.password });
}

try {
  await main();
  closeDb();
  process.exit(0);
} catch (error) {
  logger.error('种子数据写入失败', { message: error instanceof Error ? error.message : String(error) });
  closeDb();
  process.exit(1);
}

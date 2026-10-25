/**
 * Add clearly marked, coordinated LOCAL showcase data to existing active accounts.
 * No users, contacts, organization memberships, or real device state are created.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  academicLocalParts,
  academicUtc,
  addAcademicDays,
} from '@orulink/shared';
import { createDatabaseAccess, openDatabase } from '../apps/server/src/db/index.ts';
import { config } from '../apps/server/src/env.ts';
import { AcademicService } from '../apps/server/src/modules/academics/service.ts';
import { CalendarService } from '../apps/server/src/modules/calendar/service.ts';
import { JournalService } from '../apps/server/src/modules/journal/service.ts';
import { LedgerService } from '../apps/server/src/modules/ledger/service.ts';
import { OrganizationService } from '../apps/server/src/modules/organizations/service.ts';
import { ResourceService } from '../apps/server/src/modules/resources/service.ts';
import { seedAcademicShowcase } from './seed-academic-showcase.mjs';
import { seedJournalShowcase } from './seed-journal-showcase.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const expectedDatabase = resolve(root, 'apps/server/data/orulink.sqlite');
const databaseFile = resolve(config.databaseFile);
const timeZone = 'Asia/Shanghai';

if (config.isProduction) throw new Error('示例数据只允许写入本地开发数据库。');
if (!existsSync(databaseFile) || databaseFile !== expectedDatabase) {
  throw new Error('仅允许写入本工程已存在的 apps/server/data/orulink.sqlite。');
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function showcaseAnchor(db, owner, today) {
  const operation = 'local.account-showcase.anchor.v1';
  const key = 'account-showcase-anchor-v1';
  const existing = db.queryOne(
    'SELECT response FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?',
    owner,
    operation,
    '',
    key,
  );
  if (existing) return JSON.parse(existing.response).referenceDate;

  const response = { version: 1, referenceDate: today };
  db.withTransaction(() => {
    const raced = db.queryOne(
      'SELECT response FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?',
      owner,
      operation,
      '',
      key,
    );
    if (!raced) {
      db.execute(
        'INSERT INTO academic_idempotency VALUES (?,?,?,?,?,?,?)',
        owner,
        operation,
        '',
        key,
        digest(response),
        JSON.stringify(response),
        new Date().toISOString(),
      );
    }
  });
  const saved = db.queryOne(
    'SELECT response FROM academic_idempotency WHERE user_id=? AND operation=? AND target=? AND key=?',
    owner,
    operation,
    '',
    key,
  );
  return JSON.parse(saved.response).referenceDate;
}

function ledgerWrite(service, owner, month, name, input, action) {
  return service.write(
    owner,
    'showcase:ledger:' + month + ':' + name,
    'local.showcase.ledger.' + name,
    input,
    action,
  );
}

function seedLedger(service, owner, today) {
  const month = today.slice(0, 7);
  const [year, monthNumber] = month.split('-').map(Number);
  const monthStart = month + '-01';
  const monthEnd = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const currentDay = Number(today.slice(8, 10));

  const craftShopInput = {
    name: '【示例】校园手作小摊',
    description: '本地界面预览用的商品经营示例。',
    kind: 'goods',
    color: 'green',
    archived: false,
  };
  const craftShop = ledgerWrite(
    service, owner, 'permanent', 'craft-shop', craftShopInput,
    () => service.createShop(owner, craftShopInput),
  );
  const photoShopInput = {
    name: '【示例】校园摄影接单',
    description: '本地界面预览用的服务经营示例。',
    kind: 'service',
    color: 'purple',
    archived: false,
  };
  const photoShop = ledgerWrite(
    service, owner, 'permanent', 'photo-shop', photoShopInput,
    () => service.createShop(owner, photoShopInput),
  );

  const rootBudgetInput = {
    name: '【示例】本月生活预算',
    amountMinor: 120000,
    startDate: monthStart,
    endDate: monthEnd,
    rule: 'all',
    categories: [],
    tags: [],
    scope: 'personal',
    shopId: null,
    parentId: null,
    note: '仅用于本地界面预览，可按实际情况修改。',
  };
  const rootBudget = ledgerWrite(
    service, owner, month, 'root-budget', rootBudgetInput,
    () => service.createBudget(owner, rootBudgetInput),
  );
  const foodBudgetInput = {
    name: '【示例】餐饮预算',
    amountMinor: 35000,
    startDate: monthStart,
    endDate: monthEnd,
    rule: 'category',
    categories: ['餐饮'],
    tags: [],
    scope: 'personal',
    shopId: null,
    parentId: rootBudget.id,
    note: '自动汇总示例餐饮支出。',
  };
  const foodBudget = ledgerWrite(
    service, owner, month, 'food-budget', foodBudgetInput,
    () => service.createBudget(owner, foodBudgetInput),
  );
  const studyBudgetInput = {
    name: '【示例】教材专项',
    amountMinor: 25000,
    startDate: monthStart,
    endDate: monthEnd,
    rule: 'manual',
    categories: [],
    tags: [],
    scope: 'personal',
    shopId: null,
    parentId: rootBudget.id,
    note: '示例手动关联预算。',
  };
  const studyBudget = ledgerWrite(
    service, owner, month, 'study-budget', studyBudgetInput,
    () => service.createBudget(owner, studyBudgetInput),
  );
  const shopBudgetInput = {
    name: '【示例】手作材料预算',
    amountMinor: 35000,
    startDate: monthStart,
    endDate: monthEnd,
    rule: 'all',
    categories: [],
    tags: [],
    scope: 'shop',
    shopId: craftShop.id,
    parentId: null,
    note: '自动汇总示例店铺支出。',
  };
  ledgerWrite(
    service, owner, month, 'shop-budget', shopBudgetInput,
    () => service.createBudget(owner, shopBudgetInput),
  );

  const createEntry = (period, key, input) => ledgerWrite(
    service, owner, period, 'entry-' + key, input,
    () => service.createEntry(owner, input),
  );
  const at = (date, time) => academicUtc(date, time, timeZone);
  const allowance = createEntry(month, 'allowance', {
    type: 'income', amountMinor: 150000, currency: 'CNY', exchangeRate: null,
    occurredAt: at(monthStart, '09:00'), category: '生活费',
    note: '示例 · 本月生活费', tags: ['生活费', '示例数据'], shopId: null, manualBudgetIds: [],
  });

  const currentEntries = [
    { day: 1, key: 'breakfast', input: { type: 'expense', amountMinor: 800, category: '餐饮', note: '食堂早餐', tags: ['饮食', '日常'] } },
    { day: 1, key: 'lunch', input: { type: 'expense', amountMinor: 1800, category: '餐饮', note: '食堂午餐', tags: ['饮食', '日常'] } },
    { day: 2, key: 'transport', input: { type: 'expense', amountMinor: 600, category: '交通', note: '公交往返', tags: ['通勤'] } },
    { day: 2, key: 'textbook', input: { type: 'expense', amountMinor: 6800, category: '学习', note: '课程参考书', tags: ['学习', '教材'], manualBudgetIds: [studyBudget.id] } },
    { day: 2, key: 'subscription', input: { type: 'expense', amountMinor: 1200, currency: 'USD', exchangeRate: '7.20', category: '学习', note: '数字教材订阅', tags: ['学习', '外币'] } },
    { day: 3, key: 'coffee', input: { type: 'expense', amountMinor: 1600, category: '餐饮', note: '自习后的咖啡', tags: ['饮食', '休息'] } },
    { day: 3, key: 'craft-income', input: { type: 'income', amountMinor: 24000, category: '商品销售', note: '手作书签售卖', tags: ['手作'], shopId: craftShop.id } },
    { day: 3, key: 'craft-materials', input: { type: 'expense', amountMinor: 6800, category: '材料包装', note: '书签纸材与包装', tags: ['手作'], shopId: craftShop.id } },
    { day: 4, key: 'photo-income', input: { type: 'income', amountMinor: 18000, category: '服务收入', note: '校园人像拍摄', tags: ['摄影'], shopId: photoShop.id } },
    { day: 4, key: 'photo-delivery', input: { type: 'expense', amountMinor: 4500, category: '材料包装', note: '照片打印与交付', tags: ['摄影'], shopId: photoShop.id } },
  ];
  for (const row of currentEntries) {
    if (row.day > currentDay) continue;
    const input = {
      currency: 'CNY',
      exchangeRate: null,
      accountId: allowance.accountId,
      occurredAt: at(month + '-' + String(row.day).padStart(2, '0'), '12:00'),
      shopId: null,
      manualBudgetIds: [],
      ...row.input,
      note: '示例 · ' + row.input.note,
    };
    createEntry(month, row.key, input);
  }

  const historyMonth = '2026-09';
  const history = [
    { day: 2, key: 'history-allowance', input: { type: 'income', amountMinor: 150000, category: '生活费', note: '上月生活费', tags: ['生活费'], shopId: null } },
    { day: 6, key: 'history-food', input: { type: 'expense', amountMinor: 2600, category: '餐饮', note: '食堂与简餐', tags: ['饮食'], shopId: null } },
    { day: 12, key: 'history-book', input: { type: 'expense', amountMinor: 9000, category: '学习', note: '课程教材', tags: ['学习'], shopId: null } },
    { day: 21, key: 'history-craft', input: { type: 'income', amountMinor: 16000, category: '商品销售', note: '书签小批次售卖', tags: ['手作'], shopId: craftShop.id } },
  ];
  for (const row of history) {
    const input = {
      currency: 'CNY', exchangeRate: null, accountId: allowance.accountId,
      occurredAt: at(historyMonth + '-' + String(row.day).padStart(2, '0'), '12:00'),
      manualBudgetIds: [], ...row.input, note: '示例 · ' + row.input.note,
    };
    createEntry(historyMonth, row.key, input);
  }

  return {
    accounts: service.accounts(owner).length,
    budgets: service.budgets(owner).length,
    shops: service.shops(owner, '2000-01-01', '2100-12-31').length,
    transactions: Number(service.db.queryOne('SELECT count(*) AS n FROM ledger_transactions WHERE owner_id=?', owner).n),
    currentMonth: month,
    currentMonthFoodBudget: foodBudget.id,
  };
}

function seedResources(service, owner, referenceDate) {
  const folderInput = { name: '【示例】学习与项目', parentId: null };
  const folder = service.write(
    owner, 'showcase-folder-create-v1', 'local.showcase.folder.create',
    folderInput, () => service.createFolder(owner, folderInput),
  );
  const readmePath = resolve(root, 'README.md');
  const fileInput = {
    kind: 'file',
    title: '【示例】ORULINK 项目说明',
    category: '项目资料',
    description: '本地预览条目，登记当前工程说明文件的位置；原文件没有复制或上传。',
    tags: ['示例数据', '项目'],
    imageIds: [],
    fileName: 'README.md',
    fileType: 'md',
    localPath: readmePath,
    folderId: folder.id,
    sourceUrl: null,
    siteName: null,
    linkIcon: null,
  };
  const file = service.write(
    owner, 'showcase-resource-file-v1', 'local.showcase.resource.create',
    fileInput, () => service.createResource(owner, fileInput),
  );
  const linkInput = {
    kind: 'link',
    title: '【示例】在线资料收藏',
    category: '学习链接',
    description: '使用保留的示例网站展示收藏链接结构，请替换成自己的资料地址。',
    tags: ['示例数据', '收藏'],
    imageIds: [],
    sourceUrl: 'https://example.com/',
    siteName: 'Example Domain',
    fileName: null,
    fileType: null,
    localPath: null,
    folderId: null,
    linkIcon: 'web',
  };
  service.write(
    owner, 'showcase-resource-link-v1', 'local.showcase.resource.create',
    linkInput, () => service.createResource(owner, linkInput),
  );
  const achievementInput = {
    title: '【示例】校园项目实践记录',
    category: '实践记录',
    description: '与示例项目资料关联的成果条目，可在成果列表和详情中查看。',
    tags: ['示例数据', '项目实践'],
    imageIds: [],
    achievementKind: 'practice',
    achievedOn: referenceDate,
    award: '课程项目展示',
    issuer: '本地界面示例',
    level: '课程实践',
    role: '项目成员',
    startedOn: null,
    validUntil: null,
    volunteerMinutes: null,
    resourceIds: [file.id],
  };
  service.write(
    owner, 'showcase-achievement-v1', 'local.showcase.achievement.create',
    achievementInput, () => service.createAchievement(owner, achievementInput),
  );
  return service.workspace(owner);
}

function withTemporarySession(db, owner, run) {
  const sessionId = 'showcase_' + randomUUID();
  return db.withTransaction(() => {
    db.execute(
      'INSERT INTO auth_sessions (id,user_id,expires_at,revoked_at) VALUES (?,?,?,NULL)',
      sessionId,
      owner,
      new Date(Date.now() + 60_000).toISOString(),
    );
    try {
      return run({ userId: owner, sessionId });
    } finally {
      db.execute('DELETE FROM auth_sessions WHERE id=? AND user_id=?', sessionId, owner);
    }
  });
}

function seedOrganizationAndCalendar(organizations, calendar, db, owner, referenceDate) {
  return withTemporarySession(db, owner, actor => {
    const organizationInput = {
      name: '【示例】校园创意实践社',
      description: '本地演示数据，用于展示组织资料、活动、公告和日历联动。',
      type: 'club',
      category: '学习交流',
      color: '#3b89bc',
      tagline: '把想法，变成可以分享的实践',
      foundedOn: referenceDate.slice(0, 7) + '-01',
      meetingLocation: '学生活动中心 201（示例地点）',
      contactNote: '演示账号的组织样例，不连接真实社团。',
      joinMode: 'approval',
      recruitmentNote: '示例数据仅用于界面预览。',
      logoKind: 'symbol',
      logoText: '创',
      logoSymbol: 'code',
      logoMediaId: null,
      coverMediaId: null,
      galleryMediaIds: [],
    };
    const organization = organizations.write(
      actor, 'organization.create', '', organizationInput,
      'showcase-organization-create-v1', () => undefined,
      () => organizations.createOrganization(owner, organizationInput),
    );
    const activityDate = addAcademicDays(referenceDate, 3);
    const activityInput = {
      title: '【示例】校园创意分享会',
      description: '示例活动：交流课程项目、展示资料整理方法，并讨论下一步计划。',
      time: {
        startsAt: academicUtc(activityDate, '19:00', timeZone),
        endsAt: academicUtc(activityDate, '20:30', timeZone),
        timezone: timeZone,
      },
      status: 'published',
      coverMediaId: null,
      location: '学生活动中心 201（示例地点）',
      capacity: 24,
      registrationOpensAt: null,
      registrationClosesAt: null,
    };
    const activity = organizations.write(
      actor, 'activity.create', organization.id, activityInput,
      'showcase-activity-create-v1', () => organizations.manager(organization.id, owner),
      () => organizations.createActivity(organization.id, owner, activityInput),
    );
    const announcementInput = {
      title: '【示例】本周分享与准备安排',
      body: '这是本地示例公告，用于展示组织内公告列表和详情。\n\n活动时间与地点均为虚构演示内容。',
      pinned: true,
      expiresAt: null,
    };
    organizations.write(
      actor, 'announcement.create', organization.id, announcementInput,
      'showcase-announcement-create-v1', () => organizations.manager(organization.id, owner),
      () => organizations.createAnnouncement(organization.id, owner, announcementInput),
    );

    const personalDate = addAcademicDays(referenceDate, 1);
    const calendarInput = {
      title: '【示例】图书馆学习时段',
      description: '与课程、待办和组织活动并列显示的个人日程示例。',
      location: '图书馆阅览区（示例地点）',
      category: 'personal',
      typeName: '学习安排',
      showInMonth: true,
      timing: {
        kind: 'timed',
        time: {
          startsAt: academicUtc(personalDate, '15:00', timeZone),
          endsAt: academicUtc(personalDate, '16:30', timeZone),
          timezone: timeZone,
        },
      },
    };
    calendar.write(actor, 'create', '', calendarInput, 'showcase-calendar-event-v1');
    return { organizationId: organization.id, activityId: activity.id };
  });
}

async function main() {
  const connection = openDatabase(databaseFile);
  const db = createDatabaseAccess(connection);
  const academic = new AcademicService(db);
  const journal = new JournalService(db);
  const ledger = new LedgerService(db);
  const resources = new ResourceService(db);
  const organizations = new OrganizationService(db, academic);
  const calendar = new CalendarService(db, academic);

  try {
    const today = academicLocalParts(new Date().toISOString(), timeZone).date;
    const accounts = db.getDb().prepare(
      "SELECT id,student_no FROM users WHERE status='active' ORDER BY student_no",
    ).all();
    if (!accounts.length) throw new Error('本地数据库中没有可填充的启用账号。');

    const summaries = [];
    for (const account of accounts) {
      const referenceDate = showcaseAnchor(db, account.id, today);
      const existingAcademic = Number(db.queryOne(
        'SELECT count(*) AS n FROM academic_records WHERE owner_user_id=? AND deleted_at IS NULL',
        account.id,
      ).n);
      const academicResult = existingAcademic
        ? { preserved: existingAcademic }
        : seedAcademicShowcase(academic, account.id, { referenceDate });
      const journalResult = await seedJournalShowcase(journal, account.id);
      const ledgerResult = seedLedger(ledger, account.id, today);
      const resourceResult = seedResources(resources, account.id, referenceDate);
      const organizationResult = seedOrganizationAndCalendar(
        organizations, calendar, db, account.id, referenceDate,
      );
      const academicCounts = db.getDb().prepare(
        'SELECT kind,count(*) AS n FROM academic_records WHERE owner_user_id=? AND deleted_at IS NULL GROUP BY kind',
      ).all(account.id);
      const orgActivityCount = Number(db.queryOne(
        'SELECT count(*) AS n FROM organization_activities WHERE organization_id=? AND deleted_at IS NULL',
        organizationResult.organizationId,
      ).n);

      summaries.push({
        studentNo: account.student_no,
        academic: academicCounts,
        journal: Number(db.queryOne(
          'SELECT count(*) AS n FROM journal_entries WHERE owner_id=? AND deleted_at IS NULL',
          account.id,
        ).n),
        journalImport: journalResult,
        ledger: ledgerResult,
        resources: {
          folders: resourceResult.folders.length,
          files: resourceResult.fileCount,
          links: resourceResult.linkCount,
          achievements: resourceResult.achievementCount,
        },
        organizations: organizations.organizations(account.id).length,
        organizationActivities: orgActivityCount,
        personalCalendarEvents: calendar.list(account.id).length,
        academicImport: academicResult,
      });
    }

    console.log(JSON.stringify({
      database: 'local-development',
      accountsProcessed: summaries.length,
      referenceDate: today,
      summaries,
    }, null, 2));
  } finally {
    connection.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : '本地示例数据填充失败。');
  process.exitCode = 1;
});

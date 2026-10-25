import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { describe, it, type TestContext } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { z, RESOURCE_IMAGE_QUOTA_BYTES, achievementCreateSchema, joinResourcePath, normalizeResourcePath, resourceIdSchema, resourceFolderSchema, resourceCreateSchema, resourceFilterSchema, resourceLocalPathSchema, parseVolunteerHours, personalResourceSchema, personalAchievementSchema, resourceWorkspaceSchema } from '@orulink/shared';
import { authFixture, apiError } from '../../test-support/auth.js';
import { issueTokens } from '../../lib/jwt.js';
import { errorHandler, notFoundHandler } from '../../middleware/error.js';
import { ResourceService } from './service.js';
import { createResourceRouter } from './routes.js';

function setup(t: TestContext) { const f = authFixture(t); const owner = f.seedUser().id, other = f.seedUser(2).id; return { ...f, owner, other, service: new ResourceService(f.database, f.now) }; }
const file = (values: Record<string, unknown> = {}) => ({ kind: 'file', title: '实验报告.pdf', fileName: '实验报告.pdf', fileType: 'pdf', localPath: 'D:\\学习资料\\实验报告.pdf', category: '课程资料', ...values });
const link = (values: Record<string, unknown> = {}) => ({ kind: 'link', title: '资料索引', siteName: '示例网站', sourceUrl: 'https://example.org/course', category: '学习参考', ...values });
const honor = (values: Record<string, unknown> = {}) => ({ title: '数学建模竞赛', category: '竞赛获奖', achievedOn: '2030-01-01', award: '省级一等奖', ...values });
const key = (value: string) => `test_resource_${value}`;
async function success<S extends z.ZodTypeAny>(response: Response, schema: S) {
  return z.object({ ok: z.literal(true), data: schema, meta: z.object({ contractVersion: z.literal(1), requestId: z.string(), serverTime: z.string().datetime(), eventCursor: z.string().nullable() }).strict() }).strict().parse(await response.json());
}
const ticketSchema = z.object({ id: resourceIdSchema, version: z.number().int().positive() }).passthrough();
async function picture(f: ReturnType<typeof setup>, owner = f.owner) {
  const bytes = await sharp({ create: { width: 32, height: 20, channels: 3, background: '#b4d2e7' } }).png().toBuffer();
  const hash = createHash('sha256').update(bytes).digest('hex');
  const reserved = f.service.images.reserve(owner, { filename: '证书.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash });
  const uploaded = await f.service.images.put(owner, reserved.id, bytes, hash, () => {});
  const ready = f.service.images.complete(owner, reserved.id, uploaded.version);
  return { bytes, hash, reserved, uploaded, ready };
}

describe('Resources 本地资料严格字段与空库', () => {
  it('真实空归档无示例；DTO 可运行时校验，资料与链接不混成果', t => {
    const f = setup(t); const work = f.service.workspace(f.owner); assert.equal(work.fileCount, 0); assert.deepEqual(work.folders, []); resourceWorkspaceSchema.parse(work);
    const doc = f.service.createResource(f.owner, file()), url = f.service.createResource(f.owner, link()), achievement = f.service.createAchievement(f.owner, honor());
    personalResourceSchema.parse(doc); personalResourceSchema.parse(url); personalAchievementSchema.parse(achievement);
    assert.equal(f.service.listResources(f.owner, {}).items.length, 1); assert.equal(f.service.listResources(f.owner, { kind: 'all' }).items.length, 2); assert.equal(f.service.listAchievements(f.owner, {}).items.length, 1);
  });
  it('路径只存字面元数据，不读取/复制原文件；支持 Windows、UNC、POSIX', t => {
    const f = setup(t);
    for (const path of ['Z:\\不存在的硬盘\\不存在.pdf', '\\\\server\\share\\example.pdf', '/home/student/不存在.pdf']) {
      const doc = f.service.createResource(f.owner, file({ localPath: path })); assert.equal(doc.localPath, path); assert.equal(doc.fileType, 'pdf');
      const row = f.database.queryOne<{ dto: string }>('SELECT dto FROM resource_records WHERE id=?', doc.id); assert.ok(row?.dto.includes('localPath'));
    }
  });
  it('浏览器假路径、相对路径、原上传字段/创建者与危险 URL 被拒绝', () => {
    for (const path of ['C:\\fakepath\\x.pdf', 'x.pdf', 'https://example.org/file', 'file://user:pass@host/data.pdf', '/tmp/\u0000.pdf']) assert.equal(resourceLocalPathSchema.safeParse(path).success, false);
    for (const extra of [{ uploadId: 'anything' }, { ownerUserId: 'other' }, { scope: { kind: 'organization' } }, { creator: 'someone' }]) assert.equal(resourceCreateSchema.safeParse(file(extra)).success, false);
    for (const sourceUrl of ['javascript:alert(1)', 'data:text/html,bad', 'file:///local', 'https://user:pass@example.org/']) assert.equal(resourceCreateSchema.safeParse(link({ sourceUrl })).success, false);
    assert.equal(resourceCreateSchema.safeParse(file({ fileName: '../x.pdf' })).success, false);
    assert.equal(resourceFilterSchema.safeParse({ kind: 'link', folderId: 'root' }).success, false);
  });
  it('志愿小时转整数分钟，不把空白当0；无效日期或非志愿时长被拒绝', t => {
    const f = setup(t); assert.equal(parseVolunteerHours('1.5'), 90); assert.equal(parseVolunteerHours('2.25'), 135); assert.equal(parseVolunteerHours('1.33'), null); assert.equal(parseVolunteerHours(''), null);
    assert.throws(() => f.service.createAchievement(f.owner, honor({ volunteerMinutes: 90 })), apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createAchievement(f.owner, honor({ achievedOn: '2030-02-30' })), apiError('VALIDATION_FAILED'));
    f.service.createAchievement(f.owner, honor({ category: '志愿服务', volunteerMinutes: 90 })); assert.equal(f.service.workspace(f.owner).volunteerMinutes, 90);
  });
});
describe('Resources r2 自定义模板、智能路径与旧记录兼容', () => {
  it('复制为路径 / 明确file URI只规范化文字；拼接目录不访问原文件', t => {
    const f = setup(t); const input = '"D:\\课程资料\\报告.pdf"';
    assert.equal(normalizeResourcePath(input), 'D:\\课程资料\\报告.pdf');
    assert.equal(normalizeResourcePath('file:///D:/%E8%AF%BE%E7%A8%8B/%E6%8A%A5%E5%91%8A.pdf'), 'D:\\课程\\报告.pdf');
    assert.equal(normalizeResourcePath('file://server/share/report.pdf'), '\\\\server\\share\\report.pdf');
    assert.equal(joinResourcePath('D:\\课程资料\\', '报告.pdf'), 'D:\\课程资料\\报告.pdf');
    assert.equal(joinResourcePath('/', 'report.pdf'), '/report.pdf');
    const doc = f.service.createResource(f.owner, file({ localPath: input })); assert.equal(doc.localPath, 'D:\\课程资料\\报告.pdf');
    assert.equal(resourceLocalPathSchema.parse('file:///tmp/report.pdf'), '/tmp/report.pdf');
  });
  it('自定义类别和结构化模板独立；自定义志愿类别参加真实分钟汇总与筛选', t => {
    const f = setup(t); const entry = f.service.createAchievement(f.owner, honor({ category: '公益助教', achievementKind: 'volunteer', volunteerMinutes: 135, startedOn: '2029-12-20', role: '助教志愿者' }));
    assert.equal(entry.achievementKind, 'volunteer'); assert.equal(entry.category, '公益助教'); assert.equal(f.service.workspace(f.owner).volunteerMinutes, 135);
    assert.equal(f.service.listAchievements(f.owner, { category: '公益助教' }).items[0]?.id, entry.id);
    assert.deepEqual(f.service.workspace(f.owner).achievementCategories, [{ name: '公益助教', achievementKind: 'volunteer' }]);
    assert.throws(() => f.service.createAchievement(f.owner, honor({ category: '任意自定义', volunteerMinutes: 20 })), apiError('VALIDATION_FAILED'));
  });
  it('学术编号、证书期限、实践起止日期持久化，非法跨模板/反向日期被拒绝', t => {
    const f = setup(t);
    const certificate = f.service.createAchievement(f.owner, honor({ category: '专业认证', achievementKind: 'certificate', referenceCode: 'CERT-TEST', validUntil: '2032-01-01' }));
    assert.equal(f.service.getAchievement(f.owner, certificate.id).referenceCode, 'CERT-TEST');
    assert.equal(f.service.getAchievement(f.owner, certificate.id).validUntil, '2032-01-01');
    const academic = f.service.createAchievement(f.owner, honor({ category: '论文', achievementKind: 'academic', referenceCode: '10.0000/test', role: '第一作者' })); assert.equal(academic.role, '第一作者');
    for (const values of [{ achievementKind: 'competition', validUntil: '2032-01-01' }, { achievementKind: 'practice', startedOn: '2030-01-02' }, { achievementKind: 'certificate', validUntil: '2029-12-31' }, { achievementKind: 'honor', referenceCode: 'unexpected' }]) assert.throws(() => f.service.createAchievement(f.owner, honor(values)), apiError('VALIDATION_FAILED'));
  });
  it('旧JSON记录读取补齐模板/图标默认，不改版本、正文或数据库内容', t => {
    const f = setup(t), entry = f.service.createAchievement(f.owner, honor({ category: '志愿服务', volunteerMinutes: 90 }));
    const old = { ...entry }; for (const name of ['achievementKind', 'level', 'role', 'referenceCode', 'startedOn', 'validUntil']) delete (old as Record<string, unknown>)[name];
    const oldText = JSON.stringify(old); f.database.execute('UPDATE resource_records SET dto=? WHERE id=?', oldText, entry.id);
    const normalized = f.service.getAchievement(f.owner, entry.id); assert.equal(normalized.achievementKind, 'volunteer'); assert.equal(normalized.version, entry.version); assert.equal(f.service.workspace(f.owner).volunteerMinutes, 90);
    assert.equal(f.database.queryOne<{ dto: string }>('SELECT dto FROM resource_records WHERE id=?', entry.id)?.dto, oldText);
    const website = f.service.createResource(f.owner, link()); const oldLink = { ...website }; delete (oldLink as Record<string, unknown>).linkIcon; f.database.execute('UPDATE resource_records SET dto=? WHERE id=?', JSON.stringify(oldLink), website.id);
    assert.equal(f.service.getResource(f.owner, website.id).linkIcon, 'auto');
  });
  it('旧幂等摘要可按默认字段兼容重放；新非默认图标/模板不能绕过异参冲突', t => {
    const f = setup(t); const input = resourceCreateSchema.parse(link()), entry = f.service.createResource(f.owner, input);
    const previous = { ...input }; delete (previous as Record<string, unknown>).linkIcon; const response = { ...entry }; delete (response as Record<string, unknown>).linkIcon;
    const canonical = (value: unknown): string => { if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`; if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`; return JSON.stringify(value) ?? 'null'; };
    f.database.execute('INSERT INTO resource_idempotency VALUES (?,?,?,?,?,?)', f.owner, 'legacy-create', key('legacy-default'), createHash('sha256').update(canonical(previous)).digest('hex'), JSON.stringify(response), new Date(f.now()).toISOString());
    const replay = f.service.write<ReturnType<ResourceService['createResource']>>(f.owner, 'legacy-create', key('legacy-default'), input, () => { throw new Error('must not execute'); }); assert.equal(replay.id, entry.id); assert.equal(replay.linkIcon, 'auto');
    assert.throws(() => f.service.write(f.owner, 'legacy-create', key('legacy-default'), { ...input, linkIcon: 'code' }, () => null), apiError('IDEMPOTENCY_CONFLICT'));
    const oldHonorInput = { ...achievementCreateSchema.parse(honor({ category: '志愿服务', volunteerMinutes: 90 })) }; for (const name of ['achievementKind', 'level', 'role', 'referenceCode', 'startedOn', 'validUntil']) delete (oldHonorInput as Record<string, unknown>)[name];
    const saved = f.service.createAchievement(f.owner, oldHonorInput); f.database.execute('INSERT INTO resource_idempotency VALUES (?,?,?,?,?,?)', f.owner, 'legacy-honor', key('legacy-honor'), createHash('sha256').update(canonical(oldHonorInput)).digest('hex'), JSON.stringify(saved), new Date(f.now()).toISOString());
    assert.equal(f.service.write<ReturnType<ResourceService['createAchievement']>>(f.owner, 'legacy-honor', key('legacy-honor'), achievementCreateSchema.parse(oldHonorInput), () => { throw new Error('must not execute'); }).id, saved.id);
  });
  it('目录与标签建议来自本人已保存元数据，按模块归类，不读取电脑目录', t => {
    const f = setup(t); f.service.createResource(f.owner, file({ tags: ['文件标签'] })); f.service.createResource(f.owner, link({ tags: ['链接标签'], linkIcon: 'tool' })); f.service.createAchievement(f.owner, honor({ tags: ['成果标签'] })); f.service.createResource(f.other, file({ localPath: 'X:\\别人\\报告.pdf', tags: ['不公开'] }));
    const workspace = f.service.workspace(f.owner); assert.deepEqual(workspace.localDirectories, ['D:\\学习资料']); assert.deepEqual(workspace.tagsByKind, { file: ['文件标签'], link: ['链接标签'], achievement: ['成果标签'] });
    assert.throws(() => f.service.createResource(f.owner, link({ linkIcon: 'remote-favicon' })), apiError('VALIDATION_FAILED'));
  });
});
describe('Resources 多层文件夹与本人边界', () => {
  it('新建子文件夹、移动资料，虚拟目录不会改变本地路径', t => {
    const f = setup(t); const root = f.service.createFolder(f.owner, { name: '课程' }), child = f.service.createFolder(f.owner, { name: '高数', parentId: root.id });
    const doc = f.service.createResource(f.owner, file({ folderId: child.id })); const updated = f.service.updateResource(f.owner, doc.id, file({ folderId: root.id, expectedVersion: doc.version }));
    assert.equal(updated.localPath, doc.localPath); assert.equal(f.service.listResources(f.owner, { folderId: child.id }).items.length, 0); assert.equal(f.service.listResources(f.owner, { folderId: root.id }).items.length, 1);
    assert.equal(f.service.folders(f.owner).find(folder => folder.id === root.id)?.fileCount, 1); assert.equal(f.service.listResources(f.owner, { folderId: 'root' }).items.length, 0);
  });
  it('同层同名（大小写）、自包含、环和超8层被拒绝', t => {
    const f = setup(t); const root = f.service.createFolder(f.owner, { name: 'Study' }), child = f.service.createFolder(f.owner, { name: '子文件夹', parentId: root.id });
    assert.throws(() => f.service.createFolder(f.owner, { name: 'study' }), apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.updateFolder(f.owner, root.id, { name: 'Study', parentId: child.id, expectedVersion: root.version }), apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.updateFolder(f.owner, root.id, { name: 'Study', parentId: root.id, expectedVersion: root.version }), apiError('VALIDATION_FAILED'));
    let parent = child; for (let depth = 3; depth <= 8; depth++) parent = f.service.createFolder(f.owner, { name: `层${depth}`, parentId: parent.id });
    assert.throws(() => f.service.createFolder(f.owner, { name: '第九层', parentId: parent.id }), apiError('VALIDATION_FAILED'));
  });
  it('移动整个子树也检查最大深度；失败不改父关联或版本', t => {
    const f = setup(t); let deep = f.service.createFolder(f.owner, { name: '深层1' }); for (let n = 2; n <= 7; n++) deep = f.service.createFolder(f.owner, { name: `深层${n}`, parentId: deep.id });
    const root = f.service.createFolder(f.owner, { name: '独立目录' }); f.service.createFolder(f.owner, { name: '子目录', parentId: root.id });
    assert.throws(() => f.service.updateFolder(f.owner, root.id, { name: root.name, parentId: deep.id, expectedVersion: root.version }), apiError('VALIDATION_FAILED'));
    assert.equal(f.service.folders(f.owner).find(folder => folder.id === root.id)?.parentId, null);
  });
  it('不递归删除非空文件夹；空文件夹可版本化删除', t => {
    const f = setup(t); const root = f.service.createFolder(f.owner, { name: '课程' }), child = f.service.createFolder(f.owner, { name: '资料', parentId: root.id });
    assert.throws(() => f.service.deleteFolder(f.owner, root.id, root.version), apiError('VERSION_CONFLICT'));
    const doc = f.service.createResource(f.owner, file({ folderId: child.id })); assert.throws(() => f.service.deleteFolder(f.owner, child.id, child.version), apiError('VERSION_CONFLICT'));
    f.service.deleteRecord(f.owner, doc.id, doc.version, 'resource'); f.service.deleteFolder(f.owner, child.id, child.version); f.service.deleteFolder(f.owner, root.id, root.version); assert.equal(f.service.folders(f.owner).length, 0);
  });
  it('跨账号资源、父文件夹、图片与成果关联统一404，查询不泄露内容', async t => {
    const f = setup(t), folder = f.service.createFolder(f.other, { name: '私有' }), doc = f.service.createResource(f.other, file()), image = await picture(f, f.other);
    assert.throws(() => f.service.getResource(f.owner, doc.id), apiError('NOT_FOUND'));
    assert.throws(() => f.service.createResource(f.owner, file({ folderId: folder.id })), apiError('NOT_FOUND'));
    assert.throws(() => f.service.createFolder(f.owner, { name: '绕过', parentId: folder.id }), apiError('NOT_FOUND'));
    assert.throws(() => f.service.listResources(f.owner, { folderId: folder.id }), apiError('NOT_FOUND'));
    assert.throws(() => f.service.createResource(f.owner, file({ imageIds: [image.ready.id] })), apiError('NOT_FOUND'));
    assert.throws(() => f.service.createAchievement(f.owner, honor({ resourceIds: [doc.id] })), apiError('NOT_FOUND'));
    assert.throws(() => f.service.images.content(f.owner, image.ready.id), apiError('NOT_FOUND')); assert.equal(f.service.workspace(f.owner).fileCount, 0);
  });
});
describe('Resources CRUD、CAS、分页和事务', () => {
  it('修改标签、说明、分类，搜索和标签筛选使用已保存元数据', t => {
    const f = setup(t); const doc = f.service.createResource(f.owner, file()); const updated = f.service.updateResource(f.owner, doc.id, file({ category: '竞赛材料', tags: ['建模'], description: '线性规划笔记', expectedVersion: doc.version }));
    assert.equal(updated.version, 2); assert.equal(f.service.listResources(f.owner, { q: '线性规划', category: '竞赛材料', tag: '建模', fileType: 'pdf' }).items.length, 1);
    assert.equal(f.service.listResources(f.owner, { q: 'D:\\学习资料' }).items.length, 1); assert.equal(f.service.listResources(f.owner, { tag: '不存在' }).items.length, 0);
    assert.throws(() => f.service.updateResource(f.owner, doc.id, file({ expectedVersion: 1 })), apiError('VERSION_CONFLICT'));
    assert.throws(() => f.service.deleteRecord(f.owner, doc.id, 1, 'resource'), apiError('VERSION_CONFLICT'));
    assert.throws(() => f.service.updateResource(f.owner, doc.id, { ...link(), expectedVersion: 2 }), apiError('VALIDATION_FAILED'));
  });
  it('关联文件不复制原文；解除关联后可删除资料，不破坏成果', t => {
    const f = setup(t), doc = f.service.createResource(f.owner, file()), achievement = f.service.createAchievement(f.owner, honor({ resourceIds: [doc.id] }));
    assert.throws(() => f.service.deleteRecord(f.owner, doc.id, doc.version, 'resource'), apiError('VERSION_CONFLICT'));
    f.service.updateAchievement(f.owner, achievement.id, honor({ resourceIds: [], expectedVersion: achievement.version }));
    const deleted = f.service.deleteRecord(f.owner, doc.id, doc.version, 'resource'); assert.equal(deleted.version, 2); assert.equal(f.service.workspace(f.owner).fileCount, 0); assert.equal(f.service.getAchievement(f.owner, achievement.id).version, 2);
  });
  it('同键重试只写一条，同键异参409，不跨账号/operation复用结果', t => {
    const f = setup(t); const input = resourceCreateSchema.parse(file()), write = () => f.service.write(f.owner, 'createResource', key('idempotent'), input, () => f.service.createResource(f.owner, input));
    const first = write(); assert.equal(write().id, first.id); assert.equal(f.service.workspace(f.owner).fileCount, 1);
    assert.throws(() => f.service.write(f.owner, 'createResource', key('idempotent'), { ...input, title: 'changed' }, () => null), apiError('IDEMPOTENCY_CONFLICT'));
    const other = f.service.write(f.other, 'createResource', key('idempotent'), input, () => f.service.createResource(f.other, input)); assert.notEqual(other.id, first.id);
    assert.throws(() => f.service.write(f.owner, 'createResource', 'short', input, () => null), apiError('VALIDATION_FAILED'));
  });
  it('事务失败不留下记录、图片关联、幂等结果或通知事件', t => {
    const f = setup(t); const before = f.service.eventCursor(f.owner);
    assert.throws(() => f.service.write(f.owner, 'failure', key('rollback'), file(), () => { f.service.createResource(f.owner, file()); throw new Error('simulated failure'); }));
    assert.equal(f.service.workspace(f.owner).fileCount, 0); assert.equal(f.service.eventCursor(f.owner), before); assert.equal(f.database.queryOne<{ total: number }>('SELECT COUNT(*) AS total FROM resource_idempotency')?.total, 0);
  });
  it('稳定游标不重不漏，绑定账号/过滤条件/期限，篡改拒绝', t => {
    const f = setup(t); for (let n = 0; n < 7; n++) f.service.createResource(f.owner, file({ title: `资料${n}.pdf`, fileName: `资料${n}.pdf` }));
    const seen = new Set<string>(); let cursor: string | undefined; do { const page = f.service.listResources(f.owner, { limit: 2, ...(cursor ? { cursor } : {}) }); for (const item of page.items) { assert.ok(!seen.has(item.id)); seen.add(item.id); } cursor = page.nextCursor ?? undefined; } while (cursor); assert.equal(seen.size, 7);
    const next = f.service.listResources(f.owner, { limit: 2 }).nextCursor!;
    assert.throws(() => f.service.listResources(f.other, { limit: 2, cursor: next }), apiError('CURSOR_EXPIRED'));
    assert.throws(() => f.service.listResources(f.owner, { limit: 2, q: '资料', cursor: next }), apiError('CURSOR_EXPIRED'));
    assert.throws(() => f.service.listResources(f.owner, { limit: 2, cursor: `${next}x` }), apiError('CURSOR_EXPIRED'));
    f.clock.now += 86400001; assert.throws(() => f.service.listResources(f.owner, { limit: 2, cursor: next }), apiError('CURSOR_EXPIRED'));
  });
  it('成果按取得日期排序，志愿汇总只使用本人声明分钟数', t => {
    const f = setup(t); f.service.createAchievement(f.owner, honor({ achievedOn: '2030-01-03' })); f.service.createAchievement(f.owner, honor({ achievedOn: '2030-01-02', category: '志愿服务', volunteerMinutes: 90 })); f.service.createAchievement(f.other, honor({ category: '志愿服务', volunteerMinutes: 600 }));
    assert.equal(f.service.listAchievements(f.owner, {}).items[0]?.achievedOn, '2030-01-03'); assert.equal(f.service.workspace(f.owner).volunteerMinutes, 90);
  });
});
describe('Resources 真实私有展示图片，不接受原文件', () => {
  it('预留/校验/完成/引用；原字节转换成 WebP，重复PUT不重复占空间', async t => {
    const f = setup(t), p = await picture(f); assert.equal(p.ready.state, 'ready'); const dto = f.service.images.get(f.owner, p.ready.id); assert.equal(dto.mimeType, 'image/webp'); assert.equal(dto.width, 32);
    const repeat = await f.service.images.put(f.owner, p.ready.id, p.bytes, p.hash, () => {}); assert.equal(repeat.version, p.ready.version);
    f.service.createResource(f.owner, file({ imageIds: [p.ready.id] })); assert.equal(f.service.images.getUpload(f.owner, p.ready.id).state, 'consumed'); const meta = await sharp(f.service.images.content(f.owner, p.ready.id)).metadata(); assert.equal(meta.format, 'webp'); assert.equal(meta.exif, undefined);
  });
  it('未完成、错hash、伪图片和损坏内容被拒绝，PDF不进入图片解码链', async t => {
    const f = setup(t); const bytes = Buffer.from('%PDF-not-an-image'), hash = createHash('sha256').update(bytes).digest('hex'); const ticket = f.service.images.reserve(f.owner, { filename: 'pretend.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash });
    assert.throws(() => f.service.createResource(f.owner, file({ imageIds: [ticket.id] })), apiError('MEDIA_INVALID'));
    await assert.rejects(() => f.service.images.put(f.owner, ticket.id, bytes, hash, () => {}), apiError('MEDIA_INVALID'));
    await assert.rejects(() => f.service.images.put(f.owner, ticket.id, bytes, '0'.repeat(64), () => {}), apiError('MEDIA_INVALID'));
    assert.throws(() => f.service.images.complete(f.owner, ticket.id, ticket.version), apiError('MEDIA_INVALID'));
    assert.equal(f.service.workspace(f.owner).fileCount, 0);
  });
  it('上传处理期间撤销会话不能提交，尺寸超限拒绝', async t => {
    const f = setup(t); const bytes = await sharp({ create: { width: 30, height: 30, channels: 3, background: '#fff' } }).png().toBuffer(), hash = createHash('sha256').update(bytes).digest('hex'); const ticket = f.service.images.reserve(f.owner, { filename: 'certificate.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash }); let checks = 0;
    await assert.rejects(() => f.service.images.put(f.owner, ticket.id, bytes, hash, () => { if (++checks === 2) throw new Error('revoked'); }), /revoked/); assert.equal(f.service.images.getUpload(f.owner, ticket.id).state, 'reserved');
    const oversized = await sharp({ create: { width: 5001, height: 5000, channels: 3, background: '#fff' } }).png().toBuffer(), bigHash = createHash('sha256').update(oversized).digest('hex'); const big = f.service.images.reserve(f.owner, { filename: 'oversized.png', mimeType: 'image/png', sizeBytes: oversized.length, sha256: bigHash }); await assert.rejects(() => f.service.images.put(f.owner, big.id, oversized, bigHash, () => {}), apiError('MEDIA_INVALID'));
  });
  it('共享图片只在最后关联移除时删除；退出后不能通过图片ID下载', async t => {
    const f = setup(t), p = await picture(f), first = f.service.createResource(f.owner, file({ imageIds: [p.ready.id] })), second = f.service.createAchievement(f.owner, honor({ imageIds: [p.ready.id] }));
    f.service.deleteRecord(f.owner, first.id, first.version, 'resource'); assert.ok(f.service.images.content(f.owner, p.ready.id).length);
    f.service.deleteRecord(f.owner, second.id, second.version, 'achievement'); assert.throws(() => f.service.images.content(f.owner, p.ready.id), apiError('NOT_FOUND'));
  });
  it('配额包含未完成预留；24小时孤儿清理不会删除已绑定图片', async t => {
    const f = setup(t), p = await picture(f); f.service.createResource(f.owner, file({ imageIds: [p.ready.id] })); const orphan = await picture(f); f.clock.now += 86400001; assert.equal(f.service.images.getUpload(f.owner, orphan.ready.id).state, 'expired'); f.service.images.purge(f.owner); assert.throws(() => f.service.images.getUpload(f.owner, orphan.ready.id), apiError('NOT_FOUND')); assert.ok(f.service.images.content(f.owner, p.ready.id).length);
    f.database.execute('UPDATE resource_image_uploads SET size_bytes=? WHERE id=?', RESOURCE_IMAGE_QUOTA_BYTES, p.ready.id); assert.throws(() => f.service.images.reserve(f.owner, { filename: 'full.png', mimeType: 'image/png', sizeBytes: 1, sha256: '0'.repeat(64) }), apiError('STORAGE_QUOTA_EXCEEDED'));
  });
});

describe('Resources 真实HTTP合同、认证与binary', () => {
  it('metadata CRUD、JSON错误、幂等、跨账号/撤销、图片上传和未开放原文路由', async t => {
    const f = setup(t), tokens = issueTokens({ id: f.owner, studentNo: 'TEST', email: 'test@example.test' }), other = issueTokens({ id: f.other, studentNo: 'OTHER', email: 'other@example.test' });
    for (const [owner, token] of [[f.owner, tokens], [f.other, other]] as const) { assert.ok(token.sessionId); f.database.execute('INSERT INTO auth_sessions(id,user_id,expires_at) VALUES (?,?,?)', token.sessionId, owner, new Date(f.now() + 86400000).toISOString()); }
    const app = express(); app.use(express.json({ limit: '64kb' })); app.use(createResourceRouter(f.service)); app.use(notFoundHandler); app.use(errorHandler);
    const server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
    const address = server.address(); assert.ok(address && typeof address === 'object'); const base = `http://127.0.0.1:${address.port}/api/v1`;
    const request = (path: string, init: RequestInit = {}) => fetch(base + path, { ...init, headers: { Authorization: `Bearer ${tokens.accessToken}`, 'Content-Type': 'application/json', ...init.headers }, signal: AbortSignal.timeout(5000) });
    const post = (path: string, body: unknown, logicalKey = key('http-create')) => request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Idempotency-Key': logicalKey } });
    const response = await post('/resources', file()); assert.equal(response.status, 201); const payload = await success(response, personalResourceSchema); assert.equal(payload.meta.contractVersion, 1);
    assert.equal((await success(await post('/resources', { ...file(), title: '  实验报告.pdf  ' }), personalResourceSchema)).data.id, payload.data.id); // normalized before digest
    assert.equal((await post('/resources', file({ title: 'changed' }))).status, 409);
    assert.equal((await post('/resources', file({ uploadId: 'original' }), key('bad-upload'))).status, 422);
    assert.equal((await post('/resources', file(), '')).status, 422);
    assert.equal((await request('/resources', { method: 'POST', body: '{' })).status, 400);
    assert.equal((await request('/resources', { headers: { Authorization: '' } })).status, 401);
    assert.equal((await request(`/resources/${payload.data.id}`, { headers: { Authorization: `Bearer ${other.accessToken}` } })).status, 404);
    assert.equal((await request(`/resources/${payload.data.id}/content`)).status, 404);
    const p = await picture(f); const content = await request(`/resource-images/${p.ready.id}/content`); assert.equal(content.headers.get('content-type'), 'image/webp'); assert.equal(content.headers.get('cache-control'), 'private, no-store'); await content.arrayBuffer();
    assert.equal((await request(`/resource-images/${p.ready.id}/content`, { headers: { Authorization: `Bearer ${other.accessToken}` } })).status, 404);
    const bytes = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#d7edff' } }).png().toBuffer(), hash = createHash('sha256').update(bytes).digest('hex'); const ticketPayload = await success(await post('/resource-image-uploads', { filename: 'sample.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash }, key('binary-http')), ticketSchema);
    const uploaded = await request(`/resource-image-uploads/${ticketPayload.data.id}/content`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'X-Content-Sha256': hash }, body: bytes }); assert.equal(uploaded.status, 200); const uploadedData = (await success(uploaded, ticketSchema)).data;
    const ready = await post(`/resource-image-uploads/${ticketPayload.data.id}/complete`, { expectedVersion: uploadedData.version }, key('binary-complete')); assert.equal(ready.status, 200);
    const folder = await success(await post('/resource-folders', { name: 'HTTP文件夹' }, key('folder-http')), resourceFolderSchema); assert.equal(folder.data.name, 'HTTP文件夹');
    const achievement = await post('/achievements', honor({ imageIds: [ticketPayload.data.id] }), key('honor-http')); assert.equal(achievement.status, 201);
    assert.ok(tokens.sessionId); f.database.execute('UPDATE auth_sessions SET revoked_at=? WHERE id=?', new Date(f.now()).toISOString(), tokens.sessionId);
    assert.equal((await request(`/resource-images/${p.ready.id}/content`)).status, 401); assert.equal((await request('/resource-workspace')).status, 401);
  });
});

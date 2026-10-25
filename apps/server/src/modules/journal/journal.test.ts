import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { journalFilterSchema, journalToday, journalWeekRange, JOURNAL_MAX_IMAGE_BYTES, type JournalInput } from '@orulink/shared';
import { authFixture, apiError } from '../../test-support/auth.js';
import { issueTokens } from '../../lib/jwt.js';
import { errorHandler } from '../../middleware/error.js';
import { JournalService } from './service.js';
import { createJournalRouter } from './routes.js';
import { normalizeJournalImage } from './media.js';

function fixture(t: Parameters<typeof authFixture>[0]) {
  const f = authFixture(t); const user = f.seedUser(); const other = f.seedUser(2);
  const service = new JournalService(f.database, f.now);
  const tokens = issueTokens({ id: user.id, studentNo: user.student_no, email: user.email });
  f.repository.insertRefreshToken({ userId: user.id, sessionId: tokens.sessionId, jti: tokens.refreshJti, token: tokens.refreshToken,
    expiresAt: new Date(f.now() + 604800000), userAgent: null, ipAddress: null });
  const input = (overrides: Partial<JournalInput> = {}): JournalInput => ({ journalDate: journalToday(f.now()), kind: 'diary', title: '校园日记', content: '# 今天\n完成了实验。', format: 'markdown',
    localTime: '18:30', location: '图书馆', weather: '晴', mood: 'good', tags: ['学习', '自定义'], mediaIds: [], coverMediaId: null, ...overrides });
  const count = (table: string) => f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n;
  async function image() {
    const bytes = await sharp({ create: { width: 24, height: 16, channels: 3, background: '#b5ddfd' } }).png().toBuffer();
    const hash = createHash('sha256').update(bytes).digest('hex');
    const reserved = service.media.reserve(user.id, { purpose: 'journal_attachment', filename: '../private.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash, scope: { kind: 'personal', organizationId: null }, targetId: null });
    const uploaded = await service.media.put(user.id, reserved.id, bytes, hash);
    const ready = service.media.complete(user.id, reserved.id, uploaded.version);
    return { bytes, hash, reserved, uploaded, ready };
  }
  return { ...f, user, other, service, tokens, input, count, image };
}

describe('私人日记 service', () => {
  it('按统一最小创建输入填充默认值，不引入演示数据', t => {
    const f = fixture(t); assert.equal(f.count('journal_entries'), 0);
    const entry = f.service.create(f.user.id, { journalDate: '2026-10-02', content: '一天', format: 'markdown' });
    assert.equal(entry.kind, 'diary'); assert.equal(entry.localTime, null); assert.equal(entry.title, ''); assert.deepEqual(entry.mediaIds, []);
    assert.equal(entry.ownerUserId, f.user.id); assert.equal(entry.version, 1);
    assert.equal(f.service.versions(f.user.id, entry.id).items[0]?.snapshot.weather, null);
  });
  it('日期时间地点天气心情标签及 Markdown 原文持久化', t => {
    const f = fixture(t); const input = f.input(); const entry = f.service.create(f.user.id, input);
    for (const [key, value] of Object.entries(input)) assert.deepEqual(entry[key as keyof JournalInput], value);
    assert.deepEqual(f.service.get(f.user.id, entry.id), entry);
    const event = JSON.parse(String(f.db.prepare('SELECT dto FROM robot_events').get()?.dto));
    assert.equal(event.type, 'journal.updated'); assert.equal(event.change, 'created'); assert.ok(!JSON.stringify(event).includes(input.content));
  });
  it('日记心情支持新预设与自定义，保留旧记录和版本，空白或超长拒绝', t => {
    const f = fixture(t); const entry = f.service.create(f.user.id, f.input({ mood: 'relaxed' }));
    const custom = f.service.update(f.user.id, entry.id, { expectedVersion: 1, mood: ' 有点想家 ' });
    assert.equal(f.service.get(f.user.id, entry.id).mood, '有点想家');
    assert.equal(f.service.versions(f.user.id, entry.id).items.at(-1)?.snapshot.mood, 'relaxed');
    const cleared = f.service.update(f.user.id, entry.id, { expectedVersion: custom.version, mood: null });
    assert.equal(cleared.mood, null);
    for (const mood of ['good', 'neutral', 'low']) assert.equal(f.service.create(f.user.id, f.input({ mood })).mood, mood);
    for (const mood of ['   ', '心'.repeat(21)]) assert.throws(() => f.service.create(f.user.id, f.input({ mood })), apiError('VALIDATION_FAILED'));
  });
  it('日记心情与标签日期组合筛选，统计和分页隔离账号及回收站', t => {
    const f = fixture(t);
    const first = f.service.create(f.user.id, f.input({ mood: '有点想家', journalDate: '2026-10-03', tags: ['成长'] }));
    f.service.create(f.user.id, f.input({ mood: '有点想家', kind: 'note', journalDate: '2026-09-10', tags: ['朋友'] }));
    f.service.create(f.user.id, f.input({ mood: 'good', journalDate: '2026-10-03', tags: ['成长'] }));
    f.service.create(f.other.id, f.input({ mood: '有点想家', tags: ['成长'] }));
    assert.deepEqual(f.service.list(f.user.id, { mood: '有点想家', tag: '成长', month: '2026-10' }).items.map(entry => entry.id), [first.id]);
    assert.equal(f.service.list(f.user.id, { mood: '有点想家', kind: 'note' }).items.length, 1);
    assert.equal(f.service.list(f.user.id, { mood: "' OR 1=1 --" }).items.length, 0);
    const page = f.service.list(f.user.id, { mood: '有点想家', limit: 1 }); assert.ok(page.nextCursor);
    assert.throws(() => f.service.list(f.user.id, { mood: 'good', limit: 1, cursor: page.nextCursor }), apiError('CURSOR_EXPIRED'));
    assert.equal(f.service.list(f.user.id, { mood: '有点想家', limit: 1, cursor: page.nextCursor }).items.length, 1);
    assert.equal(f.service.overview(f.user.id, '2026-10').moods.find(item => item.mood === '有点想家')?.count, 2);
    f.service.delete(f.user.id, first.id, first.version);
    assert.equal(f.service.overview(f.user.id, '2026-10').moods.find(item => item.mood === '有点想家')?.count, 1);
    assert.equal(f.service.list(f.user.id, { mood: '有点想家', deleted: 'true' }).items.length, 1);
    f.service.restore(f.user.id, first.id, 2);
    assert.equal(f.service.overview(f.user.id, '2026-10').moods.find(item => item.mood === '有点想家')?.count, 2);
  });
  it('新接口严格拒绝自报 owner、无效日期时间、空白正文、重复标签', t => {
    const f = fixture(t);
    for (const input of [{ ...f.input(), ownerUserId: f.other.id }, f.input({ journalDate: '2026-02-30' }), f.input({ localTime: '25:00' }), f.input({ content: ' \n ' }), f.input({ tags: ['学习', '学习'] }), f.input({ content: 'x'.repeat(20001) })]) {
      assert.throws(() => f.service.create(f.user.id, input), apiError('VALIDATION_FAILED'));
    }
    assert.equal(f.count('journal_entries'), 0);
  });
  it('跨账号列表、详情、版本、修改、删除与恢复全部隔离', t => {
    const f = fixture(t); const entry = f.service.create(f.user.id, f.input());
    assert.equal(f.service.list(f.other.id, {}).items.length, 0);
    for (const action of [() => f.service.get(f.other.id, entry.id), () => f.service.versions(f.other.id, entry.id), () => f.service.update(f.other.id, entry.id, { expectedVersion: 1, title: '偷改' }), () => f.service.delete(f.other.id, entry.id, 1), () => f.service.restore(f.other.id, entry.id, 1)]) assert.throws(action, apiError('NOT_FOUND'));
  });
  it('session 撤销、过期、停用立即阻止访问，不能仅验证 JWT', t => {
    const f = fixture(t); const header = `Bearer ${f.tokens.accessToken}`;
    assert.equal(f.service.actor(header), f.user.id);
    assert.throws(() => f.service.actor(undefined), apiError('UNAUTHORIZED'));
    f.database.execute("UPDATE users SET status='disabled' WHERE id=?", f.user.id);
    assert.throws(() => f.service.actor(header), apiError('FORBIDDEN'));
    f.database.execute("UPDATE users SET status='active' WHERE id=?", f.user.id);
    f.database.execute('UPDATE auth_sessions SET expires_at=? WHERE id=?', new Date(f.now()).toISOString(), f.tokens.sessionId as string);
    assert.throws(() => f.service.actor(header), apiError('SESSION_REVOKED'));
  });
  it('幂等同键重放只产生一条记录/历史/事件，同键异参拒绝', t => {
    const f = fixture(t); const input = f.input(); const key = 'journal_test_key_0001';
    const first = f.service.write(f.user.id, key, 'create', input, () => f.service.create(f.user.id, input));
    const again = f.service.write(f.user.id, key, 'create', { ...input }, () => { throw new Error('must not run'); });
    assert.deepEqual(again, first); assert.equal(f.count('journal_versions'), 1); assert.equal(f.count('robot_events'), 1);
    assert.throws(() => f.service.write(f.user.id, key, 'create', { ...input, title: 'different' }, () => null), apiError('IDEMPOTENCY_CONFLICT'));
    assert.throws(() => f.service.write(f.user.id, 'bad', 'create', input, () => null), apiError('VALIDATION_FAILED'));
  });
  it('PATCH CAS 冲突保留原文，空 PATCH 拒绝，无变化不造多余版本', t => {
    const f = fixture(t); const first = f.service.create(f.user.id, f.input());
    assert.throws(() => f.service.update(f.user.id, first.id, { expectedVersion: 1 }), apiError('VALIDATION_FAILED'));
    const updated = f.service.update(f.user.id, first.id, { expectedVersion: 1, title: '新版' });
    assert.equal(updated.version, 2); assert.equal(updated.weather, first.weather);
    assert.throws(() => f.service.update(f.user.id, first.id, { expectedVersion: 1, content: '旧窗口' }), apiError('VERSION_CONFLICT'));
    assert.equal(f.service.get(f.user.id, first.id).content, first.content);
    assert.equal(f.service.update(f.user.id, first.id, { expectedVersion: 2, title: '新版' }).version, 2);
    assert.equal(f.count('journal_versions'), 2);
  });
  it('历史快照含所有元信息；载入旧快照保存会产生新版本', t => {
    const f = fixture(t); const first = f.service.create(f.user.id, f.input());
    const second = f.service.update(f.user.id, first.id, { expectedVersion: 1, content: '新版', weather: '雨', tags: ['实验'] });
    const old = f.service.versions(f.user.id, first.id).items.at(-1); assert.ok(old);
    const restored = f.service.update(f.user.id, first.id, { ...old.snapshot, expectedVersion: second.version });
    assert.equal(restored.version, 3); assert.equal(restored.weather, '晴'); assert.deepEqual(restored.tags, ['学习', '自定义']);
  });
  it('日历、日期、标签、类型、搜索过滤共用真实存储；LIKE 特殊字符不注入', t => {
    const f = fixture(t);
    f.service.create(f.user.id, f.input({ journalDate: '2026-10-02', title: '100%校园', tags: ['学习'] }));
    f.service.create(f.user.id, f.input({ journalDate: '2026-10-02', kind: 'note', content: '随手灵感', tags: ['灵感'] }));
    f.service.create(f.user.id, f.input({ journalDate: '2026-09-20', title: '别的月' }));
    assert.equal(f.service.list(f.user.id, { month: '2026-10', kind: 'diary', tag: '学习' }).items.length, 1);
    assert.equal(f.service.list(f.user.id, { date: '2026-10-02' }).items.length, 2);
    assert.equal(f.service.list(f.user.id, { q: '%' }).items.length, 1);
    assert.equal(f.service.list(f.user.id, { q: "' OR 1=1 --" }).items.length, 0);
    const overview = f.service.overview(f.user.id, '2026-10');
    assert.equal(overview.diaryCount, 1); assert.equal(overview.noteCount, 1); assert.equal(overview.recordedDays, 1);
    assert.equal(overview.days[0]?.date, '2026-10-02'); assert.equal(overview.tags.find(tag => tag.tag === '学习')?.count, 2);
    f.service.create(f.user.id, f.input({ journalDate: '2026-08-01', title: '已知时间', tags: [] }));
    f.service.create(f.user.id, f.input({ journalDate: '2026-08-01', title: '未填写时间', localTime: null, tags: [] }));
    assert.equal(f.service.list(f.user.id, { date: '2026-08-01' }).items[0]?.title, '已知时间');
  });
  it('日记周范围包含跨月的周一到周日，查询与分页绑定完整时间段', t => {
    const f = fixture(t); const range = journalWeekRange('2026-10-03');
    assert.deepEqual(range, { dateFrom: '2026-09-28', dateTo: '2026-10-04' });
    assert.deepEqual(journalWeekRange('2026-09-28'), range); assert.deepEqual(journalWeekRange('2026-10-04'), range);
    assert.deepEqual(journalWeekRange('2026-01-01'), { dateFrom: '2025-12-29', dateTo: '2026-01-04' });
    assert.equal(journalWeekRange('2000-01-01').dateFrom, '2000-01-01');
    assert.equal(journalWeekRange('2100-12-31').dateTo, '2100-12-31');
    for (const journalDate of ['2026-09-27', '2026-09-28', '2026-09-30', '2026-10-01', '2026-10-04', '2026-10-05']) f.service.create(f.user.id, f.input({ journalDate }));
    f.service.create(f.other.id, f.input({ journalDate: '2026-10-01' }));
    assert.deepEqual(f.service.list(f.user.id, range).items.map(entry => entry.journalDate), ['2026-10-04', '2026-10-01', '2026-09-30', '2026-09-28']);
    const page = f.service.list(f.user.id, { ...range, limit: 2 }); assert.ok(page.nextCursor);
    assert.equal(f.service.list(f.user.id, { ...range, limit: 2, cursor: page.nextCursor }).items.length, 2);
    assert.throws(() => f.service.list(f.user.id, { dateFrom: '2026-10-01', dateTo: range.dateTo, limit: 2, cursor: page.nextCursor }), apiError('CURSOR_EXPIRED'));
    assert.throws(() => f.service.list(f.user.id, { dateFrom: '2026-10-04', dateTo: '2026-09-28' }), apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.list(f.user.id, { dateFrom: '2026-02-30' }), apiError('VALIDATION_FAILED'));
  });
  it('稳定游标分页不会漏同时间记录；游标不可跨用户/过滤或篡改', t => {
    const f = fixture(t); for (let i = 0; i < 7; i++) f.service.create(f.user.id, f.input({ title: String(i) }));
    const first = f.service.list(f.user.id, { limit: 3 }); assert.ok(first.nextCursor);
    const second = f.service.list(f.user.id, { limit: 3, cursor: first.nextCursor });
    const third = f.service.list(f.user.id, { limit: 3, cursor: second.nextCursor });
    assert.equal(new Set([...first.items, ...second.items, ...third.items].map(entry => entry.id)).size, 7); assert.equal(third.hasMore, false);
    assert.throws(() => f.service.list(f.other.id, { limit: 3, cursor: first.nextCursor }), apiError('CURSOR_EXPIRED'));
    assert.throws(() => f.service.list(f.user.id, { limit: 3, kind: 'note', cursor: first.nextCursor }), apiError('CURSOR_EXPIRED'));
    assert.throws(() => f.service.list(f.user.id, { limit: 3, cursor: (first.nextCursor ?? '').slice(0, -4) + 'xxxx' }), apiError('CURSOR_EXPIRED'));
    f.clock.now += 86400001; assert.throws(() => f.service.list(f.user.id, { limit: 3, cursor: first.nextCursor }), apiError('CURSOR_EXPIRED'));
  });
  it('版本列表支持独立授权分页，不能拿别篇版本游标', t => {
    const f = fixture(t); let entry = f.service.create(f.user.id, f.input());
    for (let i = 0; i < 4; i++) entry = f.service.update(f.user.id, entry.id, { expectedVersion: entry.version, title: `版本${i}` });
    const page = f.service.versions(f.user.id, entry.id, 2); assert.equal(page.items[0]?.version, 5); assert.ok(page.nextCursor);
    assert.equal(f.service.versions(f.user.id, entry.id, 2, page.nextCursor).items[0]?.version, 3);
    const otherEntry = f.service.create(f.user.id, f.input());
    assert.throws(() => f.service.versions(f.user.id, otherEntry.id, 2, page.nextCursor ?? undefined), apiError('CURSOR_EXPIRED'));
  });
  it('软删除从日历/标签/时间线消失；CAS 恢复重新纳入统计', t => {
    const f = fixture(t); const entry = f.service.create(f.user.id, f.input());
    const deleted = f.service.delete(f.user.id, entry.id, 1); assert.equal(deleted.version, 2);
    assert.equal(f.service.list(f.user.id, {}).items.length, 0); assert.equal(f.service.list(f.user.id, { deleted: 'true' }).items.length, 1);
    assert.equal(f.service.overview(f.user.id, entry.journalDate.slice(0, 7)).diaryCount, 0);
    assert.throws(() => f.service.update(f.user.id, entry.id, { expectedVersion: 2, title: '错误' }), apiError('NOT_FOUND'));
    assert.throws(() => f.service.restore(f.user.id, entry.id, 1), apiError('VERSION_CONFLICT'));
    assert.equal(f.service.restore(f.user.id, entry.id, deleted.version).version, 3);
    assert.equal(f.service.list(f.user.id, {}).items.length, 1);
  });
  it('常用标签独立保存、CAS、多账号隔离；移除常用不删除日记标签', t => {
    const f = fixture(t); f.service.create(f.user.id, f.input());
    const preferences = f.service.setPreferences(f.user.id, { expectedVersion: 1, favoriteTags: ['我的标签'] });
    assert.equal(preferences.version, 2); assert.deepEqual(f.service.preferences(f.other.id).favoriteTags, []);
    assert.throws(() => f.service.setPreferences(f.user.id, { expectedVersion: 1, favoriteTags: [] }), apiError('VERSION_CONFLICT'));
    assert.deepEqual(f.service.setPreferences(f.user.id, { expectedVersion: 2, favoriteTags: [] }).favoriteTags, []);
    assert.equal(f.service.list(f.user.id, { tag: '学习' }).items.length, 1);
  });
  it('往年今日只取本人未删除的同月日，不混入其他用户', t => {
    const f = fixture(t); f.service.create(f.user.id, f.input({ journalDate: '2028-01-01' }));
    f.service.create(f.other.id, f.input({ journalDate: '2027-01-01' }));
    f.service.create(f.user.id, f.input({ journalDate: '2029-01-02' }));
    assert.equal(f.service.overview(f.user.id, '2030-01').memories.length, 1);
  });
  it('列表拒绝未知参数、负 limit、畸形日期和不匹配日期/月', () => {
    for (const query of [{ owner: 'other' }, { limit: '0' }, { date: '2026-02-30' }, { month: '2026-10', date: '2026-09-01' }, { deleted: '1' }]) assert.equal(journalFilterSchema.safeParse(query).success, false);
  });
});

describe('私有图片传输、存储和引用', () => {
  it('reserve→hash PUT→complete；实际解码转 WebP，路径只作为元数据', async t => {
    const f = fixture(t); const image = await f.image(); const media = f.service.media.get(f.user.id, image.ready.id);
    assert.equal(media.filename, '../private.png'); assert.equal(media.mimeType, 'image/webp'); assert.equal(media.width, 24);
    const decoded = await sharp(f.service.media.content(f.user.id, image.ready.id)).metadata(); assert.equal(decoded.format, 'webp'); assert.equal(decoded.exif, undefined);
    assert.equal(image.ready.state, 'ready'); assert.equal(image.ready.version, 3);
    assert.equal((await f.service.media.put(f.user.id, image.ready.id, image.bytes, image.hash)).version, 3);
    const jpeg = await sharp(image.bytes).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const rotated = await normalizeJournalImage(jpeg, 'image/jpeg'); assert.equal(rotated.width, 16); assert.equal(rotated.height, 24);
    assert.equal((await sharp(rotated.bytes).metadata()).exif, undefined);
    assert.equal((await normalizeJournalImage(f.service.media.content(f.user.id, image.ready.id), 'image/webp')).width, 24);
  });
  it('跨账号 ticket、媒体、字节、日记引用及封面拒绝', async t => {
    const f = fixture(t); const image = await f.image();
    assert.throws(() => f.service.media.getUpload(f.other.id, image.ready.id), apiError('NOT_FOUND'));
    assert.throws(() => f.service.media.content(f.other.id, image.ready.id), apiError('NOT_FOUND'));
    await assert.rejects(f.service.media.put(f.other.id, image.ready.id, image.bytes, image.hash), apiError('NOT_FOUND'));
    assert.throws(() => f.service.create(f.other.id, f.input({ mediaIds: [image.ready.id], coverMediaId: image.ready.id })), apiError('NOT_FOUND'));
    assert.throws(() => f.service.create(f.user.id, f.input({ coverMediaId: image.ready.id })), apiError('VALIDATION_FAILED'));
  });
  it('SHA、长度、声明 MIME、伪造或截断图片都必须拒绝', async t => {
    const f = fixture(t); const image = await f.image();
    await assert.rejects(f.service.media.put(f.user.id, image.ready.id, image.bytes, 'a'.repeat(64)), apiError('MEDIA_INVALID'));
    await assert.rejects(f.service.media.put(f.user.id, image.ready.id, image.bytes.subarray(0, 20), image.hash), apiError('MEDIA_INVALID'));
    await assert.rejects(normalizeJournalImage(image.bytes, 'image/jpeg'), apiError('MEDIA_INVALID'));
    await assert.rejects(normalizeJournalImage(Buffer.from('<svg><script>bad</script></svg>'), 'image/png'), apiError('MEDIA_INVALID'));
    await assert.rejects(normalizeJournalImage(image.bytes.subarray(0, 40), 'image/png'), apiError('MEDIA_INVALID'));
    await assert.rejects(normalizeJournalImage(Buffer.alloc(JOURNAL_MAX_IMAGE_BYTES + 1), 'image/png'), apiError('UPLOAD_TOO_LARGE'));
  });
  it('未完成图片不能被日记引用；任一图片失败则整体事务回滚', async t => {
    const f = fixture(t); const image = await f.image();
    assert.throws(() => f.service.write(f.user.id, 'journal_rollback_001', 'create', {}, () => f.service.create(f.user.id, f.input({ mediaIds: [image.ready.id, 'jimg_missing'] }))), apiError('NOT_FOUND'));
    assert.equal(f.count('journal_entries'), 0); assert.equal(f.count('journal_versions'), 0); assert.equal(f.count('journal_media_refs'), 0); assert.equal(f.count('journal_idempotency'), 0);
    const ticket = f.service.media.reserve(f.user.id, { purpose: 'journal_attachment', filename: 'a.png', mimeType: 'image/png', sizeBytes: 100, sha256: 'a'.repeat(64), scope: { kind: 'personal', organizationId: null } });
    assert.throws(() => f.service.create(f.user.id, f.input({ mediaIds: [ticket.id] })), apiError('MEDIA_INVALID'));
    assert.throws(() => f.service.media.complete(f.user.id, ticket.id, 1), apiError('MEDIA_INVALID'));
  });
  it('正文内部图片与附件授权保持一致', async t => {
    const f = fixture(t); const image = await f.image(); const content = `![图](/api/v1/journal-media/${image.ready.id}/content)`;
    assert.throws(() => f.service.create(f.user.id, f.input({ content })), apiError('VALIDATION_FAILED'));
    assert.equal(f.service.create(f.user.id, f.input({ content, mediaIds: [image.ready.id] })).content, content);
  });
  it('解码期间撤销 session，复核失败不写入字节', async t => {
    const f = fixture(t); const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
    const hash = createHash('sha256').update(bytes).digest('hex');
    const ticket = f.service.media.reserve(f.user.id, { purpose: 'journal_attachment', filename: 'a.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash, scope: { kind: 'personal', organizationId: null } });
    let checks = 0;
    await assert.rejects(f.service.media.put(f.user.id, ticket.id, bytes, hash, () => { if (++checks === 2) throw new Error('revoked'); }), /revoked/);
    assert.equal(checks, 2); assert.equal(f.service.media.getUpload(f.user.id, ticket.id).state, 'reserved');
  });
  it('过期孤立上传会回收；活跃日记的历史图片受保护', async t => {
    const f = fixture(t); const image = await f.image(); const orphan = await f.image();
    const entry = f.service.create(f.user.id, f.input({ mediaIds: [image.ready.id], coverMediaId: image.ready.id }));
    f.service.update(f.user.id, entry.id, { expectedVersion: 1, mediaIds: [], coverMediaId: null });
    f.clock.now += 2 * 86400000; f.service.media.purge(f.user.id);
    assert.ok(f.service.media.content(f.user.id, image.ready.id)); assert.throws(() => f.service.media.getUpload(f.user.id, orphan.ready.id), apiError('NOT_FOUND'));
  });
  it('回收站不可下载私有图片；恢复可读；30 天后内容与引用一起回收', async t => {
    const f = fixture(t); const image = await f.image(); const entry = f.service.create(f.user.id, f.input({ mediaIds: [image.ready.id] }));
    const deleted = f.service.delete(f.user.id, entry.id, 1);
    assert.throws(() => f.service.media.content(f.user.id, image.ready.id), apiError('NOT_FOUND'));
    const restored = f.service.restore(f.user.id, entry.id, deleted.version); assert.ok(f.service.media.content(f.user.id, image.ready.id));
    f.service.delete(f.user.id, entry.id, restored.version); f.clock.now += 31 * 86400000; f.service.media.purge(f.user.id);
    assert.equal(f.count('journal_entries'), 0); assert.equal(f.count('journal_versions'), 0); assert.equal(f.count('journal_uploads'), 0);
  });
  it('500 MB 配额包含预留票据，不能无限预留；另一账号有独立空间', t => {
    const f = fixture(t); const input = { purpose: 'journal_attachment' as const, filename: 'a.png', mimeType: 'image/png' as const, sizeBytes: JOURNAL_MAX_IMAGE_BYTES, sha256: 'a'.repeat(64), scope: { kind: 'personal' as const, organizationId: null } };
    for (let i = 0; i < 62; i++) f.service.media.reserve(f.user.id, input);
    assert.throws(() => f.service.media.reserve(f.user.id, input), apiError('STORAGE_QUOTA_EXCEEDED'));
    assert.equal(f.service.media.reserve(f.other.id, input).state, 'reserved');
  });
});

describe('journal HTTP（隔离内存库与自建回环端口）', () => {
  it('断开的请求仍占解码租约；第三个上传被限流，结束后释放', async t => {
    const f = fixture(t); const image = await f.image(); let started = 0; let closed = 0;
    let releaseGate = () => {}; const gate = new Promise<void>(resolve => { releaseGate = resolve; });
    // Controlled slow decoder only for lease lifetime; real PNG/WebP decoding is tested above.
    f.service.media.put = async () => { started++; await gate; return image.ready; };
    const app = express(); app.use((req, res, next) => { if (req.method === 'PUT') res.once('close', () => { closed++; }); next(); });
    app.use(createJournalRouter(f.service)); app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => { releaseGate(); server.closeAllConnections(); server.close(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (signal = AbortSignal.timeout(5000)) => fetch(base + image.ready.contentUrl, { method: 'PUT',
      headers: { Authorization: `Bearer ${f.tokens.accessToken}`, 'Content-Type': 'application/octet-stream', 'X-Content-Sha256': image.hash }, body: image.bytes, signal });
    const wait = async (condition: () => boolean) => { for (let n = 0; n < 100 && !condition(); n++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(condition()); };
    const controller = new AbortController(); const first = send(controller.signal).catch(() => null);
    const second = send(); await wait(() => started === 2);
    controller.abort(); await first; await wait(() => closed >= 1);
    assert.equal((await send()).status, 429); assert.equal(started, 2);
    releaseGate(); assert.equal((await second).status, 200);
    await wait(() => closed >= 3); assert.equal((await send()).status, 200);
  });
  it('真实路由包络、鉴权、CAS、二进制图片、限长与 JSON 错误', async t => {
    const f = fixture(t); const app = express(); app.use(express.json({ limit: '64kb' })); app.use(createJournalRouter(f.service)); app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const request = async (path: string, body?: unknown, method = body ? 'POST' : 'GET', headers: Record<string, string> = {}) => fetch(base + path, {
      method, headers: { Authorization: `Bearer ${f.tokens.accessToken}`, 'Idempotency-Key': 'journal_http_test_001', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    const unauthorized = await fetch(base + '/api/v1/journal-entries', { signal: AbortSignal.timeout(5000) }); assert.equal(unauthorized.status, 401);
    const created = await request('/api/v1/journal-entries', f.input()); assert.equal(created.status, 201);
    const payload = await created.json() as { data: { id: string }; meta: { contractVersion: number; eventCursor: string } };
    assert.equal(payload.meta.contractVersion, 1); assert.ok(payload.meta.eventCursor);
    const normalizedReplay = await request('/api/v1/journal-entries', { ...f.input(), title: ' 校园日记 ' });
    assert.equal(normalizedReplay.status, 201); assert.equal((await normalizedReplay.json() as { data: { id: string } }).data.id, payload.data.id);
    const patched = await request(`/api/v1/journal-entries/${payload.data.id}`, { expectedVersion: 1, content: 'HTTP 保存' }, 'PATCH'); assert.equal(patched.status, 200);
    const conflict = await request(`/api/v1/journal-entries/${payload.data.id}`, { expectedVersion: 1, title: '旧窗口' }, 'PATCH', { 'Idempotency-Key': 'journal_http_test_002' }); assert.equal(conflict.status, 409);
    const badQuery = await request('/api/v1/journal-entries?limit=0'); assert.equal(badQuery.status, 422);
    const badJson = await fetch(base + '/api/v1/journal-entries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{', signal: AbortSignal.timeout(5000) }); assert.equal(badJson.status, 400);
    const tooLarge = await request('/api/v1/journal-entries', { content: 'x'.repeat(70000) }); assert.equal(tooLarge.status, 413);
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toBuffer(); const hash = createHash('sha256').update(bytes).digest('hex');
    const reservation = await request('/api/v1/uploads', { purpose: 'journal_attachment', filename: 'http.png', mimeType: 'image/png', sizeBytes: bytes.length, sha256: hash, scope: { kind: 'personal', organizationId: null } }); assert.equal(reservation.status, 201);
    const ticket = (await reservation.json() as { data: { id: string; contentUrl: string } }).data;
    const put = await fetch(base + ticket.contentUrl, { method: 'PUT', headers: { Authorization: `Bearer ${f.tokens.accessToken}`, 'Content-Type': 'application/octet-stream', 'X-Content-Sha256': hash }, body: bytes, signal: AbortSignal.timeout(5000) }); assert.equal(put.status, 200);
    const uploaded = (await put.json() as { data: { version: number } }).data;
    const complete = await request(`/api/v1/uploads/${ticket.id}/complete`, { expectedVersion: uploaded.version }); assert.equal(complete.status, 200);
    const oversizedImage = await fetch(base + ticket.contentUrl, { method: 'PUT', headers: { Authorization: `Bearer ${f.tokens.accessToken}`, 'Content-Type': 'application/octet-stream', 'X-Content-Sha256': hash }, body: Buffer.alloc(JOURNAL_MAX_IMAGE_BYTES + 1), signal: AbortSignal.timeout(5000) });
    assert.equal(oversizedImage.status, 413);
    const image = await request(`/api/v1/journal-media/${ticket.id}/content`); assert.equal(image.headers.get('content-type'), 'image/webp'); assert.equal(image.headers.get('cache-control'), 'private, no-store');
    assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).format, 'webp');
    f.repository.revokeAuthSession(f.tokens.sessionId as string);
    assert.equal((await request(`/api/v1/journal-media/${ticket.id}/content`)).status, 401);
  });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { assistantFixture } from './fixtures/assistant-runtime.mjs';

// Synthetic users, in-memory business data and the existing localhost provider fixture.
// Calls below use public business/assistant methods; no real model or device is invoked.
test('Personal CRUD is immediate, reversible and isolated from organizational publication', async t => {
  const f = await assistantFixture();
  const service = f.service, actor = f.actors[0], conversation = service.createConversation(actor, {});
  const [{ CampusService }, { RobotVoiceService }] = await Promise.all([
    import('../apps/server/src/modules/campus/service.ts'),
    import('../apps/server/src/modules/devices/voice.ts'),
  ]);
  const robot = service.registry.robot, voice = new RobotVoiceService(robot, service);
  const campus = new CampusService(service, robot, voice);
  const academic = service.registry.academic, ledger = service.registry.ledger;
  await service.saveProfile(actor, 'default', {
    ...f.config, expectedVersion: f.profile.version,
    enabledModules: ['summary', 'courses', 'projects', 'tasks', 'calendar', 'journal', 'ledger', 'resources', 'focus', 'reminders', 'devices', 'organizations'],
  });
  const call = async (name, args, key = `personal-crud:${randomUUID()}`) => {
    const context = service.context(actor, conversation.id, null);
    context.executionKey = key;
    return (await service.invoke(context, name, args)).data;
  };
  const undo = receipt => service.undo(actor, receipt.id, { expectedVersion: receipt.version });
  const confirm = receipt => service.confirm(actor, receipt.id, { expectedVersion: receipt.version, contentHash: receipt.contentHash });
  const automatic = receipt => {
    assert.equal(receipt.state, 'succeeded');
    assert.equal(receipt.executionMode, 'automatic');
    assert.equal(receipt.undo.available, true);
  };
  const future = minutes => new Date(Date.now() + minutes * 60_000).toISOString();
  const entryInput = overrides => ({
    type: 'expense', amountMinor: 2500, occurredAt: f.today + 'T04:00:00.000Z',
    category: '餐饮', note: '午饭，保留备注', tags: ['日常'], ...overrides,
  });
  const budgetInput = name => ({ name, amountMinor: 100_000, startDate: f.today, endDate: f.tomorrow, rule: 'manual', note: '保留预算备注' });
  try {
    await t.test('income and expense save directly; retry, selected-field update and undo preserve real records', async () => {
      const key = 'personal-crud:ledger-expense:0001';
      const expense = await call('ledger.transactions.create', { data: entryInput() }, key);
      automatic(expense);
      assert.equal((await call('ledger.transactions.create', { data: entryInput() }, key)).id, expense.id);
      await assert.rejects(() => call('ledger.transactions.create', { data: entryInput({ amountMinor: 2800 }) }, key));
      const changed = await call('ledger.transactions.update', {
        id: expense.result.id, expectedVersion: expense.result.version,
        fields: ['amountMinor'], changes: { amountMinor: 2800, note: '不应写入这个额外字段' },
      });
      automatic(changed);
      assert.equal(changed.result.amountMinor, 2800);
      assert.equal(changed.result.note, expense.result.note);
      assert.deepEqual(changed.result.tags, expense.result.tags);
      assert.equal(changed.result.occurredAt, expense.result.occurredAt);
      assert.equal(changed.result.accountId, expense.result.accountId);
      assert.equal(undo(changed).state, 'undone');
      const restored = ledger.getEntry(actor.userId, expense.result.id);
      assert.equal(restored.amountMinor, 2500);
      assert.equal(restored.note, expense.result.note);
      const income = await call('ledger.transactions.create', { data: entryInput({ type: 'income', amountMinor: 8000, category: '工资兼职', note: '兼职收入' }) });
      automatic(income);
      assert.equal(income.result.type, 'income');
      const summary = ledger.summary(actor.userId, { startDate: f.today, endDate: f.tomorrow, type: 'all', scope: 'all', page: 1, limit: 25, search: '' });
      assert.equal(summary.incomeMinor, 8000);
      assert.equal(summary.expenseMinor, 2500);
      assert.equal(f.requests.length, 0, 'Business CRUD must not call the model fixture');
    });

    await t.test('expense deletion restores the same identity and rejects stale or foreign writes', async () => {
      const expense = await call('ledger.transactions.create', { data: entryInput({ note: '恢复原身份' }) });
      await assert.rejects(() => call('ledger.transactions.delete', { id: expense.result.id, expectedVersion: expense.result.version + 1 }));
      assert.equal(ledger.getEntry(actor.userId, expense.result.id).note, '恢复原身份');
      const deleted = await call('ledger.transactions.delete', { id: expense.result.id, expectedVersion: expense.result.version });
      automatic(deleted);
      assert.equal(deleted.receipt.status, 'deleted');
      assert.throws(() => ledger.getEntry(actor.userId, expense.result.id));
      assert.throws(() => service.undo(f.actors[1], deleted.id, { expectedVersion: deleted.version }));
      const reversed = undo(deleted);
      assert.equal(reversed.state, 'undone');
      const restored = ledger.getEntry(actor.userId, expense.result.id);
      assert.equal(restored.id, expense.result.id);
      assert.equal(restored.createdAt, expense.result.createdAt);
      assert.equal(restored.amountMinor, expense.result.amountMinor);
      assert.deepEqual(restored.tags, expense.result.tags);
      assert.ok(restored.version > deleted.result.version);
      assert.equal(undo(deleted).state, 'undone', 'Undo retries must be idempotent');
    });

    await t.test('foreign currency amount updates retain explicitly recorded rate, currency and all other fields', async () => {
      const expense = await call('ledger.transactions.create', { data: entryInput({ amountMinor: 900, currency: 'USD', exchangeRate: '7.1', note: '原币保留' }) });
      const updated = await call('ledger.transactions.update', {
        id: expense.result.id, expectedVersion: expense.result.version, fields: ['amountMinor'], changes: { amountMinor: 1000 },
      });
      automatic(updated);
      assert.equal(updated.result.currency, 'USD');
      assert.equal(updated.result.exchangeRate, '7.1');
      assert.equal(updated.result.baseAmountMinor, 7100);
      assert.equal(updated.result.note, '原币保留');
      assert.equal(undo(updated).state, 'undone');
      const current = ledger.getEntry(actor.userId, expense.result.id);
      assert.equal(current.baseAmountMinor, expense.result.baseAmountMinor);
      const deleted = await call('ledger.transactions.delete', { id: current.id, expectedVersion: current.version });
      automatic(deleted);
      assert.equal(undo(deleted).state, 'undone');
      const recovered = ledger.getEntry(actor.userId, current.id);
      assert.equal(recovered.id, current.id);
      assert.equal(recovered.currency, 'USD');
      assert.equal(recovered.exchangeRate, '7.1');
      assert.equal(recovered.baseAmountMinor, current.baseAmountMinor);
      assert.equal(recovered.amountMinor, current.amountMinor);
      assert.equal(recovered.note, '原币保留');
    });

    await t.test('budget deletion and undo restore manual relationships without losing other budgets', async () => {
      const budget = await call('ledger.budgets.create', { data: budgetInput('本次删除预算') });
      const other = await call('ledger.budgets.create', { data: budgetInput('不受影响预算') });
      const expense = await call('ledger.transactions.create', { data: entryInput({ manualBudgetIds: [budget.result.id, other.result.id] }) });
      const deleted = await call('ledger.budgets.delete', { id: budget.result.id, expectedVersion: budget.result.version });
      automatic(deleted);
      assert.ok(!ledger.budgets(actor.userId).some(row => row.id === budget.result.id));
      const detached = ledger.getEntry(actor.userId, expense.result.id);
      assert.deepEqual(detached.manualBudgetIds, [other.result.id]);
      assert.ok(detached.version > expense.result.version);
      assert.equal(undo(deleted).state, 'undone');
      const restored = ledger.budgets(actor.userId).find(row => row.id === budget.result.id);
      assert.ok(restored);
      assert.equal(restored.note, budget.result.note);
      assert.deepEqual(ledger.getEntry(actor.userId, expense.result.id).manualBudgetIds, [budget.result.id, other.result.id]);
      assert.ok(ledger.budgets(actor.userId).some(row => row.id === other.result.id));
    });

    await t.test('later edits of linked transactions reject whole budget restoration and preserve the newer edit', async () => {
      const budget = await call('ledger.budgets.create', { data: budgetInput('冲突预算') });
      const expense = await call('ledger.transactions.create', { data: entryInput({ manualBudgetIds: [budget.result.id] }) });
      const deleted = await call('ledger.budgets.delete', { id: budget.result.id, expectedVersion: budget.result.version });
      const detached = ledger.getEntry(actor.userId, expense.result.id);
      await call('ledger.transactions.update', { id: detached.id, expectedVersion: detached.version, fields: ['note'], changes: { note: '删除预算后人工编辑' } });
      assert.throws(() => undo(deleted), error => error.code === 'VERSION_CONFLICT');
      assert.ok(!ledger.budgets(actor.userId).some(row => row.id === budget.result.id), 'Failed restoration must not partly restore the budget');
      const current = ledger.getEntry(actor.userId, expense.result.id);
      assert.equal(current.note, '删除预算后人工编辑');
      assert.deepEqual(current.manualBudgetIds, []);
      assert.equal(service.draft(actor, deleted.id).state, 'succeeded');
    });

    await t.test('shop deletion is direct but occupied shops retain their history', async () => {
      const temporary = await call('ledger.shops.create', { data: { name: '撤销新店铺' } });
      automatic(temporary);
      assert.equal(undo(temporary).state, 'undone');
      assert.ok(!ledger.shops(actor.userId, f.today, f.tomorrow).some(row => row.id === temporary.result.id));
      const shop = await call('ledger.shops.create', { data: { name: '本人空店铺', description: '保留店铺说明', color: 'purple', kind: 'service' } });
      const updated = await call('ledger.shops.update', {
        id: shop.result.id, expectedVersion: shop.result.version, fields: ['name'], changes: { name: '本人新店铺名', description: '额外字段不应提交' },
      });
      automatic(updated);
      assert.equal(updated.result.description, '保留店铺说明');
      assert.equal(updated.result.color, 'purple');
      assert.equal(updated.result.kind, 'service');
      assert.equal(undo(updated).state, 'undone');
      const beforeDeletion = ledger.shops(actor.userId, f.today, f.tomorrow).find(row => row.id === shop.result.id);
      assert.equal(beforeDeletion.name, '本人空店铺');
      const deleted = await call('ledger.shops.delete', { id: beforeDeletion.id, expectedVersion: beforeDeletion.version });
      automatic(deleted);
      assert.equal(undo(deleted).state, 'undone');
      const restored = ledger.shops(actor.userId, f.today, f.tomorrow).find(row => row.id === shop.result.id);
      await call('ledger.transactions.create', { data: entryInput({ shopId: restored.id, category: '其他经营支出' }) });
      await assert.rejects(() => call('ledger.shops.delete', { id: restored.id, expectedVersion: restored.version }));
      assert.ok(ledger.shops(actor.userId, f.today, f.tomorrow).some(row => row.id === restored.id));
    });

    await t.test('task deletion cancels linked future reminders and its undo restores both', async () => {
      const task = await call('tasks.create', { data: { title: '带提醒的个人待办', dueAt: future(180) } });
      const reminder = await call('reminders.create', { data: { title: '关联未来提醒', taskId: task.result.id, triggerAt: future(90) } });
      const deleted = await call('tasks.delete', { id: task.result.id, expectedVersion: task.result.version });
      automatic(deleted);
      assert.throws(() => academic.get('task', task.result.id, actor.userId));
      assert.equal(campus.reminder(actor.userId, reminder.result.id).state, 'cancelled');
      assert.equal(undo(deleted).state, 'undone');
      assert.equal(academic.get('task', task.result.id, actor.userId).id, task.result.id);
      assert.equal(academic.get('task', task.result.id, actor.userId).dueAt, task.result.dueAt);
      assert.equal(campus.reminder(actor.userId, reminder.result.id).state, 'active');
      assert.equal(campus.reminder(actor.userId, reminder.result.id).triggerAt, reminder.result.triggerAt);
    });

    await t.test('personal project and journal deletions directly save and restore their identities', async () => {
      const project = await call('projects.create', { data: { name: '本人无依赖项目', description: '恢复说明' } });
      const removedProject = await call('projects.delete', { id: project.result.id, expectedVersion: project.result.version });
      automatic(removedProject);
      assert.throws(() => academic.get('project', project.result.id, actor.userId));
      assert.equal(undo(removedProject).state, 'undone');
      assert.equal(academic.get('project', project.result.id, actor.userId).description, '恢复说明');
      const journal = await call('journal.create', { data: { title: '可恢复私有日记', content: '当天真实记录', format: 'markdown', journalDate: f.today } });
      const removedJournal = await call('journal.delete', { id: journal.result.id, expectedVersion: journal.result.version });
      automatic(removedJournal);
      assert.ok(service.registry.journal.get(actor.userId, journal.result.id).deletedAt);
      assert.equal(undo(removedJournal).state, 'undone');
      const restored = service.registry.journal.get(actor.userId, journal.result.id);
      assert.equal(restored.id, journal.result.id);
      assert.equal(restored.content, journal.result.content);
      assert.equal(restored.deletedAt, null);
      const protectedProject = await call('projects.create', { data: { name: '有下属任务的项目' } });
      await call('tasks.create', { data: { title: '保留项目依赖', projectId: protectedProject.result.id } });
      await assert.rejects(() => call('projects.delete', { id: protectedProject.result.id, expectedVersion: protectedProject.result.version }));
      assert.equal(academic.get('project', protectedProject.result.id, actor.userId).name, '有下属任务的项目');
    });

    await t.test('personal default parameters cannot bypass a shared parent project confirmation', async () => {
      const organization = service.registry.organizations.createOrganization(actor.userId, { name: '共享父对象测试组织' });
      const project = academic.create('project', actor.userId, { name: '组织共享项目', scope: { kind: 'organization', organizationId: organization.id } });
      const title = '父项目共享，默认个人参数不能直接保存';
      const proposed = await call('tasks.create', { data: { title, projectId: project.id } });
      assert.equal(proposed.state, 'pending');
      assert.ok(!academic.list('task', actor.userId, {}).some(row => row.title === title));
      const saved = await confirm(proposed);
      assert.equal(saved.state, 'succeeded');
      assert.equal(saved.executionMode, 'confirmed');
      assert.equal(academic.get('task', saved.result.id, actor.userId).projectId, project.id);
    });

    await t.test('organization creation and owner activity creation/publication change nothing before confirmation', async () => {
      const organizations = service.registry.organizations;
      const proposedOrganization = await call('organizations.create_draft', { data: { name: '负责人待确认组织' } });
      assert.equal(proposedOrganization.state, 'pending');
      assert.ok(!organizations.organizations(actor.userId).some(row => row.name === '负责人待确认组织'));
      const createdOrganization = await confirm(proposedOrganization), organizationId = createdOrganization.result.id;
      assert.equal(createdOrganization.executionMode, 'confirmed');
      const time = { startsAt: f.tomorrow + 'T10:00:00.000Z', endsAt: f.tomorrow + 'T11:00:00.000Z', timezone: 'Asia/Shanghai' };
      const proposedPublished = await call('activities.create_draft', { organizationId, data: { title: '迎新活动直接发布请求', time, status: 'published' } });
      assert.equal(proposedPublished.state, 'pending');
      assert.equal(organizations.activities(organizationId, actor.userId).length, 0);
      const published = await confirm(proposedPublished);
      assert.equal(published.result.status, 'published');
      const proposedDraft = await call('activities.create_draft', { organizationId, data: { title: '仅组织活动草稿也需确认', time, status: 'draft' } });
      assert.equal(proposedDraft.state, 'pending');
      assert.equal(organizations.activities(organizationId, actor.userId).length, 1, 'Organization draft creation is still a domain write');
      const draft = await confirm(proposedDraft);
      const publication = await call('activities.update_draft', {
        organizationId, id: draft.result.id, expectedVersion: draft.result.version, fields: ['status'], changes: { status: 'published' },
      });
      assert.equal(publication.state, 'pending');
      assert.equal(organizations.activity(organizationId, draft.result.id, actor.userId).status, 'draft');
      assert.equal((await confirm(publication)).result.status, 'published');
    });
  } finally {
    await campus.shutdown();
    await voice.shutdown();
    await f.close();
  }
});

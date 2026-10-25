import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantFixture, waitForTurn } from './fixtures/assistant-runtime.mjs';

test('Self-service record management and conversation trash preserve business records', async t => {
  const f = await assistantFixture();
  const { service } = f, actor = f.actors[0], other = f.actors[1];
  const [{ AssistantService }, { CampusService }, { RobotVoiceService }] = await Promise.all([
    import('../apps/server/src/modules/assistant/service.ts'),
    import('../apps/server/src/modules/campus/service.ts'),
    import('../apps/server/src/modules/devices/voice.ts'),
  ]);
  const academic = service.registry.academic, ledger = service.registry.ledger;
  const campus = new CampusService(service, service.registry.robot, new RobotVoiceService(service.registry.robot, service));
  await service.saveProfile(actor, 'default', {
    ...f.config, expectedVersion: f.profile.version,
    enabledModules: ['summary', 'tasks', 'projects', 'calendar', 'ledger', 'journal', 'reminders', 'organizations'],
  });
  const conversation = service.createConversation(actor, { title: '个人记录操作测试' });
  const call = async (name, arguments_, conversationId = conversation.id) => {
    const context = service.context(actor, conversationId, null);
    context.executionKey = `record-management:${crypto.randomUUID()}`;
    return (await service.invoke(context, name, arguments_)).data;
  };
  const key = () => `record-management:${crypto.randomUUID()}`;
  const entryData = (note = '测试餐饮支出') => ({
    type: 'expense', amountMinor: 2350, currency: 'CNY',
    occurredAt: new Date().toISOString(), category: '餐饮', note,
  });
  const hasRecord = (kind, id) => service.personalRecords(actor, { kind, limit: 50 }).items.some(row => row.id === id);
  const hasConversation = (id, view = 'active') => service.conversations(actor, view).items.some(row => row.id === id);
  let reloaded;
  try {
    await t.test('record lists contain owned tasks and bookkeeping with true versions but no foreign rows', async () => {
      const task = academic.create('task', actor.userId, { title: '本人可自助管理的任务' });
      const entry = ledger.createEntry(actor.userId, entryData());
      const foreignTask = academic.create('task', other.userId, { title: '其他账号任务不可见' });
      const foreignEntry = ledger.createEntry(other.userId, entryData('其他账号账目不可见'));
      const tasks = service.personalRecords(actor, { kind: 'task', limit: 50 });
      const transactions = service.personalRecords(actor, { kind: 'transaction', limit: 50 });
      assert.equal(tasks.items.find(row => row.id === task.id).version, task.version);
      assert.equal(transactions.items.find(row => row.id === entry.id).version, entry.version);
      assert.ok(transactions.items.find(row => row.id === entry.id).summary.includes('23.50 CNY'));
      assert.ok(!tasks.items.some(row => row.id === foreignTask.id));
      assert.ok(!transactions.items.some(row => row.id === foreignEntry.id));
      await assert.rejects(() => service.deletePersonalRecord(actor, 'task', foreignTask.id, { expectedVersion: foreignTask.version }, key()));
      await assert.rejects(() => service.deletePersonalRecord(actor, 'transaction', foreignEntry.id, { expectedVersion: foreignEntry.version }, key()));
      assert.equal(academic.get('task', foreignTask.id, other.userId).version, foreignTask.version);
      assert.equal(ledger.getEntry(other.userId, foreignEntry.id).version, foreignEntry.version);
    });

    await t.test('personal-scope tasks in a shared parent project are excluded and cannot be deleted here', async () => {
      const contact = academic.create('contact', actor.userId, { identifier: f.users[1].student_no });
      academic.acceptContact(contact.id, other.userId, contact.version, true);
      const project = academic.create('project', actor.userId, { name: '共享项目不在个人删除入口', memberIds: [other.userId] });
      const task = academic.create('task', actor.userId, { title: '共享父项目下本人负责的任务', projectId: project.id });
      assert.equal(task.scope.kind, 'personal');
      assert.equal(task.assigneeId, actor.userId);
      assert.equal(hasRecord('project', project.id), false);
      assert.equal(hasRecord('task', task.id), false);
      await assert.rejects(() => service.deletePersonalRecord(actor, 'task', task.id, { expectedVersion: task.version }, key()), error => error.code === 'FORBIDDEN');
      assert.equal(academic.get('task', task.id, actor.userId).version, task.version);
      assert.ok(!service.personalRecordExecutions(actor).items.some(row => row.result?.id === task.id));
    });

    await t.test('deletion retries return one receipt and undo restores the same task ID', async () => {
      const task = academic.create('task', actor.userId, { title: '幂等删除后恢复任务' });
      const requestKey = key();
      const deleted = await service.deletePersonalRecord(actor, 'task', task.id, { expectedVersion: task.version }, requestKey);
      assert.equal(deleted.state, 'succeeded');
      assert.equal(deleted.receipt.status, 'deleted');
      assert.equal(deleted.undo.available, true);
      assert.throws(() => academic.get('task', task.id, actor.userId));
      const retried = await service.deletePersonalRecord(actor, 'task', task.id, { expectedVersion: task.version }, requestKey);
      assert.equal(retried.id, deleted.id);
      assert.equal(service.personalRecordExecutions(actor).items.filter(row => row.id === deleted.id).length, 1);
      const restored = service.undoPersonalRecord(actor, deleted.id, { expectedVersion: deleted.version });
      assert.equal(restored.state, 'undone');
      const live = academic.get('task', task.id, actor.userId);
      assert.equal(live.id, task.id);
      assert.equal(live.title, task.title);
      assert.ok(live.version > task.version);
      assert.equal(service.undoPersonalRecord(actor, deleted.id, { expectedVersion: deleted.version }).id, deleted.id);
      assert.ok(!service.personalRecordExecutions(actor).items.some(row => row.id === deleted.id));
      await assert.rejects(() => service.deletePersonalRecord(actor, 'task', task.id, { expectedVersion: task.version }, key()));
    });

    await t.test('a fresh service can read a persistent bookkeeping undo receipt and restore the same entry', async () => {
      const entry = ledger.createEntry(actor.userId, entryData('重新打开后仍可回退的账目'));
      const deleted = await service.deletePersonalRecord(actor, 'transaction', entry.id, { expectedVersion: entry.version }, key());
      assert.throws(() => ledger.getEntry(actor.userId, entry.id));
      reloaded = new AssistantService(f.database, { startSchedulers: false });
      const receipt = reloaded.personalRecordExecutions(actor).items.find(row => row.id === deleted.id);
      assert.ok(receipt);
      assert.equal(receipt.undo.available, true);
      assert.equal(receipt.result.id, entry.id);
      assert.throws(() => reloaded.undoPersonalRecord(other, receipt.id, { expectedVersion: receipt.version }));
      assert.equal(reloaded.undoPersonalRecord(actor, receipt.id, { expectedVersion: receipt.version }).state, 'undone');
      const restored = ledger.getEntry(actor.userId, entry.id);
      assert.equal(restored.id, entry.id);
      assert.equal(restored.amountMinor, entry.amountMinor);
      assert.equal(restored.note, entry.note);
      assert.ok(restored.version > entry.version);
      assert.ok(!reloaded.personalRecordExecutions(actor).items.some(row => row.id === deleted.id));
    });

    await t.test('calendar self-service cancels a personal event and can restore it', async () => {
      const calendar = service.registry.calendar;
      const saved = await call('calendar.create', { data: {
        title: '记录管理日程取消测试', timing: { kind: 'timed', time: {
          startsAt: f.tomorrow + 'T10:00:00.000Z', endsAt: f.tomorrow + 'T11:00:00.000Z', timezone: 'Asia/Shanghai',
        } },
      } });
      assert.equal(hasRecord('calendar', saved.result.id), true);
      const deleted = await service.deletePersonalRecord(actor, 'calendar', saved.result.id, { expectedVersion: saved.result.version }, key());
      assert.equal(deleted.state, 'succeeded');
      assert.equal(calendar.get(saved.result.id, actor.userId).status, 'cancelled');
      assert.equal(hasRecord('calendar', saved.result.id), false);
      assert.equal(service.undoPersonalRecord(actor, deleted.id, { expectedVersion: deleted.version }).state, 'undone');
      assert.equal(calendar.get(saved.result.id, actor.userId).status, 'active');
      assert.equal(hasRecord('calendar', saved.result.id), true);
    });

    await t.test('trashing and restoring a conversation do not change its saved task, ledger entry or reminder', async () => {
      const chat = service.createConversation(actor, { title: '聊天整理不动业务数据' });
      const task = await call('tasks.create', { data: { title: '移入聊天回收站后仍保留的任务' } }, chat.id);
      const entry = await call('ledger.transactions.create', { data: entryData('聊天回收站不删除账目') }, chat.id);
      const reminder = await call('reminders.create', { data: {
        title: '聊天回收站不取消提醒', taskId: task.result.id,
        triggerAt: new Date(Date.now() + 3600000).toISOString(),
      } }, chat.id);
      const before = {
        task: academic.get('task', task.result.id, actor.userId),
        entry: ledger.getEntry(actor.userId, entry.result.id),
        reminder: campus.reminder(actor.userId, reminder.result.id),
      };
      const deleted = service.trashConversation(actor, chat.id, { expectedVersion: chat.version });
      assert.ok(deleted.deletedAt);
      assert.equal(hasConversation(chat.id), false);
      assert.equal(hasConversation(chat.id, 'trash'), true);
      assert.deepEqual(academic.get('task', task.result.id, actor.userId), before.task);
      assert.deepEqual(ledger.getEntry(actor.userId, entry.result.id), before.entry);
      assert.deepEqual(campus.reminder(actor.userId, reminder.result.id), before.reminder);
      const restored = service.trashConversation(actor, chat.id, { expectedVersion: deleted.version }, true);
      assert.equal(restored.deletedAt, null);
      assert.equal(hasConversation(chat.id), true);
      assert.equal(hasConversation(chat.id, 'trash'), false);
      assert.deepEqual(campus.reminder(actor.userId, reminder.result.id), before.reminder);
      assert.ok(service.detail(actor, chat.id).drafts.every(row => row.state === 'succeeded'));
    });

    await t.test('foreign and stale requests cannot trash, restore or rename another version', async () => {
      const chat = service.createConversation(actor, { title: '检查所有权与版本' });
      assert.throws(() => service.trashConversation(other, chat.id, { expectedVersion: chat.version }));
      assert.throws(() => service.updateConversation(other, chat.id, { expectedVersion: chat.version, title: '不可越权修改' }));
      const renamed = service.updateConversation(actor, chat.id, { expectedVersion: chat.version, title: '新名称' });
      assert.throws(() => service.trashConversation(actor, chat.id, { expectedVersion: chat.version }), error => error.code === 'VERSION_CONFLICT');
      assert.equal(service.conversation(actor, chat.id).title, '新名称');
      const deleted = service.trashConversation(actor, chat.id, { expectedVersion: renamed.version });
      assert.throws(() => service.trashConversation(other, chat.id, { expectedVersion: deleted.version }, true));
      assert.throws(() => service.trashConversation(actor, chat.id, { expectedVersion: renamed.version }, true), error => error.code === 'VERSION_CONFLICT');
      assert.ok(service.conversation(actor, chat.id).deletedAt);
      service.trashConversation(actor, chat.id, { expectedVersion: deleted.version }, true);
    });

    await t.test('unconfirmed drafts are rejected on trash and never execute when the chat is restored', async () => {
      const chat = service.createConversation(actor, { title: '未确认草稿回收站' });
      const draft = await call('tasks.create_draft', { data: { title: '恢复聊天不能自动执行的草稿' } }, chat.id);
      assert.equal(draft.state, 'pending');
      const deleted = service.trashConversation(actor, chat.id, { expectedVersion: chat.version });
      assert.equal(service.draft(actor, draft.id).state, 'rejected');
      service.trashConversation(actor, chat.id, { expectedVersion: deleted.version }, true);
      assert.equal(service.draft(actor, draft.id).state, 'rejected');
      await assert.rejects(() => service.confirm(actor, draft.id, { expectedVersion: draft.version, contentHash: draft.contentHash }));
      assert.ok(!academic.list('task', actor.userId, {}).some(row => row.title === '恢复聊天不能自动执行的草稿'));
    });

    await t.test('queued generation and an active listening guard block trash and archive', async () => {
      const generating = service.createConversation(actor, { title: '正在生成不可整理' });
      const turn = service.submit(actor, generating.id, { text: '读取明天课程', profileId: 'default', routingMode: 'auto' }, key());
      const latest = service.conversation(actor, generating.id);
      assert.throws(() => service.trashConversation(actor, latest.id, { expectedVersion: latest.version }), error => error.code === 'VERSION_CONFLICT');
      assert.throws(() => service.updateConversation(actor, latest.id, { expectedVersion: latest.version, archived: true }), error => error.code === 'VERSION_CONFLICT');
      service.cancel(actor, turn.id);
      await waitForTurn(service, actor, turn.id);
      const listening = service.createConversation(actor, { title: '正在监听不可整理' });
      service.setConversationGuard(id => id === listening.id);
      assert.throws(() => service.trashConversation(actor, listening.id, { expectedVersion: listening.version }), error => error.code === 'VERSION_CONFLICT');
      assert.throws(() => service.updateConversation(actor, listening.id, { expectedVersion: listening.version, archived: true }), error => error.code === 'VERSION_CONFLICT');
      service.setConversationGuard(() => false);
      assert.equal(service.updateConversation(actor, listening.id, { expectedVersion: listening.version, archived: true }).archived, true);
    });

    await t.test('internal record-management conversations are hidden from chat lists and cannot be trashed', async () => {
      const rows = f.database.getDb().prepare("SELECT dto FROM assistant_conversations WHERE owner_id=? AND json_extract(dto,'$.source')='record_management'").all(actor.userId);
      assert.equal(rows.length, 1);
      const hidden = JSON.parse(rows[0].dto);
      for (const view of ['active', 'archived', 'trash']) assert.equal(hasConversation(hidden.id, view), false);
      assert.throws(() => service.trashConversation(actor, hidden.id, { expectedVersion: hidden.version }), error => error.code === 'FORBIDDEN');
    });
  } finally {
    if (reloaded) await reloaded.shutdown();
    await f.close();
  }
});

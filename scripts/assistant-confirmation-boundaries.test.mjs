import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantFixture } from './fixtures/assistant-runtime.mjs';

test('Assistant confirmation follows actual ownership and shared effects', async t => {
  const f = await assistantFixture();
  const { service } = f, actor = f.actors[0], other = f.actors[1];
  const academic = service.registry.academic, organizations = service.registry.organizations;
  await service.saveProfile(actor, 'default', {
    ...f.config, expectedVersion: f.profile.version,
    enabledModules: ['summary', 'courses', 'projects', 'tasks', 'calendar', 'organizations'],
  });
  const conversation = service.createConversation(actor, {});
  const call = async (name, arguments_) => {
    const context = service.context(actor, conversation.id, null);
    context.executionKey = `confirmation-boundary:${crypto.randomUUID()}`;
    return (await service.invoke(context, name, arguments_)).data;
  };
  const confirm = draft => service.confirm(actor, draft.id, {
    expectedVersion: draft.version, contentHash: draft.contentHash,
  });
  const undo = receipt => service.undo(actor, receipt.id, { expectedVersion: receipt.version });
  const organization = label => academic.create('organization', actor.userId, { name: label });
  const time = () => ({
    startsAt: new Date(Date.now() + 3600000).toISOString(),
    endsAt: new Date(Date.now() + 7200000).toISOString(), timezone: 'Asia/Shanghai',
  });
  const pending = draft => {
    assert.equal(draft.state, 'pending');
    assert.notEqual(draft.executionMode, 'automatic');
    assert.equal(draft.result, null);
  };
  try {
    const contact = academic.create('contact', actor.userId, { identifier: f.users[1].student_no });
    academic.acceptContact(contact.id, other.userId, contact.version, true);

    await t.test('organization-to-personal migration requires confirmation of the original shared scope', async () => {
      const org = organization('范围迁移边界');
      const project = academic.create('project', actor.userId, {
        name: '负责人组织项目', scope: { kind: 'organization', organizationId: org.id },
      });
      const draft = await call('projects.update', {
        id: project.id, expectedVersion: project.version, fields: ['scope'],
        changes: { scope: { kind: 'personal', organizationId: null } },
      });
      pending(draft);
      assert.equal(academic.get('project', project.id, actor.userId).scope.kind, 'organization');
      const saved = await confirm(draft);
      assert.equal(saved.state, 'succeeded');
      assert.equal(saved.executionMode, 'confirmed');
      assert.equal(academic.get('project', project.id, actor.userId).scope.kind, 'personal');
    });

    await t.test('later sharing of a parent project prevents automatic undo of unchanged child versions', async () => {
      const project = await call('projects.create', { data: { name: '后来共享的项目' } });
      const created = await call('tasks.create', { data: { title: '保留新增任务', projectId: project.result.id } });
      const editable = await call('tasks.create', { data: { title: '原任务标题', projectId: project.result.id } });
      const updated = await call('tasks.update', {
        id: editable.result.id, expectedVersion: editable.result.version,
        fields: ['title'], changes: { title: '保留修改后的标题' },
      });
      const runnable = await call('tasks.create', { data: { title: '保留运行状态', projectId: project.result.id } });
      const started = await call('tasks.start', { id: runnable.result.id, expectedVersion: runnable.result.version });
      academic.update('project', project.result.id, actor.userId, {
        expectedVersion: project.result.version, memberIds: [actor.userId, other.userId],
      });
      for (const receipt of [created, updated, started]) {
        assert.equal(academic.get('task', receipt.result.id, actor.userId).version, receipt.result.version);
        assert.throws(() => undo(receipt), 'Undo must recheck the parent sharing boundary');
        assert.equal(service.draft(actor, receipt.id).state, 'succeeded');
      }
      assert.equal(academic.get('task', created.result.id, actor.userId).title, '保留新增任务');
      assert.equal(academic.get('task', updated.result.id, actor.userId).title, '保留修改后的标题');
      assert.equal(academic.get('task', started.result.id, actor.userId).status, 'in_progress');
    });

    await t.test('task creation inherits an organization project even when input scope defaults to personal', async () => {
      const org = organization('任务继承边界');
      const project = academic.create('project', actor.userId, {
        name: '组织筹备项目', scope: { kind: 'organization', organizationId: org.id },
      });
      const draft = await call('tasks.create', { data: { title: '必须确认的筹备任务', projectId: project.id } });
      pending(draft);
      assert.equal(academic.list('task', actor.userId, { projectId: project.id }).length, 0);
      const saved = await confirm(draft);
      assert.equal(saved.state, 'succeeded');
      assert.equal(saved.result.scope.kind, 'organization');
    });

    await t.test('owner activity creation is pending for both draft and published business statuses', async () => {
      const org = organization('活动创建边界');
      for (const status of ['draft', 'published']) {
        const title = `负责人${status}活动`, before = organizations.activities(org.id, actor.userId).length;
        const draft = await call('activities.create_draft', {
          organizationId: org.id, data: { title, status, time: time() },
        });
        pending(draft);
        assert.equal(organizations.activities(org.id, actor.userId).length, before);
        const saved = await confirm(draft);
        assert.equal(saved.state, 'succeeded');
        assert.equal(saved.executionMode, 'confirmed');
        assert.equal(organizations.activity(org.id, saved.result.id, actor.userId).status, status);
        assert.equal(organizations.activities(org.id, actor.userId).length, before + 1);
      }
    });

    await t.test('publishing an existing activity does not change its business status until confirmed', async () => {
      const org = organization('活动发布边界');
      const activity = organizations.createActivity(org.id, actor.userId, { title: '已有组织草稿活动', time: time() });
      const draft = await call('activities.update_draft', {
        organizationId: org.id, id: activity.id, expectedVersion: activity.version,
        fields: ['status'], changes: { status: 'published' },
      });
      pending(draft);
      assert.equal(organizations.activity(org.id, activity.id, actor.userId).status, 'draft');
      assert.equal(organizations.activity(org.id, activity.id, actor.userId).version, activity.version);
      assert.equal((await confirm(draft)).state, 'succeeded');
      assert.equal(organizations.activity(org.id, activity.id, actor.userId).status, 'published');
    });

    await t.test('announcement creation remains pending because saving publishes it to the organization', async () => {
      const org = organization('公告发布边界');
      const draft = await call('announcements.create_draft', {
        organizationId: org.id, data: { title: '负责人公告', body: '组织成员将看到的正式内容' },
      });
      pending(draft);
      assert.equal(organizations.announcements(org.id, actor.userId).length, 0);
      const saved = await confirm(draft);
      assert.equal(saved.state, 'succeeded');
      assert.ok(organizations.announcement(org.id, saved.result.id, actor.userId).publishedAt);
    });

    await t.test('manager permissions are checked again when a pending activity is confirmed', async () => {
      const org = organization('确认前权限撤回');
      const draft = await call('activities.create_draft', {
        organizationId: org.id, data: { title: '权限撤回后不能创建', status: 'published', time: time() },
      });
      pending(draft);
      const invitation = academic.create('invitation', actor.userId, {
        targetUserId: other.userId, role: 'manager',
      }, org.id);
      const membership = academic.acceptInvitation(invitation.id, other.userId, invitation.version);
      organizations.transfer(org.id, actor.userId, { expectedVersion: org.version, newOwnerMembershipId: membership.id });
      const formerOwner = academic.member(actor.userId, org.id);
      organizations.updateMember(org.id, formerOwner.id, other.userId, { expectedVersion: formerOwner.version, role: 'member' });
      assert.equal(academic.member(actor.userId, org.id).role, 'member');
      const refused = await confirm(draft);
      assert.equal(refused.state, 'failed');
      assert.equal(organizations.activities(org.id, other.userId).length, 0);
      assert.equal(organizations.activities(org.id, actor.userId).length, 0);
    });

    await t.test('an action alias that falls back to pending can be revised without automatic commit', async () => {
      const org = organization('可修订共享草稿');
      const draft = await call('projects.create', {
        data: { name: '初版组织项目', scope: { kind: 'organization', organizationId: org.id } },
      });
      pending(draft);
      assert.equal(service.registry.get(draft.toolName).mode, 'action');
      const revision = await call('actions.revise_draft', {
        draftId: draft.id, expectedVersion: draft.version,
        argumentsJson: JSON.stringify({ data: { name: '修改后的组织项目', scope: { kind: 'organization', organizationId: org.id } } }),
      });
      pending(revision);
      assert.equal(revision.id, draft.id);
      assert.equal(revision.version, draft.version + 1);
      assert.equal(revision.proposed.name, '修改后的组织项目');
      assert.notEqual(revision.contentHash, draft.contentHash);
      assert.ok(!academic.list('project', actor.userId, {}).some(row => row.name === '修改后的组织项目'));
      await assert.rejects(() => confirm(draft), 'Old content hashes and versions cannot confirm a revision');
      const saved = await confirm(revision);
      assert.equal(saved.state, 'succeeded');
      assert.equal(saved.executionMode, 'confirmed');
      assert.equal(academic.get('project', saved.result.id, actor.userId).name, '修改后的组织项目');
    });

    await t.test('discoverable shared drafts create a linked organization project and task only after group confirmation', async () => {
      const org = organization('组织项目与任务整组确认');
      const scope = { kind: 'organization', organizationId: org.id };
      const catalog = service.tools(actor);
      for (const name of ['projects.shared_create_draft', 'tasks.shared_create_draft']) {
        assert.ok(catalog.some(tool => tool.name === name && tool.mode === 'draft' && tool.available));
      }
      const projectDraft = await call('projects.shared_create_draft', {
        data: { name: '整组组织筹备项目', scope },
      });
      pending(projectDraft);
      const taskDraft = await call('tasks.shared_create_draft', {
        data: { title: '整组组织筹备任务', scope, projectId: projectDraft.id },
        references: [{ draftId: projectDraft.id, parameter: 'data.projectId' }],
      });
      pending(taskDraft);
      assert.deepEqual(taskDraft.dependencies, [projectDraft.id]);
      assert.equal(academic.list('project', actor.userId, {}).filter(row => row.name === '整组组织筹备项目').length, 0);
      assert.equal(academic.list('task', actor.userId, {}).filter(row => row.title === '整组组织筹备任务').length, 0);
      const batch = await call('actions.batch_draft', { draftIds: [projectDraft.id, taskDraft.id] });
      pending(batch);
      assert.equal(academic.list('project', actor.userId, {}).filter(row => row.name === '整组组织筹备项目').length, 0);
      assert.equal(academic.list('task', actor.userId, {}).filter(row => row.title === '整组组织筹备任务').length, 0);
      const saved = await confirm(batch);
      assert.equal(saved.state, 'succeeded');
      const projectReceipt = service.draft(actor, projectDraft.id), taskReceipt = service.draft(actor, taskDraft.id);
      assert.equal(projectReceipt.state, 'succeeded');
      assert.equal(taskReceipt.state, 'succeeded');
      assert.equal(projectReceipt.executionMode, 'confirmed');
      assert.equal(taskReceipt.executionMode, 'confirmed');
      const project = academic.get('project', projectReceipt.result.id, actor.userId);
      const task = academic.get('task', taskReceipt.result.id, actor.userId);
      assert.notEqual(project.id, projectDraft.id);
      assert.equal(task.projectId, project.id);
      assert.equal(project.scope.organizationId, org.id);
      assert.equal(task.scope.organizationId, org.id);
      assert.equal(academic.list('project', actor.userId, {}).filter(row => row.name === project.name).length, 1);
      assert.equal(academic.list('task', actor.userId, { projectId: project.id }).length, 1);
    });
  } finally {
    await f.close();
  }
});

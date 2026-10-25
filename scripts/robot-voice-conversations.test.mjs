import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { assistantFixture } from './fixtures/assistant-runtime.mjs';

function recordingWav() {
  const bytes = Buffer.alloc(44 + 16_000);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16_000, 24); bytes.writeUInt32LE(32_000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

// Exercise production start/status/utterance/interrupt/stop and AssistantService.
// Only the hardware bridge, ASR/readiness and localhost model responses are synthetic.
// Text-only voice replies deliberately exclude hardware playback/TTS acceptance.
test('One listening session lazily persists one conversation with multiple voice turns', async t => {
  const f = await assistantFixture();
  const { RobotVoiceService } = await import('../apps/server/src/modules/devices/voice.ts');
  const service = f.service, account = f.actors[0], robot = service.registry.robot;
  const voice = new RobotVoiceService(robot, service);
  const actor = robot.session(account.userId, account.sessionId), clientId = randomUUID();
  const deviceSessionId = 'fixture_voice_device', epoch = 'fixture_voice_epoch', worker = 'fixture_voice_worker';
  const ready = { ready: true, message: 'Synthetic local fixture readiness' };
  const controls = [];
  let bridge = {
    sessionId: null, generation: 0, reportedGeneration: 0, workerGeneration: worker, connectionEpoch: epoch,
    phase: 'off', microphoneOpen: false, resourceState: 'idle', wakeSequence: 0, error: null,
    stateFresh: true, readiness: ready, duplexReadiness: { ready: false, message: 'Half duplex fixture' },
  };
  const snapshot = {
    deviceSessionId, stale: false, robot: { connectionEpoch: epoch, state: 'connected', stale: false },
    runtime: { state: 'ready', stale: false }, application: { state: 'ready', stale: false, workerGeneration: worker },
    grant: { grantId: 'fixture_voice_grant', grantRevision: 1, scopes: ['robot.microphone', 'robot.presentation', 'robot.audio'] },
    capabilities: ['microphone.record', 'presentation.set', 'audio.play'].map(name => ({ name, state: 'verified' })),
  };
  robot.status = async () => structuredClone(snapshot);
  robot.authorize = async (_actor, requestedDevice) => {
    assert.equal(requestedDevice, deviceSessionId);
    return structuredClone(snapshot);
  };
  robot.client.request = async (path, payload) => {
    if (path === '/internal/voice/status') return structuredClone(bridge);
    assert.equal(path, '/internal/voice/control', 'No unexpected hardware operation is permitted');
    controls.push(structuredClone(payload));
    bridge = {
      ...bridge, sessionId: payload.sessionId, generation: payload.generation, reportedGeneration: payload.generation,
      workerGeneration: payload.workerGeneration, connectionEpoch: payload.connectionEpoch,
      phase: payload.enabled ? 'armed' : 'off', microphoneOpen: payload.enabled,
      resourceState: payload.enabled ? 'owned' : 'idle', stateFresh: true,
    };
    return { accepted: true };
  };
  voice.speech.readiness = async () => ({ asr: ready, tts: ready });
  let recognized = '', asrStarted = null;
  voice.speech.transcribe = async (_actor, _version, _bytes, signal, guard) => {
    await guard();
    if (recognized instanceof Error) throw recognized;
    if (recognized === 'blocked-fixture-asr') {
      asrStarted?.();
      await new Promise((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return recognized;
  };
  voice.speech.synthesize = async () => { throw new Error('Text-only fixture must not synthesize audio'); };
  await service.saveProfile(account, 'default', { ...f.config, expectedVersion: f.profile.version, streaming: false });
  voice.save(actor, { expectedVersion: 0, wakeWord: '小光小光', profileId: 'default', spokenReply: false, waitingSpeech: false });
  f.setResponder((_req, res, body) => {
    const user = body.messages.filter(message => message.role === 'user').at(-1);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: `隔离回答：${user.content}` } }],
    }));
    return true;
  });
  const audio = recordingWav(), count = () => service.conversations(account).items.length;
  const settle = async () => {
    let timeout;
    try {
      await Promise.race([
        Promise.allSettled([...voice.processingTasks]),
        new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Synthetic voice round timed out')), 8000); }),
      ]);
    } finally { clearTimeout(timeout); }
  };
  const speak = async (session, utteranceId, text) => {
    recognized = text;
    const accepted = await voice.utterance(session.id, utteranceId, session.generation, audio, 1);
    assert.equal(accepted.accepted, true);
    await settle();
  };
  const control = session => ({ sessionId: session.id, clientId });
  let session;
  try {
    await t.test('real start reserves an identity but opening and closing an empty listener creates no history', async () => {
      const empty = await voice.start(actor, { deviceSessionId, clientId, consent: true });
      assert.equal(count(), 0);
      assert.throws(() => service.conversation(account, empty.conversationId));
      await voice.stop(actor, control(empty));
      assert.equal((await voice.status(actor)).session.cleanupConfirmed, true);
      assert.equal(count(), 0);
      session = await voice.start(actor, { deviceSessionId, clientId, consent: true });
      assert.notEqual(session.id, empty.id);
      assert.notEqual(session.conversationId, empty.conversationId);
      assert.equal(count(), 0);
    });

    await t.test('empty, punctuation, wake-only text and failed ASR never create a conversation', async () => {
      for (const [utteranceId, text] of [['empty', ''], ['punctuation', '，。！？'], ['wake_word', '小光小光']]) {
        await speak(session, utteranceId, text);
        assert.equal(count(), 0);
        assert.equal(session.turnId, null);
      }
      await speak(session, 'asr_failure', new Error('Synthetic ASR failure, no recognized text'));
      assert.equal(count(), 0);
      assert.throws(() => service.conversation(account, session.conversationId));
      assert.equal(f.requests.length, 0, 'Empty or failed ASR must not invoke the Agent');
    });

    await t.test('first valid utterance persists voice provenance; the next utterance shares the same conversation', async () => {
      await speak(session, 'first_real', '今天先整理实验资料');
      assert.equal(session.error, null);
      assert.equal(count(), 1);
      const conversationId = session.conversationId, first = service.detail(account, conversationId);
      assert.equal(first.conversation.source, 'robot_voice');
      assert.equal(first.conversation.voiceSessionId, session.id);
      assert.equal(first.messages.filter(message => message.role === 'user').length, 1);
      assert.equal(first.messages.filter(message => message.role === 'assistant').length, 1);
      await speak(session, 'second_real', '然后再检查刚才的实验资料');
      const detail = service.detail(account, conversationId);
      assert.equal(session.conversationId, conversationId);
      assert.equal(count(), 1);
      assert.deepEqual(detail.messages.filter(message => message.role === 'user').map(message => message.text), ['今天先整理实验资料', '然后再检查刚才的实验资料']);
      assert.equal(detail.messages.filter(message => message.role === 'assistant').length, 2);
      assert.equal(detail.turns.length, 2);
      assert.ok(detail.turns.every(turn => turn.conversationId === conversationId && turn.interactionMode === 'robot_voice'));
      const duplicate = await voice.utterance(session.id, 'second_real', session.generation, audio, 1);
      assert.equal(duplicate.duplicate, true);
      assert.equal(service.detail(account, conversationId).messages.length, 4);
      assert.throws(() => service.updateConversation(account, conversationId, { expectedVersion: detail.conversation.version, archived: true }), error => error.code === 'VERSION_CONFLICT');
    });

    await t.test('interrupting pending ASR fences the old generation and retains the existing conversation', async () => {
      const conversationId = session.conversationId, oldGeneration = session.generation;
      recognized = 'blocked-fixture-asr';
      const entered = new Promise(resolve => { asrStarted = resolve; });
      await voice.utterance(session.id, 'interrupted_input', oldGeneration, audio, 1);
      await entered;
      await voice.interrupt(actor, control(session));
      await settle();
      assert.equal(session.conversationId, conversationId);
      assert.ok(session.generation > oldGeneration);
      assert.equal(service.detail(account, conversationId).messages.length, 4);
      await assert.rejects(() => voice.utterance(session.id, 'stale_input', oldGeneration, audio, 1));
      await speak(session, 'after_interrupt', '打断之后继续这个话题');
      assert.equal(count(), 1);
      assert.equal(service.detail(account, conversationId).messages.filter(message => message.role === 'user').length, 3);
    });

    await t.test('confirmed stop permits archiving; a new listener creates a separate conversation only when spoken to', async () => {
      const previousSession = session.id, previousId = session.conversationId;
      await voice.stop(actor, control(session));
      const stopped = (await voice.status(actor)).session;
      assert.equal(stopped.phase, 'off');
      assert.equal(stopped.cleanupConfirmed, true);
      const previous = service.conversation(account, previousId);
      service.updateConversation(account, previousId, { expectedVersion: previous.version, archived: true });
      assert.equal(service.conversations(account, 'archived').items.length, 1);
      assert.equal(count(), 0);
      session = await voice.start(actor, { deviceSessionId, clientId, consent: true });
      assert.notEqual(session.id, previousSession);
      assert.notEqual(session.conversationId, previousId);
      assert.equal(count(), 0);
      await speak(session, 'new_listener_first', '开启下一段语音对话');
      assert.equal(count(), 1);
      assert.equal(service.detail(account, session.conversationId).conversation.voiceSessionId, session.id);
      assert.equal(service.detail(account, session.conversationId).messages.length, 2);
      assert.equal(service.detail(account, previousId).messages.length, 6);
      assert.ok(controls.some(command => !command.enabled));
    });
  } finally {
    try { await voice.shutdown(); }
    finally { await f.close(); }
  }
});

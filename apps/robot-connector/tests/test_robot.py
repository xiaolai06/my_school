"""Offline/loopback tests: no real Runtime, watcherobot import or user DB."""
from __future__ import annotations

import asyncio
import hashlib
import socket
import sys
import tempfile
import time
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace

import httpx
import uvicorn
from fastapi.testclient import TestClient

from orulink_connector.adapters import (
    ActionFailed,
    SDKAdapter,
    SimulatedAdapter,
    playback_pcm,
    wav_bytes,
)
from orulink_connector.blocking import call_blocking
from orulink_connector.business import BusinessDenied, SessionRegistry
from orulink_connector.config import Settings
from orulink_connector.fixtures import FixtureBackend
from orulink_connector.main import Bridge, create_app
from orulink_connector.protocol import (
    API,
    ROOT,
    TOOLS,
    check,
    dto,
    frame,
    future,
    loads,
    resolve,
    utc,
)
from orulink_connector.runtime_adapter import RuntimeAdapter, RuntimeConflict
from orulink_connector.storage import Store, validate_media
from orulink_connector.worker import Worker

TOKEN = 'test_connector_' + 'a' * 40
INGRESS = 'test_ingress_' + 'b' * 40
AUTH = {'Authorization': 'Bearer ' + TOKEN}


def session(epoch='ce_test', device='ds_test', sid='bs_test'):
    return {'id': sid, 'version': 1, 'createdAt': utc(), 'updatedAt': utc(), 'deviceSessionId': device, 'grantId': 'grant_test', 'grantRevision': 1, 'connectionEpoch': epoch, 'scopes': sorted({v['scope'] for v in TOOLS.values()}), 'expiresAt': future(600), 'state': 'active'}


def command(kind='behavior.play', payload=None):
    return {'commandId': 'cmd_test', 'deviceSessionId': 'ds_test', 'workerGeneration': 'wg_test', 'connectionEpoch': 'ce_test', 'grantId': 'grant_test', 'grantRevision': 1,
            'authority': {'kind': 'interactive', 'id': 'auth_test', 'version': 1, 'expiresAt': future(60)}, 'expiresAt': future(30), 'type': kind,
            'payload': {'preset': 'happy', 'repeat': 1} if payload is None else payload}


class ProtocolTests(unittest.TestCase):
    def test_all_117_golden_fixtures(self):
        cases = loads((ROOT / 'contracts/examples/cases.json').read_text(encoding='utf-8'))['cases']
        self.assertEqual(len(cases), 117)
        for case in cases:
            with self.subTest(case=case['id']):
                schema, source = resolve(case['schemaRef'], API)
                if case['expectedValid']:
                    check(schema, case['value'], source)
                else:
                    with self.assertRaises((ValueError, TypeError, KeyError)):
                        check(schema, case['value'], source)

    def test_boolean_cannot_impersonate_version_repeat(self):
        value = command()
        value['payload']['repeat'] = True
        with self.assertRaises(ValueError):
            dto('CommandDispatch', value)
        with self.assertRaises(ValueError):
            dto('PrivateCommand', {'contractVersion': True, 'command': command()})

    def test_duplicate_json_and_nonfinite_rejected(self):
        for text in ['{"a":1,"a":2}', '{"x":NaN}', '{"x":Infinity}', '{"x":1e999}']:
            with self.subTest(text=text), self.assertRaises(ValueError):
                loads(text)

    def test_scope_conditional_and_date(self):
        for scope in [{'kind': 'personal', 'organizationId': 'org_other'}, {'kind': 'organization', 'organizationId': None}]:
            with self.assertRaises(ValueError):
                dto('Scope', scope)
        with self.assertRaises(ValueError):
            dto('DateOnly', '2026-02-31')

    def test_unknown_assertion_fails_closed(self):
        with self.assertRaises(ValueError):
            check({'type': 'object', 'patternProperties': {}}, {})

    def test_direction_and_zero_roller_rejected(self):
        source = FixtureBackend().examples['worker-command-submit']
        with self.assertRaises(ValueError):
            frame(source, 'worker')
        check({'type': 'integer', 'not': {'const': 0}}, 1)
        with self.assertRaises(ValueError):
            check({'type': 'integer', 'not': {'const': 0}}, 0)

    def test_no_real_sdk_import(self):
        self.assertNotIn('watcherobot', sys.modules)


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store(self.root)

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_dedup_and_changed_parameters(self):
        c = command()
        self.assertTrue(self.store.claim(c))
        self.assertFalse(self.store.claim(c))
        c['expiresAt'] = future(300)
        with self.assertRaises(ValueError):
            self.store.claim(c)

    def test_started_survives_restart_unknown(self):
        self.store.claim(command())
        self.store.state('cmd_test', 'running')
        self.store.close()
        self.store = Store(self.root)
        row = self.store.command('cmd_test')
        if row is None:
            self.fail('Recovered command missing')
        self.assertEqual(row['state'], 'unknown')
        self.assertFalse(self.store.claim(command_for_existing(self.store)))

    def test_terminal_never_regresses_and_versions(self):
        self.store.claim(command())
        self.store.state('cmd_test', 'running')
        row = self.store.command('cmd_test')
        if row is None:
            self.fail('Command missing')
        self.assertEqual(row['version'], 2)
        self.store.state('cmd_test', 'succeeded')
        with self.assertRaises(ValueError):
            self.store.state('cmd_test', 'running')

    def test_spool_identity_and_ack(self):
        a = {'messageId': 'msg_test', 'kind': 'command.result'}
        self.store.spool(a)
        self.store.spool(a)
        self.assertEqual(len(self.store.pending()), 1)
        with self.assertRaises(ValueError):
            self.store.spool({**a, 'kind': 'input.event'})
        self.store.ack(['msg_test'])
        self.assertEqual(self.store.pending(), [])

    def test_artifact_private_paths_hash_and_expiry(self):
        media = self.store.artifact('cmd_test', wav_bytes(b'\0\0' * 16000, 16000), 'audio/wav')
        meta, content = self.store.content(media['artifactId'])
        self.assertEqual(meta['sha256'], hashlib.sha256(content).hexdigest())
        for aid in ['../../secret', 'C:/file', '..', 'missing']:
            with self.subTest(aid=aid), self.assertRaises((ValueError, OSError)):
                self.store.content(aid)
        (self.store.files / media['artifactId']).write_bytes(b'corrupt')
        with self.assertRaises(ValueError):
            self.store.content(media['artifactId'])

    def test_media_formats_and_full_pcm(self):
        validate_media(wav_bytes(b'\0\0' * 16000, 16000), 'audio/wav')
        pcm = b'\0\0' * 24000
        self.assertEqual(playback_pcm(wav_bytes(pcm, 24000)), pcm)
        for value in [wav_bytes(pcm, 16000), b'not wav']:
            with self.assertRaises((ActionFailed, ValueError, wave.Error, EOFError)):
                playback_pcm(value)

    def test_operation_no_pair_code_saved(self):
        self.store.save_operation({'id': 'op_test', 'state': 'accepted'}, {'requestId': 'sdk_request'})
        row = self.store.operation('op_test')
        if row is None:
            self.fail('Operation missing')
        self.assertEqual(row[1], {'requestId': 'sdk_request'})


def command_for_existing(store):
    row = store.command('cmd_test')
    if row is None:
        raise ValueError('Test command missing')
    return row['dispatch']


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.registry = SessionRegistry()
        self.status = {'stale': False, 'deviceSessionId': 'ds_test', 'robot': {'connectionEpoch': 'ce_test'}}

    def test_install_scope_and_revoke(self):
        value = session()
        self.assertTrue(self.registry.install(value, self.status))
        self.assertFalse(self.registry.install(value, self.status))
        self.assertEqual(self.registry.require(value['id'], 'tasks.list', self.status)['id'], value['id'])
        self.registry.revoke(value['id'], 1)
        with self.assertRaises(BusinessDenied):
            self.registry.require(value['id'], 'tasks.list', self.status)

    def test_scope_epoch_and_takeover_denied(self):
        value = session()
        value['scopes'] = ['tasks.read']
        self.registry.install(value, self.status)
        with self.assertRaises(BusinessDenied):
            self.registry.require(value['id'], 'ledger.create_draft', self.status)
        with self.assertRaises(BusinessDenied):
            self.registry.require(value['id'], 'tasks.list', {**self.status, 'stale': True})
        with self.assertRaises(BusinessDenied):
            self.registry.install(session(sid='bs_another'), self.status)

    def test_expiry_and_silent_renewal_denied(self):
        value = session()
        value['expiresAt'] = future(2000)
        with self.assertRaises(BusinessDenied):
            self.registry.install(value, self.status)
        value = session()
        self.registry.install(value, self.status)
        self.registry.revoke(value['id'], 1)
        value['version'] = 3
        with self.assertRaises(BusinessDenied):
            self.registry.install(value, self.status)


class FakeJob:
    def __init__(self):
        self.id = 17
        self.state = 'completed'

    def wait(self, timeout):
        return self

    def cancel(self):
        self.state = 'cancelled'


class FakeMic:
    def __init__(self):
        self.closed = False
        self.dropped_frames = 0
        self.decode_failures = 0
        self.format = SimpleNamespace(sample_rate_hz=16000, channels=1, sample_width_bytes=2, encoding='pcm_s16le')

    def read(self, timeout):
        return SimpleNamespace(data=b'\0\0' * 320)

    def close(self):
        self.closed = True


class FakeRobot:
    def __init__(self):
        self.calls = []
        self.capabilities = ['behavior', 'camera', 'microphone.stream', 'audio.stream', 'expression.runtime.v3']
        self.mic = FakeMic()
        self.behavior = SimpleNamespace(play=lambda name, repeat: self.job(name, repeat))
        self.audio = SimpleNamespace(play_pcm=lambda data, **fmt: self.play(data, fmt))
        self.microphone = SimpleNamespace(open_pcm=lambda: self.mic)
        self.inputs = SimpleNamespace(wait=self.no_input, dropped_events=0)
        self.expression_runtime = SimpleNamespace(start=lambda preset: self.calls.append(('preset', preset)), stop=lambda: self.calls.append(('idle',)))

    def refresh_device_info(self, timeout):
        self.calls.append(('refresh', timeout))

    def supports(self, name):
        return name in self.capabilities

    def job(self, name, repeat):
        self.calls.append(('behavior', name, repeat))
        return FakeJob()

    def play(self, data, fmt):
        self.calls.append(('pcm', data, fmt))
        return FakeJob()

    def no_input(self, timeout):
        raise TimeoutError('No fake event')


class SDKAdapterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name))
        self.robot = FakeRobot()
        self.adapter = SDKAdapter(self.robot)

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_happy_wait_evidence(self):
        evidence, artifact = self.adapter.execute(command(), self.store, self.store)
        self.assertEqual(evidence, {'sdkJobId': 17, 'sdkState': 'completed'})
        self.assertIsNone(artifact)
        self.assertIn(('behavior', 'happy', 1), self.robot.calls)

    def test_pcm_record_session_closes_and_correct_wav(self):
        _, artifact = self.adapter.execute(command('microphone.record', {'durationSeconds': 1}), self.store, self.store)
        self.assertTrue(self.robot.mic.closed)
        meta, data = self.store.content(artifact['artifactId'])
        validate_media(data, 'audio/wav')
        self.assertEqual(meta['sizeBytes'], 32044)

    def test_bad_recording_quality_rejected(self):
        self.robot.mic.decode_failures = 1
        with self.assertRaises(ActionFailed):
            self.adapter.execute(command('microphone.record', {'durationSeconds': 1}), self.store, self.store)
        self.assertTrue(self.robot.mic.closed)

    def test_playback_exact_24k_pcm(self):
        pcm = b'\1\0' * 24000
        asset = self.store.artifact('cmd_test', wav_bytes(pcm, 24000), 'audio/wav', playback=True)
        self.adapter.execute(command('audio.play', {'assetId': asset['artifactId']}), self.store, self.store)
        self.assertEqual(self.robot.calls[-1], ('pcm', pcm, {'sample_rate_hz': 24000, 'channels': 1, 'sample_width_bytes': 2}))

    def test_presentation_installed_three_presets_only(self):
        for preset in ['focusing', 'listening', 'thinking', 'speaking', 'completed', 'error', 'idle']:
            self.adapter.execute(command('presentation.set', {'preset': preset, 'contextId': 'focus_test', 'contextVersion': 1}), self.store, self.store)
        self.assertTrue(all(c[1] in {'standby', 'thinking', 'speaking'} for c in self.robot.calls if c[0] == 'preset'))


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        settings = Settings(token=TOKEN, backend_token=INGRESS, root=Path(self.tmp.name), mode='simulated')
        self.fixture = FixtureBackend()
        self.app = create_app(settings, backend_client=self.fixture.client(), background=False, bootstrap=False)
        self.client = TestClient(self.app, raise_server_exceptions=False)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.tmp.cleanup()

    def test_auth_health_status_and_source(self):
        response = self.client.get('/health')
        dto('ConnectorHealth', response.json()['data'])
        self.assertFalse(response.json()['data']['hardwareReady'])
        self.assertEqual(self.client.get('/internal/status').status_code, 401)
        value = self.client.get('/internal/status', headers=AUTH).json()
        dto('PhysicalStatus', value['data'])
        self.assertEqual(value['data']['mode'], 'simulated')
        self.assertTrue(value['data']['stale'])

    def test_errors_have_meta_not_detail(self):
        for path in ['/internal/commands/missing', '/internal/operations/missing']:
            r = self.client.get(path, headers=AUTH)
            self.assertEqual(r.status_code, 404)
            dto('Failure', r.json())
            self.assertNotIn('detail', r.json())

    def test_invalid_and_stale_commands_do_not_execute(self):
        r = self.client.post('/internal/commands', headers=AUTH, json={'contractVersion': True, 'command': command()})
        self.assertEqual(r.status_code, 422)
        r = self.client.post('/internal/commands', headers=AUTH, json={'contractVersion': 1, 'command': command()})
        self.assertEqual(r.status_code, 409)
        self.assertIsNone(self.app.state.bridge.store.command('cmd_test'))

    def test_playback_hash_format_and_private_dto(self):
        data = wav_bytes(b'\0\0' * 24000, 24000)
        headers = {**AUTH, 'Content-Type': 'audio/wav', 'X-Content-Sha256': hashlib.sha256(data).hexdigest()}
        r = self.client.post('/internal/playback-assets', headers=headers, content=data)
        self.assertEqual(r.status_code, 200)
        dto('PlaybackAsset', r.json()['data'])
        wrong = self.client.post('/internal/playback-assets', headers={**headers, 'X-Content-Sha256': 'a' * 64}, content=data)
        self.assertEqual(wrong.status_code, 422)

    def test_simulation_never_calls_real_pair_or_app(self):
        for path, data in [('/internal/pairings', {'contractVersion': 1, 'operationId': 'op_test', 'pairingCode': '123456', 'expiresAt': future(60)}), ('/internal/application/start', {'contractVersion': 1, 'operationId': 'op_test'})]:
            self.assertEqual(self.client.post(path, headers=AUTH, json=data).status_code, 409)


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def test_identity_epoch_and_passive_control(self):
        raw = {'runtime': {'sdk_version': '0.1.10', 'instance_group': 'default', 'management_protocol': 1, 'application_protocol': 1, 'instance_id': 'instance_test', 'started_at': 'now', 'launch_id': 'launch_test'}, 'application': {'current_app': 'local.orulink.campus.worker', 'state': 'running'}}
        device = {'device': {'state': 'connected', 'online': True, 'request_id': 'request_test'}}
        seen = []
        def handle(request):
            seen.append((request.method, request.url.path))
            return httpx.Response(200, json=raw if request.url.path == '/daemon/status' else device)
        r = RuntimeAdapter(Settings(), httpx.AsyncClient(transport=httpx.MockTransport(handle)))
        try:
            first = await r.observe()
            self.assertEqual(first['robot']['state'], 'connected')
            self.assertEqual((await r.observe())['robot']['connectionEpoch'], first['robot']['connectionEpoch'])
            device['device']['request_id'] = 'different'
            self.assertNotEqual((await r.observe())['robot']['connectionEpoch'], first['robot']['connectionEpoch'])
            with self.assertRaises(RuntimeConflict):
                await r.control('/daemon/devices/pair', {'pairing_code': '123456', 'target_mode': 'python_sdk'})
            self.assertTrue(all(m == 'GET' for m, _ in seen))
        finally:
            await r.close()

    async def test_fixture_cannot_authorize_real_hardware(self):
        fixture = FixtureBackend()
        c = command()
        fixture.register(c)
        with tempfile.TemporaryDirectory() as tmp:
            bridge = Bridge(Settings(token=TOKEN, backend_token=INGRESS, root=Path(tmp)), backend_client=fixture.client())
            try:
                with self.assertRaises(ValueError):
                    await bridge.backend('/internal/v1/robot/commands/cmd_test/authorize-execution', {'commandId': 'cmd_test', 'workerGeneration': 'wg_test', 'connectionEpoch': 'ce_test'}, 'Permit')
            finally:
                await bridge.close()

    async def test_sdk_thread_timeout_is_bounded_not_cancellation(self):
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            await call_blocking(time.sleep, 0.1, timeout=0.01)
        self.assertLess(time.monotonic() - started, 0.08)
        await asyncio.sleep(0.12)  # bounded fake thread, never hardware.


class LoopbackTests(unittest.IsolatedAsyncioTestCase):
    async def test_managed_protocol_and_all_fourteen_tools(self):
        await asyncio.wait_for(self.scenario(), 22)

    async def scenario(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = FixtureBackend()
            listener = socket.socket()
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
            settings = Settings(port=port, token=TOKEN, backend_token=INGRESS, root=Path(tmp), mode='simulated')
            app = create_app(settings, backend_client=fixture.client(), bootstrap=False)
            server = uvicorn.Server(uvicorn.Config(app, log_level='error', ws_max_size=65536))
            serving = asyncio.create_task(server.serve(sockets=[listener]))
            worker_task: asyncio.Task | None = None
            try:
                for _ in range(100):
                    if server.started:
                        break
                    if serving.done():
                        serving.result()
                    await asyncio.sleep(0.02)
                self.assertTrue(server.started)
                bridge = app.state.bridge
                boot = {'url': f'ws://127.0.0.1:{port}/internal/worker', 'token': bridge.worker_token, 'appId': settings.app_id, 'expiresAt': future(600), 'dataRoot': str(settings.root), 'mode': 'simulated'}
                worker = Worker(boot, SimulatedAdapter())
                worker_task = asyncio.create_task(worker.run())
                async with httpx.AsyncClient(base_url=f'http://127.0.0.1:{port}', headers=AUTH, timeout=3) as http:
                    value = {}
                    for _ in range(100):
                        value = (await http.get('/internal/status')).json()['data']
                        if not value['stale']:
                            break
                        if worker_task.done():
                            worker_task.result()
                        await asyncio.sleep(0.02)
                    self.assertFalse(value['stale'])
                    delegation = session(value['robot']['connectionEpoch'], value['deviceSessionId'])
                    self.assertEqual((await http.post('/internal/business-sessions', json={'contractVersion': 1, 'session': delegation})).status_code, 200)
                    for tool in TOOLS:
                        with self.subTest(tool=tool):
                            result = await worker.business.request(delegation['id'], tool, fixture.arguments(tool))
                            check(TOOLS[tool]['result'], result)
                    for index, (kind, data) in enumerate([('behavior.play', {'preset': 'happy', 'repeat': 1}), ('camera.capture', {}), ('microphone.record', {'durationSeconds': 1}), ('presentation.set', {'preset': 'focusing', 'contextId': 'focus_test', 'contextVersion': 1})]):
                        c = command(kind, data)
                        c.update(commandId=f'cmd_loop_{index}', deviceSessionId=value['deviceSessionId'], connectionEpoch=value['robot']['connectionEpoch'], workerGeneration=value['application']['workerGeneration'])
                        fixture.register(c)
                        post = await http.post('/internal/commands', json={'contractVersion': 1, 'command': c})
                        self.assertEqual(post.status_code, 202, post.text)
                        row = {}
                        for _ in range(100):
                            row = (await http.get('/internal/commands/' + c['commandId'])).json()['data']
                            dto('ConnectorCommandStatus', row)
                            if row['result']:
                                break
                            await asyncio.sleep(0.02)
                        self.assertEqual(row['state'], 'succeeded', row)
                        self.assertEqual((await http.post('/internal/commands', json={'contractVersion': 1, 'command': c})).json()['data']['state'], 'duplicate')
                        if row['result']['artifact']:
                            aid = row['result']['artifact']['artifactId']
                            content = await http.get('/internal/artifacts/' + aid + '/content')
                            self.assertEqual(content.status_code, 200)
                            self.assertEqual(hashlib.sha256(content.content).hexdigest(), row['result']['artifact']['sha256'])
                    revoke = await http.request('DELETE', '/internal/business-sessions/' + delegation['id'], json={'expectedVersion': 1})
                    self.assertEqual(revoke.status_code, 200)
                    await asyncio.sleep(0.02)
                    with self.assertRaises(BusinessDenied):
                        await worker.features.tasks(delegation['id'])
                    self.assertEqual(fixture.task['status'], 'open')  # no drafts auto-confirmed.
                    self.assertEqual(fixture.reminder['state'], 'delivered')  # ack is not task completion.
                    self.assertNotIn('watcherobot', sys.modules)
            finally:
                if worker_task:
                    worker_task.cancel()
                    await asyncio.gather(worker_task, return_exceptions=True)
                server.should_exit = True
                await asyncio.wait_for(serving, 4)
                listener.close()

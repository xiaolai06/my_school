"""Additional cancellation/pairing/normalization tests; all external I/O is fake."""
from __future__ import annotations

import asyncio
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from orulink_connector.adapters import SimulatedAdapter, wav_bytes, ActionFailed, FaceTrackingStartRejected, VisionConfigurationError
from orulink_connector.config import Settings
from orulink_connector.main import create_app
from orulink_connector.media import normalize_playback_wav
from orulink_connector.protocol import future, utc
from orulink_connector.worker import Worker

TOKEN = 'test_connector_' + 'a' * 40
INGRESS = 'test_ingress_' + 'b' * 40
AUTH = {'Authorization': 'Bearer ' + TOKEN}


class FakeDaemon:
    def __init__(self):
        self.runtime_identity = ('fixture_instance', 'fixture_started', 'fixture_launch')
        self.application = {'current_app': 'local.orulink.campus.worker', 'state': 'not_running'}
        self.device = {'state': 'idle', 'online': False, 'request_id': None}
        self.calls = []

    async def observe(self):
        connected = self.device['state'] == 'connected'
        return {'runtime': {'state': 'ready', 'sdkVersion': '0.1.10', 'buildId': 'FAKE', 'launchId': 'fixture_launch', 'observedAt': utc(), 'stale': False},
                'robot': {'state': 'connected' if connected else 'idle', 'connectionEpoch': 'ce_fake' if connected else None, 'observedAt': utc(), 'stale': False},
                'deviceSessionId': 'ds_fake' if connected else None, 'lastError': None}

    async def control(self, path, value):
        self.calls.append(path)
        if path == '/daemon/devices/pair':
            self.device = {'state': 'discovering', 'online': False, 'request_id': 'fixture_pair_request'}
        elif path == '/daemon/devices/pair/cancel':
            self.device['state'] = 'cancelled'
        return {'device': dict(self.device)}

    async def close(self):
        return None


class PairingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.settings = Settings(token=TOKEN, backend_token=INGRESS, root=Path(self.tmp.name))
        self.runtime = FakeDaemon()
        self.app = create_app(self.settings, runtime=self.runtime, background=False, bootstrap=False)
        self.client = TestClient(self.app)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.tmp.cleanup()

    def pair(self):
        value = {'contractVersion': 1, 'operationId': 'op_pair', 'pairingCode': '123456', 'expiresAt': future(60)}
        return self.client.post('/internal/pairings', headers=AUTH, json=value)

    def test_pair_correlates_request_not_any_connected_slot(self):
        self.assertEqual(self.pair().status_code, 202)
        self.runtime.device.update(state='connected', online=True, request_id='another_request')
        self.assertEqual(self.client.get('/internal/operations/op_pair', headers=AUTH).json()['data']['state'], 'accepted')
        self.runtime.device['request_id'] = 'fixture_pair_request'
        self.assertEqual(self.client.get('/internal/operations/op_pair', headers=AUTH).json()['data']['state'], 'succeeded')
        self.assertEqual(self.pair().status_code, 202)
        self.assertEqual(self.runtime.calls.count('/daemon/devices/pair'), 1)

    def test_code_never_in_operation_journal(self):
        self.pair()
        record = self.app.state.bridge.store.operation('op_pair')
        self.assertNotIn('123456', str(record))
        self.assertNotIn('pairingCode', str(record))

    def test_pair_cancel_race_cannot_cancel_new_connected_slot(self):
        self.pair()
        self.runtime.device.update(state='connected', online=True)
        response = self.client.post('/internal/operations/op_pair/cancel', headers=AUTH, json={'expectedVersion': 1})
        self.assertEqual(response.status_code, 409)
        self.assertNotIn('/daemon/devices/pair/cancel', self.runtime.calls)

    def test_restart_does_not_replay_pair(self):
        self.pair()
        self.client.__exit__(None, None, None)
        self.app = create_app(self.settings, runtime=self.runtime, background=False, bootstrap=False)
        self.client = TestClient(self.app)
        self.client.__enter__()
        self.assertEqual(self.client.get('/internal/operations/op_pair', headers=AUTH).json()['data']['state'], 'unknown')
        self.assertEqual(self.runtime.calls.count('/daemon/devices/pair'), 1)

    def test_cancel_current_pair_is_correlated_and_typed(self):
        self.pair()
        response = self.client.post('/internal/operations/op_pair/cancel', headers=AUTH, json={'expectedVersion': 1})
        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json()['data']['state'], 'cancelled')


class MediaTests(unittest.TestCase):
    def test_resampling_changes_sample_count_not_just_header(self):
        import io
        import wave
        source = wav_bytes(b'\0\0' * 16000, 16000)
        result = normalize_playback_wav(source)
        with wave.open(io.BytesIO(result), 'rb') as wav:
            self.assertEqual(wav.getframerate(), 24000)
            self.assertEqual(wav.getnframes(), 24000)
            self.assertEqual(len(wav.readframes(24000)), 48000)
        same = wav_bytes(b'\0\0' * 24000, 24000)
        self.assertEqual(normalize_playback_wav(same), same)

    def test_invalid_source_never_relabelled(self):
        for content in [b'not audio', wav_bytes(b'\0\0' * 100, 8000)]:
            with self.assertRaises(ValueError):
                normalize_playback_wav(content)


class CountingAdapter(SimulatedAdapter):
    def __init__(self):
        self.executions = 0

    def execute(self, command, store, asset_store):
        self.executions += 1
        return {'sdkJobId': None, 'sdkState': 'simulated'}, None


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def run_command(self, allowed, pre_cancel=False, failure=None, expected_error=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'connection-context.json').write_text('{"connectionEpoch":"ce_test","observationFresh":true,"observedAt":"' + utc() + '"}', encoding='utf-8')
            boot = {'dataRoot': tmp, 'mode': 'simulated', 'url':'ws://127.0.0.1:8769/internal/worker', 'token':TOKEN}
            adapter = CountingAdapter()
            if failure is not None:
                def fail_execution(*args):
                    adapter.executions += 1
                    raise failure
                adapter.execute = fail_execution
            worker = Worker(boot, adapter)
            worker.epoch = 'ce_test'
            c = {'commandId': 'cmd_test', 'deviceSessionId': 'ds_test', 'workerGeneration': worker.generation, 'connectionEpoch': 'ce_test', 'grantId': 'grant_test', 'grantRevision': 1,
                 'authority': {'kind': 'interactive', 'id': 'auth_test', 'version': 1, 'expiresAt': future(60)}, 'expiresAt': future(30), 'type': 'behavior.play', 'payload': {'preset': 'happy', 'repeat': 1}}
            emitted = []
            async def send(kind, data, epoch=None):
                emitted.append(kind)
                if kind == 'command.authorize':
                    worker.permits[c['commandId']].set_result({'commandId': c['commandId'], 'allowed': allowed, 'connectionEpoch': 'ce_test', 'grantRevision': 1, 'expiresAt': future(5), 'error': None})
            worker.send = send
            worker.store.claim(c)
            if pre_cancel:
                worker.cancelled.add(c['commandId'])
            worker.queue.put_nowait(c)
            execution = asyncio.create_task(worker.execute())
            try:
                await asyncio.wait_for(worker.queue.join(), 2)
                row = worker.store.command(c['commandId'])
                if row is None:
                    self.fail('Worker journal missing')
                if expected_error is not None:
                    self.assertEqual(row['result']['error']['code'], expected_error)
                return row['state'], adapter.executions, emitted
            finally:
                worker.stopping = True
                execution.cancel()
                await asyncio.gather(execution, return_exceptions=True)
                await worker.voice.close()
                worker.store.close()
                worker.assets.close()

    async def test_revoked_permit_never_starts_sdk(self):
        state, count, events = await self.run_command(False)
        self.assertEqual((state, count), ('failed', 0))
        self.assertNotIn('command.started', events)

    async def test_queued_cancel_never_starts_sdk(self):
        state, count, events = await self.run_command(True, pre_cancel=True)
        self.assertEqual((state, count), ('cancelled', 0))
        self.assertNotIn('command.authorize', events)

    async def test_started_barrier_precedes_sdk(self):
        state, count, events = await self.run_command(True)
        self.assertEqual((state, count), ('succeeded', 1))
        self.assertLess(events.index('command.started'), events.index('command.result'))

    async def test_tracking_failure_code_survives_worker_receipt(self):
        for failure, code in [(FaceTrackingStartRejected('fixture device refusal'), 'FACE_TRACKING_START_REJECTED'),
                              (VisionConfigurationError('fixture wrong vision model'), 'VISION_CONFIGURATION_ERROR'),
                              (ActionFailed('fixture unsupported'), 'CAPABILITY_UNSUPPORTED')]:
            with self.subTest(code=code):
                state, count, events = await self.run_command(True, failure=failure, expected_error=code)
                self.assertEqual((state, count), ('failed', 1))
                self.assertIn('command.result', events)

    async def test_denied_authority_mid_run_requests_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'connection-context.json').write_text('{"connectionEpoch":"ce_test","observationFresh":true,"observedAt":"' + utc() + '"}', encoding='utf-8')
            worker = Worker({'dataRoot': tmp,'mode':'simulated','url':'ws://127.0.0.1:8769/internal/worker','token':TOKEN}, CountingAdapter())
            worker.epoch = 'ce_test'
            worker.active = 'cmd_test'
            c = {'commandId': 'cmd_test', 'connectionEpoch': 'ce_test', 'grantRevision': 1, 'authority': {'expiresAt': future(30)}}
            stopped = []
            async def permit(command):
                return {'commandId': command['commandId'], 'allowed': False}
            async def cancel(command_id, epoch):
                stopped.append((command_id, epoch))
            worker.get_permit = permit
            worker.cancel = cancel
            try:
                await asyncio.wait_for(worker.watch_authority(c), 3)
                self.assertEqual(stopped, [('cmd_test', 'ce_test')])
            finally:
                await worker.voice.close()
                worker.store.close()
                worker.assets.close()

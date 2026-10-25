"""Offline security/durability checks; no real daemon or ApplicationContext."""
import secrets
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from orulink_connector.config import Settings, loopback_url
from orulink_connector.main import create_app
from orulink_connector.protocol import dto, frame, loads, utc
from orulink_connector.storage import Store
from orulink_connector.worker import SimulatedAdapter, sdk_baseline


class OfflineRuntime:
    application = {}

    async def observe(self):
        return {'runtime': {'state': 'unavailable', 'sdkVersion': None, 'buildId': None, 'launchId': None, 'observedAt': None, 'stale': True},
                'robot': {'state': 'unknown', 'connectionEpoch': None, 'observedAt': None, 'stale': True}, 'deviceSessionId': None, 'lastError': None}

    async def close(self):
        return None


class ProtocolAndPersistence(unittest.TestCase):
    def test_duplicate_json_and_nonfinite_numbers_rejected(self):
        for value in ['{"x":1,"x":2}', '{"x":NaN}', '{"x":Infinity}']:
            with self.assertRaises(ValueError):
                loads(value)

    def test_boolean_cannot_impersonate_integer_version(self):
        with self.assertRaises(ValueError):
            dto('Version', True)

    def test_worker_cannot_send_connector_command(self):
        event = {'contractVersion': 1, 'messageId': 'msg_test', 'sequence': 1, 'workerGeneration': 'wg_test', 'connectionEpoch': 'ce_test', 'sentAt': utc(), 'kind': 'command.cancel', 'data': {'commandId': 'cmd_test'}}
        frame(event, 'connector')
        with self.assertRaises(ValueError):
            frame(event, 'worker')

    def test_unknown_extra_frame_field_rejected(self):
        event = {'contractVersion': 1, 'messageId': 'msg_test', 'sequence': 1, 'workerGeneration': 'wg_test', 'connectionEpoch': 'ce_test', 'sentAt': utc(), 'kind': 'command.cancel', 'data': {'commandId': 'cmd_test'}, 'userId': 'spoofed'}
        with self.assertRaises(ValueError):
            frame(event)

    def test_sdk_fingerprint_is_read_only(self):
        value = sdk_baseline()
        self.assertEqual(value['sdkVersion'], '0.1.10')
        self.assertEqual(value['fingerprintSha256'], '79cf60855ef02ca49619ea502a83ec2294a5071ea4e586dbc2a53e2812d06045')

    def test_started_barrier_recovers_unknown_not_reexecuted(self):
        with tempfile.TemporaryDirectory() as path:
            store = Store(Path(path))
            command = {'commandId': 'cmd_test', 'payload': {'value': 1}}
            self.assertTrue(store.claim(command))
            store.state('cmd_test', 'running')
            store.close()
            recovered = Store(Path(path))
            row = recovered.command('cmd_test')
            assert row is not None
            self.assertEqual(row['state'], 'unknown')
            self.assertFalse(recovered.claim(command))
            recovered.close()

    def test_conflicting_id_fails_closed(self):
        with tempfile.TemporaryDirectory() as path:
            store = Store(Path(path))
            try:
                store.claim({'commandId': 'cmd_test', 'payload': {}})
                with self.assertRaises(ValueError):
                    store.claim({'commandId': 'cmd_test', 'payload': {'changed': True}})
            finally:
                store.close()

    def test_event_spool_stable_identity_survives_reopen(self):
        with tempfile.TemporaryDirectory() as path:
            store = Store(Path(path))
            value = {'messageId': 'evt_test', 'kind': 'command.result'}
            store.spool(value)
            store.spool(value)
            store.close()
            recovered = Store(Path(path))
            self.assertEqual(len(recovered.pending()), 1)
            with self.assertRaises(ValueError):
                recovered.spool({**value, 'different': 'payload'})
            recovered.ack(['evt_test'])
            self.assertEqual(recovered.pending(), [])
            recovered.close()

    def test_no_artifact_path_traversal(self):
        with tempfile.TemporaryDirectory() as path:
            store = Store(Path(path))
            try:
                for value in ['../secret', 'a/b', 'C:\\Windows', '', '%2e%2e']:
                    with self.assertRaises(ValueError):
                        store.content(value)
            finally:
                store.close()

    def test_service_origins_are_numeric_loopback_only(self):
        for value in ['http://example.org', 'http://user@127.0.0.1', 'http://127.0.0.1/path', 'http://127.0.0.1?redirect=1']:
            with self.assertRaises(ValueError):
                loopback_url(value)


class BridgeHTTP(unittest.TestCase):
    def with_client(self, callback):
        with tempfile.TemporaryDirectory() as directory:
            settings = Settings(root=Path(directory), token=secrets.token_urlsafe(40), backend_token=secrets.token_urlsafe(40))
            app = create_app(settings, runtime=OfflineRuntime(), background=False, bootstrap=False)
            with TestClient(app) as client:
                callback(client, app, settings)

    def test_private_route_requires_own_service_token(self):
        def check(client, app, settings):
            self.assertEqual(client.get('/internal/status').status_code, 401)
            response = client.get('/internal/status', headers={'Authorization': 'Bearer ' + settings.token})
            self.assertEqual(response.status_code, 200)
            dto('PhysicalStatus', response.json()['data'])
            self.assertEqual(response.json()['data']['robot']['state'], 'unknown')
        self.with_client(check)

    def test_heartbeat_does_not_refresh_old_device_snapshot(self):
        def check(client, app, settings):
            bridge = app.state.bridge
            bridge.snapshot = SimulatedAdapter().snapshot()
            bridge.snapshot['observedAt'] = (datetime.now(timezone.utc) - timedelta(seconds=20)).isoformat().replace('+00:00', 'Z')
            bridge.ws = object()
            bridge.last_seen = time.monotonic()
            self.assertTrue(bridge.status()['stale'])
            bridge.ws = None
        self.with_client(check)

    def test_wrong_direction_secret_does_not_authorize_http(self):
        def check(client, app, settings):
            response = client.get('/internal/status', headers={'Authorization': 'Bearer ' + settings.backend_token})
            self.assertEqual(response.status_code, 401)
            self.assertIn('meta', response.json())
        self.with_client(check)


if __name__ == '__main__':
    unittest.main()
